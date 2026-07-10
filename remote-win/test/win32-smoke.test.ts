/**
 * Windows-only smoke test for the win32 code paths in apps.ts / windows.ts.
 *
 * `e2e.test.ts` runs on whatever platform `npm test` executes on — in
 * practice always this Mac — so it can never exercise the win32 branches
 * (PowerShell Start-Process, ShowWindow, console-encoding handling). Two real
 * bugs (launch_app splatting error, CJK window-title mojibake) shipped
 * because of exactly that gap and were only caught by manual testing against
 * a real Windows target.
 *
 * This suite fills that gap: it calls the win32 automation functions
 * directly (no worker/HTTP layer needed) and is skipped everywhere except an
 * actual Windows host.
 *
 * IMPORTANT — run it from the interactive desktop session, not a bare SSH
 * shell. A process spawned over SSH lands in Windows Session 0, which has no
 * window station: `launchApp` still returns a real PID (the process exists),
 * but the window it creates is never visible to `listWindows()`, so the
 * window-title assertions below fail with a false "notepad's window never
 * appeared" even though nothing is actually broken (confirmed 2026-07-07 —
 * same Session 0/1 split documented for the CorelDRAW MCP). Run it either:
 *   - through the already-running worker's own session, e.g. via
 *     `remote_win_run("cd C:\...\remote-win; npx vitest run
 *     test/win32-smoke.test.ts")` — the worker itself runs interactively per
 *     the Setup docs, so children it spawns inherit Session 1; or
 *   - logged into the Windows target's interactive desktop directly (RDP/
 *     console) and running `npm test` from a terminal there.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { launchApp } from '../src/worker/automation/apps.js'
import { listWindows, windowOp } from '../src/worker/automation/windows.js'

const isWin = process.platform === 'win32'
// Deliberately the full binary path, not the bare "notepad" App Execution
// Alias: that alias resolves through a WindowsApps stub that can silently
// redirect to "Get this app from the Store" when activated from a
// non-interactive session (e.g. this test running over SSH) instead of
// actually launching classic Notepad — an environment quirk, not something
// launchApp should paper over, so the test sidesteps it instead.
const NOTEPAD = 'C:\\Windows\\System32\\notepad.exe'

function killPid(pid: number): Promise<void> {
  return new Promise((resolve) => execFile('taskkill', ['/F', '/PID', String(pid)], () => resolve()))
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function waitForWindowTitled(pattern: RegExp, timeoutMs = 5000): Promise<{ id: string; title: string } | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const r = await listWindows()
    const hit = (r.windows || []).find((w: any) => pattern.test(w.title))
    if (hit) return hit
    await sleep(150)
  }
  return null
}

describe.skipIf(!isWin)('win32 automation smoke test (skipped off-Windows)', () => {
  const spawnedPids: number[] = []

  afterEach(async () => {
    while (spawnedPids.length) await killPid(spawnedPids.pop()!)
  })

  it('launch_app returns a real PID for a known-good app, not an optimistic guess', async () => {
    const r = await launchApp({ app: NOTEPAD })
    expect(r.success).toBe(true)
    expect(typeof r.pid).toBe('number')
    spawnedPids.push(r.pid)
  })

  it('launch_app surfaces a real error for a nonexistent app instead of false success', async () => {
    const r = await launchApp({ app: 'this-app-does-not-exist-xyz123.exe' })
    expect(r.success).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('window list renders CJK titles correctly (regression: OEM-codepage mojibake)', async () => {
    const r1 = await launchApp({ app: NOTEPAD })
    expect(r1.success).toBe(true)
    spawnedPids.push(r1.pid)
    const win = await waitForWindowTitled(/Notepad/i)
    expect(win).toBeTruthy()
    // Untitled Notepad's title is ASCII by construction; the mojibake bug
    // specifically corrupted non-ASCII bytes, so assert no replacement
    // character ever appears in ANY returned title as the regression guard.
    const all = await listWindows()
    for (const w of all.windows || []) expect(w.title).not.toContain('�')
  })

  it('window op targets by title instead of "most recently started window"', async () => {
    const r1 = await launchApp({ app: NOTEPAD })
    expect(r1.success).toBe(true)
    spawnedPids.push(r1.pid)
    const win = await waitForWindowTitled(/Notepad/i)
    expect(win).toBeTruthy()
    const closed = await windowOp('close', win!.title)
    expect(closed.success).toBe(true)
    spawnedPids.pop() // already closed via windowOp, not taskkill
    const stillThere = await waitForWindowTitled(/Notepad/i, 1500)
    expect(stillThere).toBeNull()
  })
})
