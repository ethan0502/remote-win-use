#!/usr/bin/env bash
# dev.sh - Run the remote-win worker and/or controller for local development.
#
# Usage:
#   ./dev.sh                          # both (default): start worker on loopback,
#                                        then run a controller health check against it
#   ./dev.sh both
#   ./dev.sh worker                   # worker only (alias: w) — long-running,
#                                        binds $REMOTE_WIN_HOST:$REMOTE_WIN_PORT
#   ./dev.sh controller -- <args...>  # controller only (alias: c) — one-shot
#                                        passthrough to `npm run controller --`
#                                        e.g. ./dev.sh controller -- screenshot -o shot.jpg
#   ./dev.sh mcp                      # start the MCP stdio server manually
#                                        (for use with an MCP inspector)
#
# Env vars (see skills/remote-win-use/SKILL.md for the full reference):
#   REMOTE_WIN_TOKEN   shared bearer secret, >=16 chars (`openssl rand -hex 32`) — required
#   REMOTE_WIN_HOST    worker bind address (default 127.0.0.1; set to your VPN IP for real remote use)
#   REMOTE_WIN_PORT    worker port (default 8765)
#   REMOTE_WIN_URL     controller/mcp target URL (default http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT)
#
# This only drives a *local* worker for dev/testing (e.g. loopback smoke tests
# while iterating on remote-win/ code). Production use targets a remote
# Windows machine over the SSH-tunnelled MCP wrapper — see
# remote-win/scripts/remote-win-mcp-wrapper.sh and the SKILL doc, not this script.
#
# Ctrl+C stops whatever was started and frees the worker port.

set -m  # job control: each background job gets its own process group

ROOT="$(cd "$(dirname "$0")" && pwd)"
REMOTE_WIN_DIR="$ROOT/remote-win"
PIDS=()

TARGET="${1:-both}"
shift || true

REMOTE_WIN_HOST="${REMOTE_WIN_HOST:-127.0.0.1}"
REMOTE_WIN_PORT="${REMOTE_WIN_PORT:-8765}"

require_token() {
    if [ -z "${REMOTE_WIN_TOKEN:-}" ]; then
        echo "[dev] REMOTE_WIN_TOKEN is not set (need >=16 chars, e.g. \`openssl rand -hex 32\`)." >&2
        exit 1
    fi
}

cleanup() {
    trap - INT TERM EXIT
    echo
    echo "[dev] Stopping..."

    for pid in "${PIDS[@]}"; do
        # Negative pid = whole process group (npm -> tsx -> worker, etc.)
        kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    done

    sleep 1

    for pid in "${PIDS[@]}"; do
        kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    done

    # Belt-and-suspenders: free the worker port if anything is still listening.
    if command -v lsof >/dev/null 2>&1; then
        wpids=$(lsof -ti tcp:"$REMOTE_WIN_PORT" 2>/dev/null || true)
        [ -n "$wpids" ] && kill -KILL $wpids 2>/dev/null || true
    elif command -v fuser >/dev/null 2>&1; then
        fuser -k "${REMOTE_WIN_PORT}/tcp" 2>/dev/null || true
    fi

    echo "[dev] Stopped."
}

start_worker() {
    require_token
    echo "[dev] Starting worker (remote-win on $REMOTE_WIN_HOST:$REMOTE_WIN_PORT)..."
    (
        cd "$REMOTE_WIN_DIR"
        export REMOTE_WIN_TOKEN REMOTE_WIN_HOST REMOTE_WIN_PORT
        exec npm run worker
    ) &
    PIDS+=($!)
}

wait_for_worker() {
    echo "[dev] Waiting for worker to answer /ping..."
    for _ in $(seq 1 20); do
        if curl -fsS "http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT/ping" >/dev/null 2>&1; then
            echo "[dev] Worker is up."
            return 0
        fi
        sleep 0.5
    done
    echo "[dev] Worker did not answer /ping in time." >&2
    return 1
}

case "$(printf '%s' "$TARGET" | tr '[:upper:]' '[:lower:]')" in
    both|all)
        trap cleanup INT TERM EXIT
        start_worker
        if wait_for_worker; then
            echo "[dev] Running controller health check against loopback worker..."
            (
                cd "$REMOTE_WIN_DIR"
                export REMOTE_WIN_URL="http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT"
                export REMOTE_WIN_TOKEN
                npm run controller -- health
            ) || true
        fi
        echo
        echo "[dev]  Worker  http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT"
        echo "[dev]  Ctrl+C to stop."
        echo
        wait -n
        ;;
    worker|w)
        trap cleanup INT TERM EXIT
        start_worker
        echo
        echo "[dev]  Worker  http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT"
        echo "[dev]  Ctrl+C to stop."
        echo
        wait -n
        ;;
    controller|c)
        require_token
        : "${REMOTE_WIN_URL:=http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT}"
        cd "$REMOTE_WIN_DIR"
        export REMOTE_WIN_URL REMOTE_WIN_TOKEN
        exec npm run controller -- "$@"
        ;;
    mcp)
        require_token
        : "${REMOTE_WIN_URL:=http://$REMOTE_WIN_HOST:$REMOTE_WIN_PORT}"
        echo "[dev] Starting MCP stdio server (attach an MCP client/inspector to this process)..."
        cd "$REMOTE_WIN_DIR"
        export REMOTE_WIN_URL REMOTE_WIN_TOKEN
        exec npm run mcp
        ;;
    -h|--help|help)
        sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
        exit 0
        ;;
    *)
        echo "[dev] Unknown target: '$TARGET'"
        echo "[dev] Use one of: both | worker (w) | controller (c) -- <args> | mcp"
        exit 1
        ;;
esac
