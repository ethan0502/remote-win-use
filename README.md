# remote-win-use

A private, self-hosted remote-desktop automation system, built using
automation primitives originally from [Open Computer Use](https://github.com/coasty-ai/open-computer-use)
but not maintained as a fork of it — this repo's history starts at its own
initial commit. It does one thing: drive a **remote Windows desktop from
an AI coding agent on your Mac**, over any private network the two machines
share, with no hosted backend, no Supabase, no Stripe, no AWS.

Developed and used privately from June 2026 and published on 11 July
2026, so the commit dates reflect publication rather than the
development timeline.

A VPN (WireGuard, in this repo's own deployment and examples) is one way to
get that reachability, not a requirement — the tool only needs the controller
to be able to reach the worker's HTTP/WebSocket port (directly, over a plain
LAN, through an SSH tunnel, via Tailscale, etc.); nothing here is
WireGuard-specific.

It exposes standard MCP (Model Context Protocol) servers, so it isn't tied to
any one agent — Claude Code is the one used throughout this repo's examples
and setup instructions (it's what `~/.claude.json`, `claude mcp get`, etc.
below refer to), but any MCP-compatible client — Cursor, Codex, or otherwise —
can register the same wrapper scripts as its own MCP servers and get the same
`remote_win_*` / `coreldraw_*` / `photoshop_*` tools. The registration
mechanics differ per client (each has its own MCP config format/location), so
adapt the concrete steps in `skills/remote-win-use/SKILL.md` to whichever
client you're using.

Everything lives under **[`remote-win/`](remote-win/)**. The upstream project's
product shell — chat UI, billing, multi-agent orchestration, and the
`app/`/`electron/`/`mcp/`/`backend/`-style infra around it — was never part of
this repo's actual usage and has since been deleted outright; only the
automation *core* (`@nut-tree-fork/libnut` for input, PowerShell/bash for
terminal, `puppeteer-core` for browser) was reused, and it now lives entirely
inside `remote-win/`.

The day-to-day usage guide lives in
**[`skills/remote-win-use/SKILL.md`](skills/remote-win-use/SKILL.md)** — setup,
env vars, troubleshooting tables, and the CorelDRAW/Photoshop MCP routes are
documented there in full. This README is the architecture map.

<br />

---

## What problem this solves

Your AI coding agent (Claude Code, Cursor, Codex, ...) runs on the Mac. The
thing that needs controlling — mouse, keyboard, screenshots, a terminal,
CorelDRAW, Photoshop — is a Windows PC reachable over some private network
path (this repo's own deployment uses WireGuard, but any reachable path
works). `remote-win/` bridges that gap with two small processes and a shared
secret:

```
Mac (controller)
+---------------------+
| AI coding agent     |
|   MCP: remote_win_* |
|   MCP: coreldraw_*  |
|   MCP: photoshop_*  |
|                     |
| remote-win CLI      |
+---------------------+
      |
      | HTTP + WebSocket, bearer token, over the private network
      v

Windows target (worker)
+----------------------------+
| remote-win worker          |
|   desktop  (libnut)        |
|   screenshot (PowerShell)  |
|   terminal (pwsh/cmd/bash) |
|   windows / apps / files   |
|   browser (puppeteer-core) |
+----------------------------+
```

One Mac, many Windows (or Linux/macOS) targets. Each target gets its own
registry file, its own MCP server registration, and its own SSH tunnel — none
of them share code paths, so adding a second machine never touches the
worker/controller source.

<br />

---

## Module tree

```
remote-win-use/
├── README.md                          ← you are here (architecture)
├── skills/remote-win-use/SKILL.md      ← usage guide (setup, troubleshooting)
│
└── remote-win/                         ← the entire self-hosted subsystem
    ├── src/
    │   ├── protocol.ts                 ← shared wire contract (action names,
    │   │                                  request/response shapes) — the
    │   │                                  single source of truth both sides
    │   │                                  import from
    │   │
    │   ├── worker/                     ← runs ON the controlled machine
    │   │   ├── index.ts                   entry point (npm run worker)
    │   │   ├── server.ts                  HTTP + WebSocket control plane
    │   │   ├── executor.ts                dispatch table: action name → handler
    │   │   ├── sessions.ts                session/task-id/heartbeat bookkeeping
    │   │   ├── config.ts, logger.ts
    │   │   └── automation/            ← the actual OS-level work
    │   │       ├── desktop.ts             mouse/keyboard/scroll/drag (libnut)
    │   │       ├── apps.ts                launch_app / open_path / open_url
    │   │       ├── windows.ts             list/switch/minimize/maximize/close
    │   │       ├── terminal.ts            PowerShell / cmd / bash execution
    │   │       ├── files.ts               read/write/edit/append/delete
    │   │       ├── screenshot.ts          native capture (no Electron)
    │   │       ├── browser.ts             puppeteer-core driving Chrome/Edge
    │   │       ├── display.ts             multi-monitor + DPI shim
    │   │       ├── security.ts            command/path guardrails
    │   │       └── libnut-loader.ts       lazy native-module load
    │   │
    │   ├── controller/                ← runs ON the Mac
    │   │   ├── client.ts                  typed RemoteWinClient (HTTP/WS)
    │   │   ├── cli.ts                     `remote-win` CLI (bin)
    │   │   └── mcp.ts                     MCP server → remote_win_* tools
    │   │
    │   └── coreldraw/                 ← CorelDRAW-specific MCP, self-contained
    │       ├── client.ts                  PowerShell COM automation
    │       │                                (early-bound ExportBitmap via
    │       │                                 runtime TLB→.NET interop)
    │       └── mcp.ts                     MCP server → coreldraw_* tools
    │
    ├── scripts/
    │   ├── remote-win-mcp-wrapper.sh          generic desktop MCP, per target
    │   ├── remote-coreldraw-mcp-wrapper.sh    CorelDRAW MCP, per target
    │   ├── remote-photoshop-mcp-wrapper.sh    routes a 3rd-party MCP remotely
    │   └── lib/resolve-target.sh              shared: registry → connection config
    │
    ├── targets/
    │   └── <name>.json                 one file per machine (sshTarget,
    │                                      remoteBind, localTunnelPort, ...)
    │                                      — NOT the bearer token, that stays
    │                                      in ~/.claude.json's env block
    │
    └── test/
        ├── unit.test.ts                pure-logic unit tests
        ├── e2e.test.ts                 real worker + real client, cross-platform
        └── win32-smoke.test.ts         win32-only branches, self-skips off-Windows
```

<br />

---

## Sequence: a screenshot-driven click, end to end

The steady-state loop every `remote_win_*` desktop interaction follows:

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant MCP as controller/mcp.ts
    participant Client as controller/client.ts
    participant WS as worker/server.ts
    participant Exec as worker/executor.ts
    participant Auto as automation/desktop.ts

    CC->>MCP: remote_win_screenshot()
    MCP->>Client: client.action({command:"screenshot"})
    Client->>WS: HTTP POST /action (bearer token)
    WS->>Exec: dispatch("screenshot")
    Exec->>Auto: captureScreenshot()
    Auto-->>Exec: JPEG buffer
    Exec-->>WS: {success, screenshot}
    WS-->>Client: 200 OK
    Client-->>MCP: result
    MCP-->>CC: image content block

    Note over CC: model looks at the image,<br/>decides where to click

    CC->>MCP: remote_win_click(x, y)
    MCP->>Client: action({command:"click", x, y})
    Client->>WS: HTTP POST /action
    WS->>Exec: dispatch("click")
    Exec->>Auto: desktopClick({x, y})
    Auto->>Auto: moveMouseAbsolute(x, y)
    Auto->>Auto: sleep(30ms)  // settle before click
    Auto->>Auto: libnut.mouseClick()
    Auto-->>Exec: {success, message}
    Exec-->>WS: result
    WS-->>Client: 200 OK
    Client-->>MCP: result
    MCP-->>CC: "Clicked at (x, y)"
```

The 30ms settle between move and click (added 2026-07-07) matters: without
it, some Windows hit-testing — observed in Explorer's ListView — treats a
same-tick synthesized move+click as not a real click and never renders a
selection, even though the click coordinates and OS focus are both correct.

<br />

---

## Sequence: wrapper self-healing (SSH tunnel + worker autostart)

Every MCP server registration points at a wrapper script, not directly at the
worker. The wrapper exists because "the tunnel/worker died since last time"
is the normal case for a machine reached over an intermittent network path
(VPN, SSH-only host, or otherwise), not the exception — the calling agent
should never have to know that.

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant W as remote-win-mcp-wrapper.sh
    participant Reg as targets/name.json
    participant Tun as local SSH tunnel
    participant Win as Windows target

    CC->>W: spawn (REMOTE_WIN_TARGET=example)
    W->>Reg: read sshTarget, remoteBind,<br/>localTunnelPort, taskName
    W->>Tun: GET http://127.0.0.1:PORT/ping

    alt tunnel already up and healthy
        Tun-->>W: 200 OK
    else port bound but dead (stale tunnel)
        W->>Tun: kill stale process
        W->>Tun: ssh -L PORT:remoteBind sshTarget
        Tun-->>W: tunnel established
    else nothing listening
        W->>Tun: ssh -L PORT:remoteBind sshTarget<br/>(short ConnectTimeout — fail fast if the network path is down)
        Tun-->>W: tunnel established
    end

    W->>Win: GET /ping through tunnel
    alt worker responds
        Win-->>W: 200 OK
    else worker not running (doesn't autostart on boot)
        W->>Win: ssh sshTarget "Start-ScheduledTask taskName"
        W->>Win: retry /ping for ~10s
        Win-->>W: 200 OK (once it comes up)
    end

    Note over W: exec remote-win-mcp with<br/>REMOTE_WIN_URL pointed at the tunnel
    Note over CC,Win: from here it's the normal stdio MCP session
```

A downed underlying network path itself is the one failure this can't fix —
if you're on WireGuard (as this repo's own deployment is), that means
reopening the WireGuard.app GUI (App Store build, no headless CLI toggle);
for another transport, whatever brings that path back — but the wrapper
fails fast instead of hanging toward the calling agent's connect timeout,
and says exactly which step failed.

<br />

---

## CorelDRAW MCP (COM automation through a second session)

The CorelDRAW route doesn't reuse the desktop worker at all — no
click/screenshot involved. It's a **second, independent MCP server**
(`coreldraw-mcp-<target>`) that shells out to PowerShell COM automation
directly against `CorelDRAW.Application`. It has its own client
(`src/coreldraw/client.ts`), its own MCP server (`src/coreldraw/mcp.ts`), and
its own wrapper (`scripts/remote-coreldraw-mcp-wrapper.sh`) — nothing here
touches `worker/` or `controller/`.

### Component architecture

```mermaid
flowchart LR
    CC["Claude Code"] -->|"stdio (MCP)"| Wrap["remote-coreldraw-mcp-wrapper.sh<br/>(Mac)"]
    Wrap -->|"ssh -T sshTarget<br/>(reads targets/name.json)"| SSH["SSH stdio passthrough"]

    subgraph Win["Windows target"]
        SSH --> MCPS["coreldraw/mcp.ts<br/>MCP server: 8 coreldraw_* tools"]
        MCPS --> Client["coreldraw/client.ts<br/>builds PowerShell scripts,<br/>parses JSON stdout"]
        Client -->|"spawn -EncodedCommand"| PS["powershell.exe"]
        PS -->|"New-Object -ComObject"| COM["CorelDRAW.Application<br/>(COM, Session 0)"]
        PS -.->|"first call / version bump"| Interop["VGCoreAuto.Interop.vMAJOR.dll<br/>cached under %LOCALAPPDATA%\\remote-win\\interop\\"]
        Interop -.-> PS
    end

    style COM fill:#fff4eb,stroke:#b4703c
    style MCPS fill:#ebf4ff,stroke:#3c6eb4
    style Client fill:#ebf4ff,stroke:#3c6eb4
```

Everything inside the `Win` box runs in whatever session spawned it — for
the SSH route shown here, that's **Session 0**, which is why the COM instance
it drives is invisible to any screenshot (see the sequence diagram below).

### Tools

| Tool | Does |
| --- | --- |
| `coreldraw_ping` | Start or attach to `CorelDRAW.Application`, report reachability + version + visibility. |
| `coreldraw_get_version` | Installed CorelDRAW version and install path. |
| `coreldraw_open_document` | Open a `.cdr` path; optional `visible` toggle. |
| `coreldraw_get_document_state` | Active document name/path/page-count/size/selection-count/dirty flag. |
| `coreldraw_export_pdf` | `Document.PublishToPDF` — works late-bound, no gotchas. |
| `coreldraw_export_png` | Early-bound `ExportBitmap` (see below) — current page, RGB, 96 DPI, optional width/height. |
| `coreldraw_list_shapes` | Enumerate shapes on the active page: per-layer type/name/center/size/uniform-fill-RGB. **The preferred verification channel** — see below. |
| `coreldraw_run_powershell` | Escape hatch for vetted COM/VBA/JS probing when a signature is unknown; don't guess, reflect the type library instead (see below). |

### Sequence: an export call, end to end

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant W as remote-coreldraw-mcp-wrapper.sh
    participant SSH as ssh -T (stdio passthrough)
    participant MCP as coreldraw/mcp.ts (on Windows)
    participant Client as coreldraw/client.ts
    participant PS as powershell.exe
    participant COM as CorelDRAW.Application (COM)

    CC->>W: spawn (REMOTE_WIN_TARGET=example)
    W->>SSH: ssh -T sshTarget "cd remote-win#59; node dist/coreldraw/mcp.js"
    SSH->>MCP: stdio JSON-RPC begins
    CC->>MCP: coreldraw_export_png({outputPath, width, height})
    MCP->>Client: exportPng(outputPath, sourcePath, width, height)
    Client->>PS: spawn powershell -EncodedCommand SCRIPT

    PS->>COM: New-Object -ComObject CorelDRAW.Application
    PS->>PS: check %LOCALAPPDATA%\remote-win\interop\<br/>VGCoreAuto.Interop.vMAJOR.dll

    alt interop assembly cached
        PS->>PS: Assembly.LoadFrom(cached dll)
    else not cached (first call, or version bump)
        PS->>PS: TypeLibConverter.ConvertTypeLibToAssembly<br/>(VGCoreAuto.tlb → in-memory assembly)
        PS->>PS: SetCurrentDirectory(cache dir)#59; Assembly.Save(...)
    end

    PS->>COM: reflected IVGDocument.ExportBitmap(16 args)<br/>— early-bound call, NOT late-bound COM dispatch
    COM-->>PS: ExportFilter object
    PS->>COM: ExportFilter.Finish()  ← file is only written after this
    PS-->>Client: stdout JSON {outputPath, exists, source}
    Client-->>MCP: CorelDrawResult
    MCP-->>CC: tool result

    Note over COM: this CorelDRAW.Application instance lives in<br/>Windows Session 0 (SSH-spawned) — separate and<br/>invisible from whatever's open on the interactive<br/>desktop (Session 1). No screenshot can ever see it.
```

### Why early binding, specifically

`ExportBitmap`/`Export` cannot be called **late-bound** from PowerShell:
direct calls get misdispatched as property-sets
(`Exception setting "ExportBitmap": Cannot convert...`), and even a clean
`IDispatch::Invoke` with correctly-typed VARIANTs still fails with
`DISP_E_TYPEMISMATCH` — this specific COM surface rejects late binding
outright, on this CorelDRAW version. The fix `client.ts` uses: convert
`VGCoreAuto.tlb` (found under CorelDRAW's `Programs64\TypeLibs\`, resolved
from `Application.Path` with an `HKEY_CLASSES_ROOT\TypeLib` registry fallback)
into a real .NET interop assembly at runtime via
`TypeLibConverter.ConvertTypeLibToAssembly`, then reflect and invoke
`IVGDocument.ExportBitmap` as an early-bound method. That assembly is cached
at `%LOCALAPPDATA%\remote-win\interop\VGCoreAuto.Interop.v<major>.dll` (keyed
off `$app.Version`'s leading digits, extracted with a regex — not a
dot-split, since the string is literally `"Version 27.0.0.121"`), saving
~1s/call after the first. Two things bit this while building it, both purely
PowerShell/.NET traps rather than CorelDRAW ones: variables are
case-insensitive (`$M` silently clobbers `$m`), and `Push-Location` does
**not** move the Win32 process CWD that `AssemblyBuilder.Save` writes to —
only `[System.IO.Directory]::SetCurrentDirectory()` does.

The real signature this uncovered (CorelDRAW 2026 / v27; found by reflecting
the type library, not guessing) — 16 parameters, 14 optional:

```
ExportBitmap(FileName, Filter, Range=1, ImageType=4, Width=0, Height=0,
             ResolutionX=72, ResolutionY=72, AntiAliasingType=1,
             Dithered=False, Transparent=False, UseColorProfile=True,
             MaintainLayers=False, Compression=0, PaletteOptions, ExportArea)
  → ExportFilter   (call .Finish() or nothing is written to disk)
```

Filter constants worth keeping: `cdrPNG=802`, `cdrJPEG=774`, `cdrTIFF=772`,
`cdrBMP=769` — an earlier version of this code used `774` for PNG output,
which is JPEG.

### Verification, in order of preference

A rendered image can't tell two identically-colored overlapping shapes apart
— it bit this project once (a stray `CreateEllipse2` bounding-box mixup left
an 11.5"×8" oval hidden under an intended 3"×3" circle; both looked like one
dark blob).

```mermaid
flowchart TD
    Q["Need to verify a CDR canvas change?"]
    Q --> A["1. coreldraw_list_shapes /<br/>coreldraw_get_document_state"]
    A -->|"ground truth: type, center,<br/>size, fill RGB per shape"| Done1(["done — this alone catches<br/>duplicate/overlapping shapes<br/>no render ever could"])

    A -.->|"want a visual too"| B["2. coreldraw_export_png<br/>→ scp file to the Mac<br/>→ view it"]
    B --> Done2(["clean canvas-only render,<br/>no window clutter,<br/>works from any session"])

    Q -.->|"only if it's Session-1<br/>interactive UI, e.g. an<br/>installer/login dialog"| C["3. remote_win_screenshot"]
    C --> Warn(["⚠ never for CDR canvas —<br/>the COM instance runs in<br/>Session 0, off-screen"])

    style Done1 fill:#eaf7ea,stroke:#3c8f3c
    style Done2 fill:#eaf7ea,stroke:#3c8f3c
    style Warn fill:#fdeaea,stroke:#b43c3c
```

1. **`coreldraw_list_shapes` / `coreldraw_get_document_state`** — object-model
   ground truth. Catches duplicate/overlapping shapes no render can.
2. **`coreldraw_export_png` → `scp` the file to the Mac → view it** — a clean
   canvas-only render, no window clutter, no z-order/focus dependency, works
   regardless of session. `remote_win_file_read` can't carry it (text-only,
   10KB cap); `scp <sshTarget>:'C:\...\out.png' /local/path` is the direct
   route since this project already SSHes to every target.
3. **`remote_win_screenshot`** — only useful for Session-1 interactive UI
   (installer dialogs, login prompts). Never for CorelDRAW canvas content:
   the CDR MCP's `CorelDRAW.Application` instance runs in Session 0 and is
   simply not on the screen this would capture.

### Deployment note

`src/coreldraw/` isn't published anywhere — `dist/coreldraw/{client,mcp}.js`
is pushed straight to `C:\Users\<user>\remote-win\dist\coreldraw\` via
`remote_win_file_write` after a local `npm run build`, reusing the
`node_modules` (`@modelcontextprotocol/sdk`, `zod`) already present from the
generic worker's own install. There's no remote build step; if `client.ts`
changes, rebuild locally and re-push both compiled files.

<br />

---

## Session model: the recurring gotcha

Two completely different bugs this project has hit — a headless CorelDRAW
instance invisible to screenshots, and win32 tests that couldn't see a
window they'd just opened — traced back to the same root cause. Worth
internalizing once rather than rediscovering per subsystem:

```
Windows session 0 (services, SSH-spawned processes)
+---------------------------------------+
| no window station                     |
| GUI apps launch, get a real PID,      |
| but create no visible window          |
|                                       |
| coreldraw_* MCP server                |
| (spawned via SSH stdio)               |
| -> its own headless                   |
|    CorelDRAW.Application COM instance |
+---------------------------------------+
      ^
      | raw `ssh ... npx vitest`
      | raw `ssh ... node mcp.js`
      | any ad hoc SSH command

Windows session 1 (interactive desktop)
+----------------------------------+
| the actual monitor               |
| remote-win worker runs here (per |
| Setup: "run in the user's        |
| interactive session")            |
|                                  |
| remote_win_* tools act here      |
| CorelDRAW window, if open        |
| interactively, lives here too -- |
| separate instance from the one   |
| in Session 0                     |
+----------------------------------+
      ^
      | remote_win_run(...)
      | (executes inside the already-running,
      |  already-interactive worker process)
```

Practical rule: if something needs a *visible* window or must be verified
with `remote_win_screenshot`, drive it through the worker's own session
(`remote_win_run`), not a bare SSH shell. If it's pure COM/object-model work
(CorelDRAW automation), Session 0 is fine and even preferable — it can't
collide with whatever the user has open interactively.

<br />

---

## Multi-target model

```
~/.claude.json (mcpServers)
+---------------------------------------------------+
| remote-win-example                                |
|   env.REMOTE_WIN_TARGET = "example"               |
|   env.REMOTE_WIN_TOKEN = <secret, kept here only> |
|                                                   |
| coreldraw-mcp-example                             |
| photoshop-mcp-example                             |
|                                                   |
| remote-win-<new>                                  |
| coreldraw-mcp-<new>                               |
+---------------------------------------------------+
      |
      | reads ->  remote-win/targets/*.json
      | (token never stored in the registry --
      |  only in ~/.claude.json's env block)
      v

remote-win/targets/*.json
+-------------------+
| example.json      |
|   sshTarget       |
|   remoteBind      |
|   localTunnelPort |
|   sshIdentity     |
|   taskName        |
|   autostartWorker |
+-------------------+

Adding a second machine:
  1. new targets/<new>.json
  2. new mcpServers block
  3. reconnect -- zero code changes
```

Every wrapper script is invoked identically; only `REMOTE_WIN_TARGET` (and
the per-target token) differ between registrations. `localTunnelPort` must be
unique per target since several tunnels can be alive concurrently.

<br />

---

## Getting started

```bash
cd remote-win
npm install            # @nut-tree-fork/libnut + puppeteer-core: worker-only
npm run build          # tsc — compiles to dist/
npm test                # unit + e2e (cross-platform) + win32-smoke (self-skips off-Windows)
```

Everything else — env vars, worker startup on the Windows side, MCP
registration JSON, direct-connection mode (no SSH tunnel), and the full
troubleshooting table — is in
**[`skills/remote-win-use/SKILL.md`](skills/remote-win-use/SKILL.md)**. Read
that before operating a target for the first time; this README is the map,
not the manual.

<br />

---

## Security model

- The worker is a full remote-control surface, protected **only** by a bearer
  token and by binding to the private-network interface (VPN, LAN, or
  whatever the controller actually reaches it through) — never `0.0.0.0` on
  an untrusted network.
- Token comparison is timing-safe; on the WebSocket channel it travels in the
  `hello` frame body, not the URL.
- Built-in guardrails refuse catastrophic shell commands (`rm -rf /`, disk
  format, shutdown, fork bombs) and block credential paths (`~/.ssh`, cloud
  creds); secrets are stripped from spawned-shell environments.
- Prefer TLS (`REMOTE_WIN_TLS_*`) if the transport isn't already encrypted at
  the network layer (a VPN gives you this for free; a plain LAN or SSH
  tunnel may not).

<br />

---

## License

Inherited from Open Computer Use: [Apache License 2.0](LICENSE). This is now
a private repository; the upstream project's hosted product, billing, and
marketing material referenced in the original README no longer apply here.
