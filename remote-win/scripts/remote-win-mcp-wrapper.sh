#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGETS_DIR="${ROOT}/targets"

# shellcheck source=lib/resolve-target.sh
source "${ROOT}/scripts/lib/resolve-target.sh"

log() { echo "[remote-win-mcp-wrapper:${REMOTE_WIN_TARGET:-?}] $*" >&2; }

if ! resolve_target_config "${TARGETS_DIR}"; then
  exit 1
fi
log "target=${REMOTE_WIN_TARGET} ssh_target=${SSH_TARGET} remote_bind=${REMOTE_BIND} local_port=${LOCAL_PORT}"

ping_ok() {
  curl -fsS --connect-timeout 2 --max-time 4 "http://127.0.0.1:${LOCAL_PORT}/ping" >/dev/null 2>&1
}

# Returns the PID listening on LOCAL_PORT (IPv4 or IPv6), if any.
port_owner_pid() {
  lsof -n -ti "TCP:${LOCAL_PORT}" -sTCP:LISTEN 2>/dev/null | head -1
}

# A tunnel can be "up" (port bound) but dead (VPN dropped after it was
# established, or the worker behind it died) — curl then gets a connect
# error or an empty reply, not a clean refusal. Detect and clear that case
# before trying to bind a fresh tunnel, otherwise the new ssh -L fails with
# "Address already in use" and the whole script aborts.
clear_stale_tunnel() {
  local pid
  pid="$(port_owner_pid)"
  if [[ -n "${pid}" ]]; then
    log "port ${LOCAL_PORT} is bound by pid ${pid} but not answering /ping — killing stale tunnel"
    kill "${pid}" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      port_owner_pid >/dev/null 2>&1 || break
      [[ -z "$(port_owner_pid)" ]] && break
      sleep 0.3
    done
  fi
}

establish_tunnel() {
  log "establishing SSH tunnel 127.0.0.1:${LOCAL_PORT} -> ${SSH_TARGET} -> ${REMOTE_BIND}"
  if ! ssh -i "${SSH_IDENTITY}" \
      -o BatchMode=yes \
      -o ExitOnForwardFailure=yes \
      -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}" \
      -o StrictHostKeyChecking=no \
      -o UserKnownHostsFile=/dev/null \
      -f -N \
      -L "${LOCAL_PORT}:${REMOTE_BIND}" \
      "${SSH_TARGET}" 2>&1 1>&2; then
    log "ERROR: SSH tunnel could not be established. Likely causes:"
    log "  - WireGuard VPN to the host isn't connected (no route to ${REMOTE_BIND%%:*})."
    log "    Open WireGuard.app and activate the tunnel, or: sudo wg-quick up <conf>"
    log "  - SSH key/auth problem, or the host is unreachable/offline."
    return 1
  fi
}

# Best-effort: if the tunnel is healthy but the worker behind it isn't
# answering, the remote worker process is probably just not running (it
# does not auto-start on boot). Try to start it via its scheduled task.
try_autostart_worker() {
  [[ "${AUTOSTART_WORKER}" == "1" ]] || return 1
  log "tunnel is up but worker isn't responding — attempting to start it via scheduled task '${WORKER_TASK_NAME}'"
  ssh -i "${SSH_IDENTITY}" \
    -o BatchMode=yes \
    -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}" \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    "${SSH_TARGET}" "Start-ScheduledTask -TaskName '${WORKER_TASK_NAME}'" >/dev/null 2>&1 || return 1
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    ping_ok && return 0
    sleep 1
  done
  return 1
}

if ! ping_ok; then
  clear_stale_tunnel
  if ! port_owner_pid >/dev/null 2>&1 || [[ -z "$(port_owner_pid)" ]]; then
    establish_tunnel || exit 1
    sleep 0.5
  fi
fi

if ! ping_ok; then
  if ! try_autostart_worker; then
    log "ERROR: tunnel to ${REMOTE_BIND} is up but the remote-win worker is not responding."
    log "  On the Windows host, check: Get-ScheduledTaskInfo -TaskName '${WORKER_TASK_NAME}'"
    log "  Or inspect C:\\Users\\<user>\\remote-win\\worker.log for a crash."
    exit 1
  fi
fi

export REMOTE_WIN_URL="http://127.0.0.1:${LOCAL_PORT}"
log "connected — handing off to controller MCP server"
exec node "${ROOT}/dist/controller/mcp.js"
