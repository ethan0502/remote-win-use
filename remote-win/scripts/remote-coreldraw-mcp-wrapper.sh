#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGETS_DIR="${ROOT}/targets"

# shellcheck source=lib/resolve-target.sh
source "${ROOT}/scripts/lib/resolve-target.sh"

log() { echo "[remote-coreldraw-mcp-wrapper:${REMOTE_WIN_TARGET:-?}] $*" >&2; }

if ! resolve_target_config "${TARGETS_DIR}"; then
  exit 1
fi

CORELDRAW_MCP_REMOTE_COMMAND="${CORELDRAW_MCP_REMOTE_COMMAND:-cd C:\\Users\\Lenovo\\remote-win; node dist/coreldraw/mcp.js}"

log "target=${REMOTE_WIN_TARGET} ssh_target=${SSH_TARGET} command=${CORELDRAW_MCP_REMOTE_COMMAND}"

build_encoded_script() {
  local command="$1"
  local ps_script
  ps_script="\$ProgressPreference = 'SilentlyContinue'
\$ErrorActionPreference = 'Stop'
\$env:NO_COLOR = '1'
${command}
if (\$null -ne \$LASTEXITCODE) { exit \$LASTEXITCODE }
exit 0"

  printf '%s' "${ps_script}" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n'
}

encoded_script="$(build_encoded_script "${CORELDRAW_MCP_REMOTE_COMMAND}")"

ssh_args=(
  -T
  -i "${SSH_IDENTITY}"
  -o BatchMode=yes
  -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}"
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  "${SSH_TARGET}"
  "powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded_script}"
)

if [[ "${CORELDRAW_MCP_DRY_RUN:-}" == "1" ]]; then
  printf '%q ' ssh "${ssh_args[@]}"
  printf '\n'
  exit 0
fi

if [[ -n "${CORELDRAW_MCP_PROBE_COMMAND:-}" ]]; then
  probe_encoded_script="$(build_encoded_script "${CORELDRAW_MCP_PROBE_COMMAND}")"
  log "probe_command=${CORELDRAW_MCP_PROBE_COMMAND}"
  exec ssh \
    -n \
    -T \
    -i "${SSH_IDENTITY}" \
    -o BatchMode=yes \
    -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}" \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    "${SSH_TARGET}" \
    "powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${probe_encoded_script}"
fi

exec ssh "${ssh_args[@]}"
