/**
 * Window management — list/switch/minimize/maximize/restore/close.
 * Ported from the OSS local-executor.ts window handlers. Window titles are
 * passed via the _RW_WIN_TITLE environment variable (never interpolated into
 * the shell string) to avoid injection — the same hardening the OSS code uses
 * with _COASTY_WIN_TITLE.
 */
import { execFile } from 'child_process'

function runShell(opts: {
  cmd: string
  args: string[]
  parse: (stdout: string) => any
  env?: Record<string, string>
}): Promise<any> {
  return new Promise((resolve) => {
    execFile(opts.cmd, opts.args, { timeout: 8000, maxBuffer: 10 * 1024 * 1024, env: opts.env ? { ...process.env, ...opts.env } : undefined }, (error, stdout) => {
      if (error) return resolve({ success: false, error: error.message })
      try { resolve(opts.parse(stdout)) } catch { resolve({ success: true, output: String(stdout).trim() }) }
    })
  })
}

export async function listWindows(): Promise<any> {
  if (process.platform === 'win32') {
    return runShell({
      cmd: 'powershell.exe',
      // OutputEncoding must be forced to UTF-8: PowerShell 5.1 writes to a pipe in
      // the OEM codepage, which garbles CJK window titles when Node reads UTF-8.
      args: ['-NoProfile', '-Command', '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object Id, MainWindowTitle | ConvertTo-Json'],
      parse: (stdout) => {
        const w = JSON.parse(stdout || '[]')
        const list = (Array.isArray(w) ? w : [w]).map((x: any) => ({ id: String(x.Id), title: x.MainWindowTitle }))
        return { success: true, windows: list, count: list.length }
      },
    })
  }
  if (process.platform === 'linux') {
    return runShell({
      cmd: '/bin/bash',
      args: ['-c', 'wmctrl -l 2>/dev/null || xdotool search --name "" getwindowname %@ 2>/dev/null'],
      parse: (stdout) => {
        const lines = stdout.trim().split('\n').filter(Boolean)
        const windows = lines.map((line, i) => ({ id: String(i), title: line.split(/\s+/).slice(3).join(' ') || line }))
        return { success: true, windows, count: windows.length }
      },
    })
  }
  return runShell({
    cmd: '/usr/bin/osascript',
    args: ['-e', 'tell application "System Events" to get name of every window of every process whose visible is true'],
    parse: (stdout) => {
      const titles = stdout.split(',').map((s) => s.trim()).filter(Boolean)
      return { success: true, windows: titles.map((title, i) => ({ id: String(i), title })), count: titles.length }
    },
  })
}

export async function switchToWindow(params: { window?: string; title?: string }): Promise<any> {
  const title = params.window || params.title || ''
  if (!title) return { success: false, error: 'No window title specified' }
  const env = { _RW_WIN_TITLE: title }
  if (process.platform === 'win32') {
    return runShell({
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-Command',
        `$t = $env:_RW_WIN_TITLE; $w = Get-Process | Where-Object { $_.MainWindowTitle -like "*$t*" } | Select-Object -First 1; ` +
        `if ($w) { [void][System.Reflection.Assembly]::LoadWithPartialName("Microsoft.VisualBasic"); [Microsoft.VisualBasic.Interaction]::AppActivate($w.Id); "Switched" } else { "Not found" }`],
      parse: (stdout) => ({ success: stdout.includes('Switched'), message: stdout.includes('Switched') ? `Switched to "${title}"` : `Window "${title}" not found` }),
      env,
    })
  }
  if (process.platform === 'linux') {
    return runShell({
      cmd: '/bin/bash',
      args: ['-c', 'wmctrl -a "$_RW_WIN_TITLE" 2>/dev/null && echo OK || xdotool search --name "$_RW_WIN_TITLE" windowactivate 2>/dev/null && echo OK'],
      parse: (stdout) => ({ success: stdout.includes('OK'), message: stdout.includes('OK') ? `Switched to "${title}"` : `Window "${title}" not found` }),
      env,
    })
  }
  return runShell({
    cmd: '/usr/bin/osascript',
    args: ['-e', 'tell application "System Events" to set frontmost of (first process whose name contains (system attribute "_RW_WIN_TITLE")) to true'],
    parse: () => ({ success: true, message: `Switched to "${title}"` }),
    env,
  })
}

/**
 * minimize=6 maximize=3 restore=9 via user32 ShowWindow (Windows only).
 *
 * Without a title, these act on "the most recently started window with a
 * title" — a footgun when several windows are open (you can minimize the
 * wrong one). Pass `title` to target a specific window, same as `switch`.
 */
export async function windowOp(op: 'minimize' | 'maximize' | 'restore' | 'close', title?: string): Promise<any> {
  if (process.platform !== 'win32') return { success: true, message: `Window ${op} (limited support on ${process.platform})` }
  const selectProc = title
    ? '$w = Get-Process | Where-Object { $_.MainWindowTitle -like "*$env:_RW_WIN_TITLE*" } | Select-Object -First 1'
    : '$w = Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Sort-Object -Property StartTime -Descending | Select-Object -First 1'
  const showCmd = (n: number) =>
    `Add-Type -Name Win -Namespace Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'; ` +
    `${selectProc}; if ($w) { [Native.Win]::ShowWindow($w.MainWindowHandle, ${n}); "OK" } else { "NOTFOUND" }`
  const map: Record<string, string | undefined> = {
    minimize: showCmd(6),
    maximize: showCmd(3),
    restore: showCmd(9),
    close: `${selectProc}; if ($w) { $w.CloseMainWindow() | Out-Null; "OK" } else { "NOTFOUND" }`,
  }
  const script = map[op]
  if (!script) return { success: false, error: `Unknown window op ${op}` }
  return runShell({
    cmd: 'powershell.exe',
    args: ['-NoProfile', '-Command', script],
    parse: (stdout) => stdout.includes('OK')
      ? { success: true, message: `Window ${op} executed${title ? ` on "${title}"` : ''}` }
      : { success: false, error: title ? `Window "${title}" not found` : 'No window with a title found' },
    env: title ? { _RW_WIN_TITLE: title } : undefined,
  })
}
