Clone `coasty-ai/open-computer-use` into your local workspace first, then modify the local clone in place.

Repository:
`https://github.com/coasty-ai/open-computer-use`

My VPN config and network docs:
`[PASTE_VPN_CONFIG_DOCS_PATH_HERE]`

Goal:
Make this repo support remote full Windows desktop control in this architecture:

* Claude Code runs on my Mac
* A remote Windows PC, reachable over VPN, runs the worker/executor
* The Windows machine executes mouse, keyboard, screenshots, app launch, browser, and terminal actions locally
* My Mac acts as the controller/orchestrator only

Requirements:

* Start by cloning the repo locally
* Audit the repo architecture first
* Then choose the minimum viable clean design
* Then implement the code changes in the local clone
* Preserve current OSS behaviour where possible

Build a self-hosted remote-control path that does not depend on the hosted coasty.ai backend or on Supabase / Stripe / AWS.

Add:

* a Windows worker mode
* a Mac controller path usable by Claude Code
* secure controller-to-worker communication over VPN/private network
* authentication, session/task IDs, heartbeats, logs, screenshot streaming, cancellation, and retries
* support for desktop UI control, browser actions, and terminal / PowerShell / cmd execution on the Windows machine
* documentation, config examples, and tests where feasible

Preferred interface:
Implement at least one, ideally both:

* an MCP surface Claude Code on my Mac can use to control the remote Windows worker
* a CLI surface for the Mac controller

Constraints:

* Keep the remote-control path self-hostable
* Do not stop at planning
* Do not hand-wave missing pieces
* Reuse existing sessions/runs/machines/workflows abstractions where sensible
* Isolate Windows-specific code cleanly
* Update docs if current README claims no longer match reality

Execution process:

1. Clone the repository locally
2. Inspect the repo and map the relevant modules
3. Briefly explain the chosen design
4. Implement the changes step by step
5. Summarize changed files and diffs
6. Document how to run the Mac controller and the remote Windows worker end to end
7. Use the VPN config/docs at this path if relevant: `[PASTE_VPN_CONFIG_DOCS_PATH_HERE]`

After all implementation, testing, and documentation work is complete, create a skill named `remote-win-use` in the local repository that explains how to use the new remote Windows control capability. The created skill should:

* be named exactly `remote-win-use`
* be written only after the code changes are finished
* describe the final architecture as actually implemented, not the planned architecture
* include setup steps for the Mac controller and Windows worker
* include required environment variables, config files, and security assumptions
* include example commands and an end-to-end usage flow
* include troubleshooting notes for common failures
* be placed in a clear, appropriate location in the repository using the repo’s preferred skill structure if one exists, otherwise create a clean, obvious structure for it

Definition of done:
I can run the controller on my Mac, run the worker on a remote Windows PC over VPN, connect them securely, and use Claude Code through this repo to drive the Windows desktop remotely, and the repository contains a completed skill named `remote-win-use` documenting the finished implementation.

Begin by cloning the repository locally and implementing the minimum viable path.
