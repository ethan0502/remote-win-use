#!/usr/bin/env bash
# remote-win/scripts/lib/resolve-target.sh
#
# Sourceable library: resolves REMOTE_WIN_TARGET into a worker's connection
# config by reading remote-win/targets/<target>.json, with REMOTE_WIN_*
# env vars overriding individual fields for one-off runs. Requires `jq`.
#
# Public functions:
#   list_targets <targets_dir>
#     Prints available target names (one per line) to stderr.
#   resolve_target_config <targets_dir>
#     Reads $REMOTE_WIN_TARGET. On success, sets the caller's SSH_TARGET,
#     REMOTE_BIND, LOCAL_PORT, SSH_IDENTITY, SSH_CONNECT_TIMEOUT,
#     WORKER_TASK_NAME, AUTOSTART_WORKER and returns 0. On failure (missing
#     REMOTE_WIN_TARGET, missing registry file, or invalid JSON), prints an
#     error to stderr (listing available targets where relevant) and
#     returns 1.

list_targets() {
  local targets_dir="$1"
  local f found=0
  for f in "${targets_dir}"/*.json; do
    [[ -e "${f}" ]] || continue
    found=1
    echo "  - $(basename "${f}" .json)" >&2
  done
  [[ "${found}" == "1" ]] || echo "  (none registered yet in ${targets_dir})" >&2
}

resolve_target_config() {
  local targets_dir="$1"
  local target="${REMOTE_WIN_TARGET:-}"

  if [[ -z "${target}" ]]; then
    echo "[remote-win] ERROR: REMOTE_WIN_TARGET is required. Available targets:" >&2
    list_targets "${targets_dir}"
    return 1
  fi

  local registry_file="${targets_dir}/${target}.json"
  if [[ ! -f "${registry_file}" ]]; then
    echo "[remote-win] ERROR: no registry file for target '${target}' (expected ${registry_file}). Available targets:" >&2
    list_targets "${targets_dir}"
    return 1
  fi

  if ! jq -e . "${registry_file}" >/dev/null 2>&1; then
    echo "[remote-win] ERROR: ${registry_file} is not valid JSON." >&2
    return 1
  fi

  local reg_ssh_target reg_remote_bind reg_local_port reg_ssh_identity
  local reg_connect_timeout reg_task_name reg_autostart
  reg_ssh_target="$(jq -r '.sshTarget' "${registry_file}")"
  reg_remote_bind="$(jq -r '.remoteBind' "${registry_file}")"
  reg_local_port="$(jq -r '.localTunnelPort' "${registry_file}")"
  reg_ssh_identity="$(jq -r '.sshIdentity' "${registry_file}")"
  reg_connect_timeout="$(jq -r '.sshConnectTimeout' "${registry_file}")"
  reg_task_name="$(jq -r '.taskName' "${registry_file}")"
  reg_autostart="$(jq -r 'if has("autostartWorker") and .autostartWorker != null then (if .autostartWorker then "1" else "0" end) else "null" end' "${registry_file}")"

  local field
  for field in sshTarget:reg_ssh_target remoteBind:reg_remote_bind \
    localTunnelPort:reg_local_port sshIdentity:reg_ssh_identity \
    sshConnectTimeout:reg_connect_timeout taskName:reg_task_name \
    autostartWorker:reg_autostart; do
    local json_field="${field%%:*}"
    local var_name="${field#*:}"
    if [[ "${!var_name}" == "null" ]]; then
      echo "[remote-win] ERROR: field '${json_field}' is missing or null in ${registry_file}." >&2
      return 1
    fi
  done

  SSH_TARGET="${REMOTE_WIN_SSH_TARGET:-${reg_ssh_target}}"
  REMOTE_BIND="${REMOTE_WIN_REMOTE_BIND:-${reg_remote_bind}}"
  LOCAL_PORT="${REMOTE_WIN_TUNNEL_PORT:-${reg_local_port}}"
  SSH_IDENTITY="${REMOTE_WIN_SSH_IDENTITY:-${reg_ssh_identity}}"
  SSH_IDENTITY="${SSH_IDENTITY/#\~/$HOME}"
  SSH_CONNECT_TIMEOUT="${REMOTE_WIN_SSH_CONNECT_TIMEOUT:-${reg_connect_timeout}}"
  WORKER_TASK_NAME="${REMOTE_WIN_TASK_NAME:-${reg_task_name}}"
  AUTOSTART_WORKER="${REMOTE_WIN_AUTOSTART_WORKER:-${reg_autostart}}"
  return 0
}
