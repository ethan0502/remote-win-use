# remote-win — self-hosted remote Windows desktop control

`remote-win` adds a **fully self-hosted** path to drive a remote desktop from
your Mac, without the hosted coasty.ai backend, Supabase, Stripe, or AWS.

```
┌─────────────────────────────┐         private network (VPN)         ┌──────────────────────────────┐
│ Mac (controller / orchestr.)│  ── HTTP + WebSocket, bearer token ─▶ │ Windows PC (worker / executor) │
│                             │                                       │                                │
│  • Claude Code  ──MCP──▶    │                                       │  remote-win-worker             │
│  • remote-win CLI           │  ◀── results, screenshots, logs ───   │   • mouse/keyboard (libnut)    │
│                             │                                       │   • screenshots (native)       │
│  (no desktop control here)  │                                       │   • PowerShell/cmd terminal    │
└─────────────────────────────┘                                       │   • app launch, browser, files │
                                                                      └──────────────────────────────┘
```

The Mac is the **controller/orchestrator only**. All mouse, keyboard,
screenshot, app-launch, browser, and terminal actions execute **locally on the
Windows machine**.

## What this reuses from open-computer-use

The OSS Electron app (`electron/src/main/`) already contains a complete local
automation core. `remote-win` reuses that exact backend so the worker speaks
the same command vocabulary the rest of the project emits:

| OSS module | remote-win reuse |
| --- | --- |
| `desktop-automation.ts` (`@nut-tree-fork/libnut`) | `src/worker/automation/desktop.ts` — same signed native input backend, key vocabulary, DPI/scroll logic, made headless |
| `terminal.ts` | `src/worker/automation/terminal.ts` — same PowerShell/bash exec contract |
| `file-ops.ts` | `src/worker/automation/files.ts` — ported as-is |
| `browser-automation.ts` | `src/worker/automation/browser.ts` — puppeteer-core, optional |
| `local-executor.ts` command registry | `src/worker/executor.ts` — same command names + param normalisation |
| `security.ts` | `src/worker/automation/security.ts` — distilled guardrails |
| `screenshot.ts` (Electron `desktopCapturer`) | replaced by `src/worker/automation/screenshot.ts` — native, Electron-free capture |

What the OSS repo does **not** ship is the orchestrator (the FastAPI/coasty
backend that sends commands to the Electron worker). `remote-win` provides a
self-hosted replacement for exactly that gap: a tiny control plane on the worker
plus a Mac-side client, CLI, and MCP server.

## Layout

```
remote-win/
  src/
    protocol.ts            shared wire protocol (actions, results, frames)
    worker/                runs on the Windows PC
      index.ts             entrypoint (remote-win-worker)
      server.ts            HTTP + WebSocket control plane (auth, sessions, …)
      executor.ts          command dispatch → automation
      sessions.ts          session/task ids, heartbeats, cancellation
      config.ts logger.ts
      automation/          desktop, screenshot, terminal, files, apps, windows, browser
    controller/            runs on the Mac
      client.ts            typed HTTP/WS client
      cli.ts               remote-win CLI
      mcp.ts               MCP server for Claude Code (remote-win-mcp)
    coreldraw/             runs on the Windows PC where CorelDRAW is installed
      client.ts            PowerShell COM client for CorelDRAW.Application
      mcp.ts               CorelDRAW/CDR MCP server (coreldraw-mcp)
    scripts/
      remote-coreldraw-mcp-wrapper.sh
                            Mac-side SSH stdio route for coreldraw-mcp
  test/                    unit + full e2e (worker+client) tests
  .env.example
```

## Quick start

### 1. Install (both machines)

```bash
cd remote-win
npm install        # @nut-tree-fork/libnut + puppeteer-core are optional deps
```

The native input library (`@nut-tree-fork/libnut`) is only needed on the
**worker**; the controller (Mac) works without it.

### 2. One shared secret

```bash
openssl rand -hex 32        # use this same value on BOTH machines
```

### 3. Start the worker on the Windows PC

PowerShell:

```powershell
$env:REMOTE_WIN_TOKEN = "<the hex secret>"
$env:REMOTE_WIN_HOST  = "10.0.0.2"   # bind the VPN interface, not 0.0.0.0
$env:REMOTE_WIN_PORT  = "8765"
npm run worker        # dev (tsx)    — or: npm run build && node dist/worker/index.js
```

If `REMOTE_WIN_HOST` is omitted, the worker binds to `127.0.0.1`. Set it
explicitly to your VPN/private-network address when you want the Mac controller
to reach it from another machine.

### 4. Drive it from the Mac

```bash
export REMOTE_WIN_TOKEN="<the same hex secret>"
export REMOTE_WIN_URL="http://10.0.0.2:8765"

npm run controller -- health
npm run controller -- screenshot -o shot.jpg
npm run controller -- run "Get-Process | Select-Object -First 5"
npm run controller -- launch notepad
npm run controller -- type "hello from my Mac"
npm run controller -- key ctrl+s
```

(After `npm run build`, the `remote-win` / `remote-win-worker` / `remote-win-mcp`
bins are available directly.)

### 5. Use it from Claude Code (MCP)

Add to your Claude Code MCP config (`~/.claude.json` or project `.mcp.json`):

```json
{
  "mcpServers": {
    "remote-win": {
      "command": "npx",
      "args": ["tsx", "/ABSOLUTE/PATH/remote-win/src/controller/mcp.ts"],
      "env": {
        "REMOTE_WIN_URL": "http://10.0.0.2:8765",
        "REMOTE_WIN_TOKEN": "<the same hex secret>"
      }
    }
  }
}
```

Claude Code then has tools like `remote_win_screenshot` (returns the screen as
an image), `remote_win_click`, `remote_win_type`, `remote_win_key`,
`remote_win_run`, `remote_win_launch_app`, and `remote_win_action`.

## CorelDRAW/CDR MCP

The repository also contains the first-party CorelDRAW MCP server and client:

- `src/coreldraw/client.ts`: runs on Windows and calls
  `CorelDRAW.Application` through local PowerShell COM automation.
- `src/coreldraw/mcp.ts`: exposes `coreldraw_*` MCP tools over stdio.
- `scripts/remote-coreldraw-mcp-wrapper.sh`: runs on the Mac, resolves
  `REMOTE_WIN_TARGET` through `targets/<name>.json`, and forwards stdio over
  SSH to the Windows-side `coreldraw-mcp` process.

Build it with the rest of the package:

```bash
npm run build
```

Run the MCP server directly on a Windows target:

```powershell
cd C:\Users\user\remote-win
node dist/coreldraw/mcp.js
```

Or route it from the Mac through the target registry:

```bash
REMOTE_WIN_TARGET=example \
  /path/to/remote-win-use/remote-win/scripts/remote-coreldraw-mcp-wrapper.sh
```

Default remote command:

```powershell
cd C:\Users\user\remote-win; node dist/coreldraw/mcp.js
```

Override it per target with `CORELDRAW_MCP_REMOTE_COMMAND` if the checkout lives
somewhere else. Use `CORELDRAW_MCP_PROBE_COMMAND` for no-MCP preflights such as
`node --version` or a direct COM check.

Initial tools: `coreldraw_ping`, `coreldraw_get_version`,
`coreldraw_open_document`, `coreldraw_get_document_state`,
`coreldraw_export_pdf`, `coreldraw_export_png`, and
`coreldraw_run_powershell`.

Do not claim CDR automation works on a target until CorelDRAW is installed
there and both a COM probe plus at least one real `.cdr` open/export smoke test
pass.

## Security model

- **Bearer token** on every request (timing-safe compare). HTTP via the
  `Authorization` header; WebSocket via the first `hello` frame body (never the
  URL — same convention as the OSS ws-bridge).
- **Bind to the VPN interface** (`REMOTE_WIN_HOST=10.0.0.2`). The worker is a
  full remote-control surface — never expose it on `0.0.0.0` on an untrusted
  network. Optional TLS (`REMOTE_WIN_TLS_KEY` / `REMOTE_WIN_TLS_CERT`) if the
  link isn't already encrypted by the VPN.
- **Guardrails** preserved from the OSS code: catastrophic shell commands are
  refused, credential paths (`~/.ssh`, cloud creds) are blocked, and secrets are
  stripped from the environment handed to spawned shells.

## Config reference

See `.env.example`. Worker: `REMOTE_WIN_TOKEN` (required),
`REMOTE_WIN_HOST` (defaults to `127.0.0.1`; set a VPN IP for remote access),
`REMOTE_WIN_PORT`, `REMOTE_WIN_TLS_KEY/CERT`, `REMOTE_WIN_SESSION_TTL_MS`,
`REMOTE_WIN_HEARTBEAT_MS`, `REMOTE_WIN_LOG_LEVEL`. Controller: `REMOTE_WIN_URL`,
`REMOTE_WIN_TOKEN`, `REMOTE_WIN_INSECURE_TLS`.

## Tests

```bash
npm test          # unit + full e2e (starts a real worker, drives it via the client)
npm run typecheck
```

The e2e suite is cross-platform: on the Mac it exercises the whole control plane
(auth, sessions, terminal, file round-trip, native screenshot, WebSocket
streaming) — useful for validating changes before deploying the worker to Windows.
