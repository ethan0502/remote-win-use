#!/usr/bin/env bash
# Plain-bash test for resolve-target.sh — no framework, run directly:
#   bash remote-win/scripts/lib/resolve-target.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/resolve-target.sh"

FAILURES=0
fail() { echo "FAIL: $*" >&2; FAILURES=$((FAILURES + 1)); }
pass() { echo "PASS: $*"; }

FIXTURES="$(mktemp -d)"
trap 'rm -rf "${FIXTURES}"' EXIT

cat > "${FIXTURES}/example.json" <<'JSON'
{
  "sshTarget": "user@10.0.0.2",
  "remoteBind": "10.0.0.2:8765",
  "localTunnelPort": 18765,
  "sshIdentity": "~/.ssh/id_rsa",
  "sshConnectTimeout": 8,
  "taskName": "RemoteWinWorker",
  "autostartWorker": true
}
JSON

cat > "${FIXTURES}/other.json" <<'JSON'
{
  "sshTarget": "user@1.2.3.4",
  "remoteBind": "1.2.3.4:9999",
  "localTunnelPort": 19999,
  "sshIdentity": "/opt/keys/id_ed25519",
  "sshConnectTimeout": 5,
  "taskName": "OtherWorker",
  "autostartWorker": false
}
JSON

cat > "${FIXTURES}/incomplete.json" <<'JSON'
{
  "sshTarget": "user@5.6.7.8",
  "remoteBind": null,
  "localTunnelPort": 17777,
  "sshIdentity": "/opt/keys/id_ed25519",
  "sshConnectTimeout": 5,
  "taskName": "IncompleteWorker"
}
JSON

cat > "${FIXTURES}/no_autostart.json" <<'JSON'
{
  "sshTarget": "user@2.2.2.2",
  "remoteBind": "2.2.2.2:8888",
  "localTunnelPort": 18888,
  "sshIdentity": "/opt/keys/id_ed25519",
  "sshConnectTimeout": 5,
  "taskName": "NoAutostartWorker"
}
JSON

# Test 1: missing REMOTE_WIN_TARGET
unset REMOTE_WIN_TARGET
if err="$(resolve_target_config "${FIXTURES}" 2>&1 1>/dev/null)"; then
  fail "expected resolve_target_config to fail with REMOTE_WIN_TARGET unset"
else
  [[ "${err}" == *"required"* ]] && pass "missing REMOTE_WIN_TARGET fails with a clear message" \
    || fail "error message didn't mention 'required': ${err}"
fi

# Test 2: unknown target
REMOTE_WIN_TARGET="nonexistent"
if err="$(resolve_target_config "${FIXTURES}" 2>&1 1>/dev/null)"; then
  fail "expected resolve_target_config to fail for an unknown target"
else
  [[ "${err}" == *"nonexistent"* ]] && pass "unknown target fails with a clear message" \
    || fail "error message didn't mention the target name: ${err}"
fi

# Test 3: valid target loads registry values, tilde-expands sshIdentity
REMOTE_WIN_TARGET="example"
if resolve_target_config "${FIXTURES}"; then
  [[ "${SSH_TARGET}" == "user@10.0.0.2" ]] && pass "SSH_TARGET loaded from registry" \
    || fail "SSH_TARGET=${SSH_TARGET}, expected user@10.0.0.2"
  [[ "${REMOTE_BIND}" == "10.0.0.2:8765" ]] && pass "REMOTE_BIND loaded from registry" \
    || fail "REMOTE_BIND=${REMOTE_BIND}"
  [[ "${LOCAL_PORT}" == "18765" ]] && pass "LOCAL_PORT loaded from registry" \
    || fail "LOCAL_PORT=${LOCAL_PORT}"
  [[ "${SSH_IDENTITY}" == "${HOME}/.ssh/id_rsa" ]] && pass "SSH_IDENTITY tilde-expanded" \
    || fail "SSH_IDENTITY=${SSH_IDENTITY}, expected ${HOME}/.ssh/id_rsa"
  [[ "${SSH_CONNECT_TIMEOUT}" == "8" ]] && pass "SSH_CONNECT_TIMEOUT loaded" \
    || fail "SSH_CONNECT_TIMEOUT=${SSH_CONNECT_TIMEOUT}"
  [[ "${WORKER_TASK_NAME}" == "RemoteWinWorker" ]] && pass "WORKER_TASK_NAME loaded" \
    || fail "WORKER_TASK_NAME=${WORKER_TASK_NAME}"
  [[ "${AUTOSTART_WORKER}" == "1" ]] && pass "AUTOSTART_WORKER true -> 1" \
    || fail "AUTOSTART_WORKER=${AUTOSTART_WORKER}"
else
  fail "resolve_target_config failed for a valid target 'example'"
fi

# Test 4: autostartWorker:false -> "0", non-tilde sshIdentity passes through
REMOTE_WIN_TARGET="other"
if resolve_target_config "${FIXTURES}"; then
  [[ "${AUTOSTART_WORKER}" == "0" ]] && pass "AUTOSTART_WORKER false -> 0" \
    || fail "AUTOSTART_WORKER=${AUTOSTART_WORKER}"
  [[ "${SSH_IDENTITY}" == "/opt/keys/id_ed25519" ]] && pass "non-tilde SSH_IDENTITY passes through unchanged" \
    || fail "SSH_IDENTITY=${SSH_IDENTITY}"
else
  fail "resolve_target_config failed for a valid target 'other'"
fi

# Test 5: env var overrides win over registry; unset overrides still fall back
REMOTE_WIN_TARGET="example"
REMOTE_WIN_SSH_TARGET="override@9.9.9.9"
REMOTE_WIN_TUNNEL_PORT="55555"
if resolve_target_config "${FIXTURES}"; then
  [[ "${SSH_TARGET}" == "override@9.9.9.9" ]] && pass "REMOTE_WIN_SSH_TARGET overrides registry" \
    || fail "SSH_TARGET=${SSH_TARGET}, expected override@9.9.9.9"
  [[ "${LOCAL_PORT}" == "55555" ]] && pass "REMOTE_WIN_TUNNEL_PORT overrides registry" \
    || fail "LOCAL_PORT=${LOCAL_PORT}"
  [[ "${REMOTE_BIND}" == "10.0.0.2:8765" ]] && pass "unset override still falls back to registry (REMOTE_BIND)" \
    || fail "REMOTE_BIND=${REMOTE_BIND}"
else
  fail "resolve_target_config failed with overrides set"
fi
unset REMOTE_WIN_SSH_TARGET REMOTE_WIN_TUNNEL_PORT

# Test 6: missing/null registry fields fail loudly instead of loading "null".
# Call resolve_target_config directly (not via $(...)) so its assignments to
# caller-scope variables (SSH_TARGET etc.) are actually observable here —
# a command-substitution call runs the function in a subshell and any
# variables it sets are discarded when the subshell exits.
unset SSH_TARGET REMOTE_BIND LOCAL_PORT SSH_IDENTITY SSH_CONNECT_TIMEOUT WORKER_TASK_NAME AUTOSTART_WORKER
REMOTE_WIN_TARGET="incomplete"
err_file="$(mktemp)"
if resolve_target_config "${FIXTURES}" 2>"${err_file}"; then
  fail "expected resolve_target_config to fail for a registry with a null field"
else
  err="$(cat "${err_file}")"
  [[ "${err}" == *"remoteBind"* ]] && pass "null registry field (remoteBind) fails with a clear message naming the field" \
    || fail "error message didn't mention 'remoteBind': ${err}"
  [[ -z "${SSH_TARGET:-}" ]] && pass "no public variable set on failure (SSH_TARGET stayed unset)" \
    || fail "SSH_TARGET was set to '${SSH_TARGET}' despite failure"
fi
rm -f "${err_file}"

# Test 7: missing autostartWorker specifically triggers the custom
# has(...)/null-coercion branch, not just the plain-field checks. This
# fixture has every other field valid so the validation loop must reach
# and fail on 'autostartWorker' rather than short-circuiting earlier.
unset SSH_TARGET REMOTE_BIND LOCAL_PORT SSH_IDENTITY SSH_CONNECT_TIMEOUT WORKER_TASK_NAME AUTOSTART_WORKER
REMOTE_WIN_TARGET="no_autostart"
err_file="$(mktemp)"
if resolve_target_config "${FIXTURES}" 2>"${err_file}"; then
  fail "expected resolve_target_config to fail for a registry missing autostartWorker"
else
  err="$(cat "${err_file}")"
  [[ "${err}" == *"autostartWorker"* ]] && pass "missing autostartWorker fails with a clear message naming the field" \
    || fail "error message didn't mention 'autostartWorker': ${err}"
  [[ -z "${AUTOSTART_WORKER:-}" ]] && pass "no public variable set on failure (AUTOSTART_WORKER stayed unset)" \
    || fail "AUTOSTART_WORKER was set to '${AUTOSTART_WORKER}' despite failure"
fi
rm -f "${err_file}"

echo
if [[ "${FAILURES}" -eq 0 ]]; then
  echo "ALL TESTS PASSED"
  exit 0
else
  echo "${FAILURES} TEST(S) FAILED"
  exit 1
fi
