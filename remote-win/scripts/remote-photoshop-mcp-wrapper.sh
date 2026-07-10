#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGETS_DIR="${ROOT}/targets"

# shellcheck source=lib/resolve-target.sh
source "${ROOT}/scripts/lib/resolve-target.sh"

log() { echo "[remote-photoshop-mcp-wrapper:${REMOTE_WIN_TARGET:-?}] $*" >&2; }

if ! resolve_target_config "${TARGETS_DIR}"; then
  exit 1
fi

PHOTOSHOP_MCP_REMOTE_COMMAND="${PHOTOSHOP_MCP_REMOTE_COMMAND:-npx -y --registry=https://registry.npmmirror.com @alisaitteke/photoshop-mcp}"

log "target=${REMOTE_WIN_TARGET} ssh_target=${SSH_TARGET} command=${PHOTOSHOP_MCP_REMOTE_COMMAND}"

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

encoded_script="$(build_encoded_script "${PHOTOSHOP_MCP_REMOTE_COMMAND}")"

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

if [[ "${PHOTOSHOP_MCP_DRY_RUN:-}" == "1" ]]; then
  printf '%q ' ssh "${ssh_args[@]}"
  printf '\n'
  exit 0
fi

if [[ -n "${PHOTOSHOP_MCP_PROBE_COMMAND:-}" ]]; then
  probe_encoded_script="$(build_encoded_script "${PHOTOSHOP_MCP_PROBE_COMMAND}")"
  log "probe_command=${PHOTOSHOP_MCP_PROBE_COMMAND}"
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
