---
name: remote-win-use
description: Use when you need to control a remote Windows (or any) desktop from this machine — taking screenshots, clicking, typing, pressing keys, launching apps, opening URLs, running PowerShell/cmd/bash, or driving a browser on a remote PC over a private network/VPN. Self-hosted; no coasty.ai/Supabase/Stripe/AWS.
---

# remote-win-use

Drive a remote desktop from a controller machine. The controller (your Mac
running an MCP-compatible AI coding agent — Claude Code, Cursor, Codex, or
otherwise) only orchestrates; **all input, screenshots, and terminal commands
execute on the remote worker** (the Windows PC), reached over a private
network/VPN. This guide's concrete registration steps (`~/.claude.json`,
`claude mcp get`, ...) are written for Claude Code specifically; other MCP
clients register the same wrapper scripts through their own config mechanism.

This skill documents the implementation that actually ships in `remote-win/`.

## Architecture (as implemented)

```
Mac controller  ──HTTP + WebSocket (bearer token)──▶  Windows worker
  • AI coding agent (MCP: remote_win_*)                  remote-win-worker
  • remote-win CLI                                        • desktop: @nut-tree-fork/libnut (mouse/keyboard/scroll/drag)
  • RemoteWinClient (src/controller/client.ts)           • screenshot: native PowerShell GDI (no Electron)
                                                         • terminal: PowerShell / cmd / bash
                                                         • apps / windows / files / browser (puppeteer-core)
```

- **Worker** (`remote-win/src/worker/`): a small HTTP+WebSocket control plane
  (`server.ts`) that dispatches the open-computer-use action vocabulary
  (`executor.ts`) to headless automation modules reused from the OSS Electron
  app. Sessions, task ids, heartbeats, log/screen streaming, cancellation, and
  per-action retries are built in.
- **Controller** (`remote-win/src/controller/`): a typed client (`client.ts`), a
  CLI (`cli.ts`, bin `remote-win`), and an **MCP server** (`mcp.ts`, bin
  `remote-win-mcp`) that exposes `remote_win_*` tools to whichever MCP client
  is connected. The `remote_win_screenshot` tool returns the screen as an
  **image** so the model can see and decide where to click.
- **Protocol** (`remote-win/src/protocol.ts`): the shared wire contract.

The OSS repo ships the Electron worker but not its orchestrator (that was the
hosted coasty backend). `remote-win` is the self-hosted orchestrator + a
headless, Electron-free worker. The native input backend (`@nut-tree-fork/libnut`)
and command vocabulary are reused verbatim from `electron/src/main/`.

## Setup

### Both machines

```bash
cd remote-win
npm install            # @nut-tree-fork/libnut + puppeteer-core are optional deps
```

`@nut-tree-fork/libnut` (native input) is only needed on the **worker**.

### Shared secret

Generate once; use the **same** value on both machines:

```bash
openssl rand -hex 32
```

### Worker (remote Windows PC) — required env

| Var | Required | Example | Purpose |
| --- | --- | --- | --- |
| `REMOTE_WIN_TOKEN` | yes (≥16 chars) | `<hex secret>` | shared bearer token |
| `REMOTE_WIN_HOST` | no (`127.0.0.1`) | `10.0.0.2` | **bind the private-network interface** (VPN, LAN, etc.) for remote access, not `0.0.0.0` |
| `REMOTE_WIN_PORT` | no (8765) | `8765` | listen port |
| `REMOTE_WIN_TLS_KEY` / `REMOTE_WIN_TLS_CERT` | no | `C:\rw\key.pem` | optional TLS |
| `REMOTE_WIN_SESSION_TTL_MS` | no (1800000) | | idle session reaping |
| `REMOTE_WIN_HEARTBEAT_MS` | no (30000) | | WS heartbeat |
| `REMOTE_WIN_LOG_LEVEL` | no (info) | `debug` | log verbosity |

Start it (PowerShell):

```powershell
$env:REMOTE_WIN_TOKEN = "<hex secret>"
$env:REMOTE_WIN_HOST  = "10.0.0.2"
$env:REMOTE_WIN_PORT  = "8765"
npm run worker          # dev (tsx)
# or production:  npm run build ; node dist/worker/index.js
```

If `REMOTE_WIN_HOST` is omitted, the worker only listens on loopback. Set it
explicitly to the VPN/private-network address before controlling it from the Mac.

Run it in the user's interactive desktop session (libnut needs a real session;
a headless service/SSH-only session can't synthesize input).

### Controller (your Mac) — required env

| Var | Required | Example |
| --- | --- | --- |
| `REMOTE_WIN_URL` | yes | `http://10.0.0.2:8765` |
| `REMOTE_WIN_TOKEN` | yes | `<same hex secret>` |
| `REMOTE_WIN_INSECURE_TLS` | only with self-signed TLS | `1` |

## Using it from the CLI

```bash
export REMOTE_WIN_URL="http://10.0.0.2:8765"
export REMOTE_WIN_TOKEN="<hex secret>"
cd remote-win

npm run controller -- health                 # capabilities + screen size
npm run controller -- screenshot -o shot.jpg # save a screenshot
npm run controller -- click 640 480
npm run controller -- type "hello world"
npm run controller -- key ctrl+a
npm run controller -- run "Get-Process | Select-Object -First 5"
npm run controller -- launch notepad
npm run controller -- open-url https://example.com
npm run controller -- window list
npm run controller -- action browser_navigate '{"url":"https://example.com"}'
npm run controller -- watch --screen --interval 1000 -o ./frames   # live stream
```

(After `npm run build` the `remote-win` bin can be used directly instead of
`npm run controller --`.)

## Using it from Claude Code (MCP)

The steps below are written for Claude Code's MCP registration mechanism
(`~/.claude.json`, `claude mcp` CLI). Any other MCP-compatible client — Cursor,
Codex, etc. — follows the same underlying model (one remote machine = one MCP
server, launched through the same wrapper script), just through that client's
own config format; consult its docs for the equivalent of the steps below.

Each remote machine is registered as its **own** MCP server, named
`remote-win-<target>` (e.g. `remote-win-example`), all launched through the same
wrapper script — only the `REMOTE_WIN_TARGET` env var differs between
registrations. Tool names stay `remote_win_*` inside every server; Claude Code
disambiguates by server key, so tools show up as
`mcp__remote-win-example__remote_win_screenshot`, and a future second target
would show up as `mcp__remote-win-<name>__remote_win_screenshot` — this is
what makes it "one-to-many": add more targets by registering more servers,
without touching any code.

### Registry: `remote-win/targets/<name>.json`

Non-secret connection parameters for one target, one JSON file per target:

```json
{
  "sshTarget": "user@10.0.0.2",
  "remoteBind": "10.0.0.2:8765",
  "localTunnelPort": 18765,
  "sshIdentity": "~/.ssh/id_rsa",
  "sshConnectTimeout": 8,
  "taskName": "RemoteWinWorker",
  "autostartWorker": true
}
```

The shared bearer token is **never** stored here — it stays in the MCP
server's `env` block in `~/.claude.json`, same as before. `localTunnelPort`
must be unique across all registry files, since multiple `remote-win-<name>`
processes can be alive concurrently, each holding its own local SSH tunnel
port.

### Wrapper invocation

Claude starts (same command for every target — `REMOTE_WIN_TARGET` in the
`env` block picks which one):

```bash
REMOTE_WIN_TARGET=example /path/to/remote-win-use/remote-win/scripts/remote-win-mcp-wrapper.sh
```

`REMOTE_WIN_TARGET` is required — if it's unset, or no
`remote-win/targets/<name>.json` file exists for it, the wrapper exits
immediately and lists the available target names instead of guessing.

The wrapper is self-healing — each launch it:

1. Loads `remote-win/targets/${REMOTE_WIN_TARGET}.json` and resolves the SSH
   target / remote bind / local tunnel port / SSH key / scheduled task name
   (env vars below still override any of these per-run).
2. Checks `http://127.0.0.1:<localTunnelPort>/ping` through the existing
   tunnel (if any).
3. If that fails because the **port is bound but dead** (stale tunnel left
   over from a dropped VPN/SSH session — symptom: `curl` gets an empty reply
   or hangs), it kills the stale process and re-establishes the tunnel.
4. If that fails because **nothing is listening** (no tunnel yet), it opens a
   fresh SSH `-L` tunnel from `<sshTarget>` to `<remoteBind>` (e.g., for
   example: `user@10.0.0.2` → `10.0.0.2:8765`), with a short `ConnectTimeout`
   so a downed network path fails fast instead of hanging toward Claude
   Code's MCP startup timeout.
5. If the tunnel comes up but the worker still doesn't answer `/ping` (worker
   process not running on the remote side — it does not auto-start on boot),
   it best-effort runs `Start-ScheduledTask -TaskName <taskName>` over SSH and
   retries `/ping` for up to ~10s.
6. Only after all of that fails does it give up, printing which step failed
   to stderr (visible via `claude mcp get remote-win-<name>` / Claude Code
   logs) instead of a generic timeout.

None of this fixes a **down underlying network path** — if that's WireGuard
(as in this repo's own deployment), recovery means the WireGuard.app
GUI/menu bar (App Store builds manage tunnels via a network extension with no
CLI/headless toggle); for any other transport, whatever brings that path back.
Either way, the wrapper just fails fast and says so instead of hanging.

Tunable via env (set in the MCP server's `env` block in `~/.claude.json`;
each overrides the matching field in the target's registry file for that one
run):

| Var | Purpose |
| --- | --- |
| `REMOTE_WIN_TARGET` | **required.** Which `remote-win/targets/<name>.json` to use. |
| `REMOTE_WIN_TUNNEL_PORT` | override `localTunnelPort` |
| `REMOTE_WIN_SSH_TARGET` | override `sshTarget` |
| `REMOTE_WIN_REMOTE_BIND` | override `remoteBind` |
| `REMOTE_WIN_SSH_IDENTITY` | override `sshIdentity` |
| `REMOTE_WIN_SSH_CONNECT_TIMEOUT` | override `sshConnectTimeout` |
| `REMOTE_WIN_TASK_NAME` | override `taskName` |
| `REMOTE_WIN_AUTOSTART_WORKER` | override `autostartWorker` (`1`/`0`) |

Use `claude mcp get remote-win-example` to inspect the example registration.

Add to MCP config (`~/.claude.json` or project `.mcp.json`):

```json
{
  "mcpServers": {
    "remote-win-example": {
      "type": "stdio",
      "command": "/path/to/remote-win-use/remote-win/scripts/remote-win-mcp-wrapper.sh",
      "args": [],
      "env": {
        "REMOTE_WIN_TARGET": "example",
        "REMOTE_WIN_TOKEN": "<example's hex secret>"
      }
    }
  }
}
```

### Adding a new target

1. Start the `remote-win` worker on the new machine (see Setup above) and
   generate it its own token (`openssl rand -hex 32` — don't reuse example's).
2. Create `remote-win/targets/<name>.json` with that machine's non-secret
   connection parameters (same shape as example's, above) and a
   `localTunnelPort` not already used by another target.
3. Add a `remote-win-<name>` block to `~/.claude.json`'s `mcpServers`,
   identical in shape to example's block above except `REMOTE_WIN_TARGET` and
   `REMOTE_WIN_TOKEN`.
4. Restart/reconnect Claude Code's MCP connections. Tools appear as
   `mcp__remote-win-<name>__remote_win_*`, alongside `remote-win-example`'s —
   both are usable in the same conversation.

### Direct connection (no SSH tunnel)

For a worker that's already reachable directly (no tunnel needed — e.g. same
LAN, or you're driving the `mcp.ts` process by hand), skip the wrapper
entirely and point the MCP server straight at the worker:

```json
{
  "mcpServers": {
    "remote-win-<name>": {
      "command": "npx",
      "args": ["tsx", "/ABS/PATH/remote-win/src/controller/mcp.ts"],
      "env": {
        "REMOTE_WIN_URL": "http://<worker-ip>:8765",
        "REMOTE_WIN_TOKEN": "<that worker's hex secret>"
      }
    }
  }
}
```

Tools exposed (same set on every target, `remote_win_*` inside each server):
`remote_win_health`, `remote_win_screenshot` (image),
`remote_win_click`, `remote_win_double_click`, `remote_win_type`,
`remote_win_key`, `remote_win_scroll`, `remote_win_drag`,
`remote_win_launch_app`, `remote_win_open_url`, `remote_win_run`,
`remote_win_window`, `remote_win_file_read`, `remote_win_file_write`,
`remote_win_action` (raw escape hatch).

### Routing Photoshop MCP through a remote target

`remote-win` also ships a stdio relay for third-party MCP servers that must run
on the remote Windows desktop. The first supported route is
`alisaitteke/photoshop-mcp`, which needs to execute on the machine where
Photoshop is installed because it talks to Photoshop through local COM/JSX.

The Mac-side wrapper is:

```bash
/path/to/remote-win-use/remote-win/scripts/remote-photoshop-mcp-wrapper.sh
```

It reuses `REMOTE_WIN_TARGET` and `remote-win/targets/<name>.json` to resolve
the SSH host, then forwards MCP stdio to this PowerShell command on the remote
machine:

```powershell
npx -y --registry=https://registry.npmmirror.com @alisaitteke/photoshop-mcp
```

Configured server on your Mac:

```json
{
  "mcpServers": {
    "photoshop-mcp-example": {
      "type": "stdio",
      "command": "/path/to/remote-win-use/remote-win/scripts/remote-photoshop-mcp-wrapper.sh",
      "args": [],
      "env": {
        "REMOTE_WIN_TARGET": "example",
        "PHOTOSHOP_MCP_REMOTE_COMMAND": "npx -y --registry=https://registry.npmmirror.com @alisaitteke/photoshop-mcp"
      }
    }
  }
}
```

This is only the routing layer. Do not claim Photoshop tool success until
Photoshop is actually installed/logged in on `example` and a real
`photoshop_*`/`photoshop_recipe_*` smoke test has passed. For a no-Photoshop
preflight, verify `node` and `npx` on the remote host with the probe path
(which closes stdin instead of pretending to be an MCP session):

```bash
REMOTE_WIN_TARGET=example PHOTOSHOP_MCP_PROBE_COMMAND='node --version' \
  /path/to/remote-win-use/remote-win/scripts/remote-photoshop-mcp-wrapper.sh
```

### CorelDRAW/CDR MCP through a remote target

CorelDRAW/CDR automation follows the same remote-target pattern as the
Photoshop route, but `remote-win` owns the MCP server/client directly instead
of relying on a mature drop-in CorelDRAW MCP. The implementation lives in the
package:

- `remote-win/src/coreldraw/client.ts`: Windows-side PowerShell COM client for
  `CorelDRAW.Application`.
- `remote-win/src/coreldraw/mcp.ts`: stdio MCP server exposing `coreldraw_*`
  tools.
- `remote-win/scripts/remote-coreldraw-mcp-wrapper.sh`: Mac-side SSH stdio
  wrapper that resolves `REMOTE_WIN_TARGET` through
  `remote-win/targets/<name>.json`.

Target architecture:

```text
Codex/Claude
  -> coreldraw-mcp-<target> stdio wrapper on the Mac
  -> SSH stdio route using remote-win/targets/<name>.json
  -> Node/PowerShell MCP server on the Windows target
  -> CorelDRAW local automation through COM / VBA / JavaScript scripts
  -> CorelDRAW desktop application and .cdr documents
```

Build entrypoints:

```bash
cd /path/to/remote-win-use/remote-win
npm run build
```

Configured/default wrapper path:

```bash
/path/to/remote-win-use/remote-win/scripts/remote-coreldraw-mcp-wrapper.sh
```

Default remote command:

```powershell
cd C:\Users\user\remote-win; node dist/coreldraw/mcp.js
```

Override with `CORELDRAW_MCP_REMOTE_COMMAND` if the package is installed in a
different Windows path. Use `CORELDRAW_MCP_PROBE_COMMAND` for no-MCP preflights.

CorelDRAW's likely stable control surface is its local automation stack, not
screen scraping. Prefer COM/VBA/Object Model calls for document inspection,
open/export/save operations, and scripted edits. Use `remote_win_*` screenshot
and input tools only as the visual fallback for installer/login/dialog flows or
when the object model cannot reach a UI-only action.

Current first-version tools are narrow and verifiable:

- `coreldraw_ping`: start or attach to `CorelDRAW.Application` and return
  whether COM is reachable.
- `coreldraw_get_version`: return the installed CorelDRAW version.
- `coreldraw_open_document`: open a `.cdr` path on the Windows target.
- `coreldraw_get_document_state`: return active document name, page count, size,
  selection count, and dirty/saved state where available.
- `coreldraw_export_pdf` / `coreldraw_export_png`: export active or named
  documents to explicit target paths.
- `coreldraw_run_powershell`: controlled escape hatch for vetted COM/VBA/JS
  probes during development.

After CorelDRAW is installed on `example`, the first smoke test should be a real
COM probe on the remote host, for example:

```powershell
$app = New-Object -ComObject CorelDRAW.Application
$app.Version
```

Do not claim CDR automation is working until that COM probe and at least one
real document open/export smoke test pass on the target Windows machine.

## End-to-end usage flow

1. Worker running on the Windows PC, bound to whatever IP the controller can
   reach it on (VPN, LAN, etc.).
2. Controller env set on the Mac; confirm reachability: `remote-win health`.
3. The agent loop: `remote_win_screenshot` → read the image → decide →
   `remote_win_click`/`remote_win_type`/`remote_win_key` → screenshot again to
   verify. Use `remote_win_run` for shell work, `remote_win_launch_app` /
   `remote_win_open_url` to start apps.
4. Coordinates are **logical pixels** from the most recent screenshot, origin
   top-left. The worker handles Windows DPI scaling internally.

## Security assumptions

- Treat the worker as a full remote-control surface. It is protected **only** by
  the bearer token and by binding to the private-network interface (VPN, LAN,
  or whatever the controller actually reaches it through). Never expose it on
  `0.0.0.0` on an untrusted network; never commit the token.
- Token is compared timing-safely; on the WS channel it travels in the `hello`
  frame body, not the URL.
- Built-in guardrails (from the OSS code): catastrophic shell commands refused
  (`rm -rf /`, disk format, shutdown, fork bombs), credential paths blocked
  (`~/.ssh`, cloud creds), secrets stripped from spawned-shell env.
- Prefer TLS (`REMOTE_WIN_TLS_*`) if the transport isn't already encrypted at
  the network layer (a VPN gives you this for free; a plain LAN or SSH tunnel
  may not).

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `cannot reach worker at …` | Worker not running, wrong `REMOTE_WIN_URL`, or the network path (VPN, LAN, etc.) is down. Test `curl http://10.0.0.2:8765/ping`. Bind `REMOTE_WIN_HOST` to the reachable interface. |
| `remote-win-<name>` MCP server times out reconnecting (~30s) | The target's network path isn't up — no route to its `remoteBind` host, so the wrapper's SSH tunnel attempt hangs. For example: confirm with `ping 10.0.0.2`; if it fails and you're on WireGuard, open WireGuard.app and activate the tunnel (App Store network-extension build — no headless CLI toggle); on another transport, bring that path back the equivalent way, then retry. The wrapper fails fast (`ConnectTimeout`) instead of hanging the full 30s, so the error should surface sooner. |
| Wrapper logs `ERROR: REMOTE_WIN_TARGET is required` or `no registry file for target '<name>'` | `REMOTE_WIN_TARGET` is unset/misspelled, or `remote-win/targets/<name>.json` doesn't exist. The error lists available target files — check `remote-win/targets/*.json`. |
| Wrapper logs `port <N> is bound by pid … but not answering /ping` | A previous SSH tunnel went stale (the network path dropped after it was established, or the worker behind it died) and left a dead listener on that target's `localTunnelPort`. The wrapper detects and kills it automatically before re-establishing; if you're debugging by hand: `lsof -n -ti TCP:<N> -sTCP:LISTEN \| xargs kill` (example's port is `18765`). |
| Wrapper logs `tunnel is up but worker isn't responding` | The network/SSH path is fine, but the worker process isn't running on the remote host — it does **not** auto-start on boot. The wrapper auto-starts it via that target's `taskName` scheduled task; if that still fails, SSH in and check manually (example: `Get-ScheduledTaskInfo -TaskName RemoteWinWorker` and `Get-Content C:\Users\user\remote-win\worker.log -Tail 30`). |
| `401 unauthorized` | Token mismatch. The exact same `REMOTE_WIN_TOKEN` must be set on both sides. |
| `health` shows `"desktop": false` | `@nut-tree-fork/libnut` failed to load on the worker. Re-run `npm install` on the Windows PC; on Linux X11 is required (Wayland is unsupported). |
| Clicks land in the wrong place | High-DPI scaling; the worker reads DPI from the registry. Verify `health.screen.scaleFactor`; ensure the screenshot resolution matches what the agent reasons against. |
| `health` shows `"browser": false` | No Chrome/Edge/Brave found, or `puppeteer-core` not installed. Browser actions are optional. |
| Screenshot fails on macOS worker | Grant Screen Recording permission to the terminal/host process. |
| Terminal command `refused: …` | Hit a safety guardrail. Use a narrower command; the block is intentional. |
| Self-signed TLS errors from the controller | Set `REMOTE_WIN_INSECURE_TLS=1` (only on a trusted private network). |

## Verify locally before deploying

`remote-win/test/e2e.test.ts` starts a real worker and drives it through the
real client. Run `npm test` in `remote-win/` — it is cross-platform and on the
Mac validates auth, sessions, terminal, file round-trip, native screenshot, and
WebSocket streaming end to end.
