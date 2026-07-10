/**
 * Shell execution — adapted from the OSS electron/src/main/terminal.ts.
 * PowerShell on Windows, bash on Unix. Keeps the OSS robustness contract:
 * single-resolve, watchdog, separate stdout/stderr, exit_code, dangerous-command
 * blocking, and env sanitisation. Adds an explicit `shell` parameter so the
 * controller can request cmd.exe vs powershell.exe on Windows.
 */
import { execFile } from 'child_process'
import * as os from 'os'
import { sanitizeChildEnv, checkDangerousCommand } from './security.js'

const MAX_OUTPUT_BUFFER_BYTES = 10 * 1024 * 1024

interface TerminalSession { id: string; cwd: string }
const sessions: Map<string, TerminalSession> = new Map()
let sessionCounter = 0

export async function connectTerminal(params: { cwd?: string } = {}): Promise<any> {
  const id = `term_${++sessionCounter}`
  const cwd = params.cwd || os.homedir()
  sessions.set(id, { id, cwd })
  return { success: true, session_id: id, cwd, message: `Terminal session ${id} created` }
}

export async function closeTerminal(params: { session_id?: string } = {}): Promise<any> {
  if (params.session_id) sessions.delete(params.session_id)
  return { success: true, message: `Terminal session ${params.session_id || 'default'} closed` }
}

/** Resolve which shell+args to use. `shell` may be 'powershell' | 'cmd' | 'bash'. */
function resolveShell(requested?: string): { shell: string; build: (cmd: string) => string[] } {
  const isWin = process.platform === 'win32'
  const want = (requested || '').toLowerCase()
  if (isWin && want === 'cmd') {
    return { shell: 'cmd.exe', build: (cmd) => ['/d', '/s', '/c', cmd] }
  }
  if (isWin) {
    return {
      shell: 'powershell.exe',
      build: (cmd) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', cmd],
    }
  }
  return { shell: '/bin/bash', build: (cmd) => ['-c', cmd] }
}

export async function executeTerminal(params: {
  command: string
  timeout?: number
  session_id?: string
  cwd?: string
  shell?: string
}): Promise<any> {
  const command = params?.command
  const timeout = typeof params?.timeout === 'number' && params.timeout > 0 ? params.timeout : 60
  if (typeof command !== 'string' || !command.trim()) {
    return { success: false, output: '', stdout: '', stderr: '', exit_code: -1, error: 'terminal_execute called without a "command" string parameter' }
  }
  const risk = checkDangerousCommand(command)
  if (risk.blocked) {
    return { success: false, output: '', stdout: '', stderr: '', exit_code: -1, error: risk.reason }
  }

  let cwd = params.cwd || os.homedir()
  if (params.session_id && sessions.has(params.session_id)) cwd = sessions.get(params.session_id)!.cwd

  const { shell, build } = resolveShell(params.shell)
  const args = build(command)

  return new Promise((resolve) => {
    let resolved = false
    const finish = (result: any) => { if (!resolved) { resolved = true; resolve(result) } }
    let child: ReturnType<typeof execFile> | null = null
    try {
      child = execFile(shell, args, { cwd, timeout: timeout * 1000, maxBuffer: MAX_OUTPUT_BUFFER_BYTES, env: sanitizeChildEnv() }, (error, stdout, stderr) => {
        const out = stdout || ''
        const err = stderr || ''
        const combined = err ? `${out}${out && '\n'}${err}` : out
        let exitCode = 0
        let errorMsg: string | undefined
        if (error) {
          if (typeof error.code === 'number') { exitCode = error.code; errorMsg = `Exit code ${exitCode}` + (err ? `: ${err.trim().slice(0, 500)}` : '') }
          else if (typeof error.code === 'string') { exitCode = -1; errorMsg = `Failed to launch ${shell} (${error.code}): ${error.message}` }
          else if ((error as any).killed) { exitCode = -1; errorMsg = `Command timed out after ${timeout}s and was killed` }
          else { exitCode = -1; errorMsg = error.message || String(error) }
        }
        finish({ success: !error, output: combined.slice(0, 5000), stdout: out.slice(0, 5000), stderr: err.slice(0, 5000), exit_code: exitCode, error: errorMsg })
      })
      const watchdog = setTimeout(() => {
        try { child?.kill('SIGKILL') } catch { /* ignore */ }
        finish({ success: false, output: '', stdout: '', stderr: '', exit_code: -1, error: `Command exceeded ${timeout}s + 2s watchdog and was force-killed` })
      }, (timeout + 2) * 1000)
      child.on('exit', () => clearTimeout(watchdog))
      child.on('error', () => clearTimeout(watchdog))
    } catch (spawnErr: any) {
      finish({ success: false, output: '', stdout: '', stderr: '', exit_code: -1, error: `Failed to spawn ${shell}: ${spawnErr?.message || spawnErr}` })
    }
  })
}
