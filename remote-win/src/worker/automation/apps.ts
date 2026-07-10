/**
 * Application launching and opening paths/URLs — a small cross-platform module
 * the OSS Electron worker handled implicitly via the desktop. The self-hosted
 * worker exposes them as first-class actions so the controller can start apps,
 * open files/folders, and open URLs in the default browser.
 *
 * Arguments are passed as an argv array to execFile (never concatenated into a
 * shell string) so app names / paths can't inject shell metacharacters.
 */
import { execFile } from 'child_process'

function run(cmd: string, args: string[], env?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: 15000, windowsHide: false, env: env ? { ...process.env, ...env } : undefined }, (err) => {
      if (err && (err as any).code !== undefined) {
        resolve({ ok: false, error: err.message })
      } else {
        resolve({ ok: true })
      }
    })
    // Detach: GUI apps keep running after we return.
    child.unref?.()
    // Resolve optimistically shortly after spawn — GUI launchers don't exit.
    setTimeout(() => resolve({ ok: true }), 600)
  })
}

/**
 * Windows launch via `Start-Process -PassThru`: this returns the real spawned
 * process object (or throws) instead of the generic run()'s "resolve
 * optimistically after 600ms regardless of outcome" — a launch failure (bad
 * path, missing app) now surfaces as an actual error with a PID never issued,
 * rather than a false "success" from the race.
 */
function runWindowsLaunch(app: string, extra: string[]): Promise<{ ok: boolean; pid?: number; error?: string }> {
  const psScript = extra.length
    ? `try { $p = Start-Process -FilePath $env:_RW_LAUNCH_APP -ArgumentList (ConvertFrom-Json $env:_RW_LAUNCH_ARGS) -PassThru; "PID:$($p.Id)" } catch { "ERROR:$($_.Exception.Message)"; exit 1 }`
    : `try { $p = Start-Process -FilePath $env:_RW_LAUNCH_APP -PassThru; "PID:$($p.Id)" } catch { "ERROR:$($_.Exception.Message)"; exit 1 }`
  const env = {
    ...process.env,
    _RW_LAUNCH_APP: app,
    ...(extra.length ? { _RW_LAUNCH_ARGS: JSON.stringify(extra) } : {}),
  }
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 15000, windowsHide: false, env }, (err, stdout) => {
      const out = String(stdout || '').trim()
      const pidMatch = out.match(/PID:(\d+)/)
      if (pidMatch) return resolve({ ok: true, pid: Number(pidMatch[1]) })
      const errMatch = out.match(/ERROR:(.*)/s)
      resolve({ ok: false, error: errMatch?.[1] || err?.message || 'launch failed with no output' })
    })
  })
}

/** Launch a desktop application by name or executable path, with optional args. */
export async function launchApp(params: { app: string; args?: string[] }): Promise<any> {
  const app = String(params?.app ?? '').trim()
  if (!app) return { success: false, error: 'launch_app requires an "app" name or path' }
  const extra = Array.isArray(params.args) ? params.args.map(String) : []
  try {
    if (process.platform === 'win32') {
      // Start-Process resolves PATH apps (e.g. "notepad", "chrome") and full paths.
      // Values travel via env vars, not argv: with -Command, argv after the
      // script isn't exposed as $args (it's concatenated into the command
      // line), and env vars are data — no shell/PowerShell metacharacter
      // injection.
      const r = await runWindowsLaunch(app, extra)
      return r.ok ? { success: true, message: `Launched ${app}`, pid: r.pid } : { success: false, error: r.error }
    }
    if (process.platform === 'darwin') {
      // `open -a AppName [--args ...]`
      const args = ['-a', app, ...(extra.length ? ['--args', ...extra] : [])]
      const r = await run('open', args)
      return r.ok ? { success: true, message: `Launched ${app}` } : { success: false, error: r.error }
    }
    // Linux: try executing directly; fall back to xdg-open for desktop entries.
    const r = await run(app, extra)
    if (r.ok) return { success: true, message: `Launched ${app}` }
    const r2 = await run('xdg-open', [app])
    return r2.ok ? { success: true, message: `Launched ${app}` } : { success: false, error: r2.error || r.error }
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) }
  }
}

/** Open a file or folder with the OS default handler (Explorer/Finder/xdg-open). */
export async function openPath(params: { path: string }): Promise<any> {
  const target = String(params?.path ?? '').trim()
  if (!target) return { success: false, error: 'open_path requires a "path"' }
  const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const r = await run(opener, [target])
  return r.ok ? { success: true, message: `Opened ${target}` } : { success: false, error: r.error }
}

/** Open a URL in the default browser. */
export async function openUrl(params: { url: string }): Promise<any> {
  const url = String(params?.url ?? '').trim()
  if (!/^https?:\/\//i.test(url)) return { success: false, error: 'open_url requires an http(s) URL' }
  try {
    if (process.platform === 'win32') {
      const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:_RW_OPEN_URL'], { _RW_OPEN_URL: url })
      return r.ok ? { success: true, message: `Opened ${url}` } : { success: false, error: r.error }
    }
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
    const r = await run(opener, [url])
    return r.ok ? { success: true, message: `Opened ${url}` } : { success: false, error: r.error }
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) }
  }
}
