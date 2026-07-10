/**
 * Worker-side safety checks — a compact, dependency-free distillation of the
 * OSS electron/src/main/security.ts. Keeps the genuinely valuable guardrails:
 *
 *   - checkDangerousCommand:  refuse catastrophic shell commands even when the
 *                             controller is fully trusted (defence in depth).
 *   - sanitizeChildEnv:       strip secrets from the env handed to spawned
 *                             shells so a command can't exfiltrate the worker
 *                             token or other credentials.
 *   - validateFilePath:       block reads/writes of well-known credential
 *                             files (ssh keys, cloud creds, password stores).
 *
 * The self-hosted worker trusts an authenticated controller, but these checks
 * still matter: they bound the blast radius of a confused agent or a leaked
 * token, and they preserve the OSS behaviour the file-ops/terminal modules
 * were written against.
 */
import * as os from 'os'
import * as path from 'path'

// ─── Dangerous command interception ────────────────────────────────────────

const DANGEROUS_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-rf?\s+(\/|~|\$HOME)(\s|$)/i, reason: 'refused: recursive delete of a root/home path' },
  { re: /\b(mkfs|fdisk|diskpart)\b/i, reason: 'refused: disk formatting / partitioning command' },
  { re: /\bdd\s+.*of=\/dev\//i, reason: 'refused: raw write to a block device' },
  { re: /:\(\)\s*\{.*\};\s*:/, reason: 'refused: shell fork bomb' },
  { re: /\bFormat-Volume\b/i, reason: 'refused: PowerShell volume format' },
  { re: /\bRemove-Item\b.*\b-Recurse\b.*\b(C:\\|\$env:USERPROFILE|\$HOME)\b/i, reason: 'refused: recursive delete of a system/home path' },
  { re: /\b(shutdown|Stop-Computer|Restart-Computer)\b/i, reason: 'refused: power state change (shutdown/restart)' },
]

export function checkDangerousCommand(command: string): { blocked: boolean; reason?: string } {
  for (const { re, reason } of DANGEROUS_PATTERNS) {
    if (re.test(command)) return { blocked: true, reason }
  }
  return { blocked: false }
}

// ─── Env sanitisation for spawned shells ───────────────────────────────────

/** Env var names (case-insensitive substrings) stripped before spawning a shell. */
const SECRET_ENV_SUBSTRINGS = [
  'TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'API_KEY', 'APIKEY',
  'PRIVATE_KEY', 'ACCESS_KEY', 'SUPABASE', 'STRIPE', 'AWS_', 'OPENAI', 'ANTHROPIC',
  'REMOTE_WIN_TOKEN',
]

export function sanitizeChildEnv(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    const upper = k.toUpperCase()
    if (SECRET_ENV_SUBSTRINGS.some((s) => upper.includes(s))) continue
    clean[k] = v
  }
  return clean
}

// ─── File path allow/deny ──────────────────────────────────────────────────

const HOME = os.homedir()
const CREDENTIAL_PATHS = [
  path.join(HOME, '.ssh'),
  path.join(HOME, '.aws', 'credentials'),
  path.join(HOME, '.config', 'gcloud'),
  path.join(HOME, '.kube', 'config'),
  path.join(HOME, '.netrc'),
  path.join(HOME, 'AppData', 'Local', 'Microsoft', 'Credentials'),
  path.join(HOME, 'AppData', 'Roaming', 'Microsoft', 'Credentials'),
]

export function validateFilePath(
  target: string,
  _op: 'read' | 'write' | 'delete',
): { allowed: boolean; reason?: string } {
  if (typeof target !== 'string' || target.length === 0) {
    return { allowed: false, reason: 'invalid path' }
  }
  const resolved = path.resolve(target)
  for (const cred of CREDENTIAL_PATHS) {
    if (resolved === cred || resolved.startsWith(cred + path.sep)) {
      return { allowed: false, reason: `refused: ${target} is inside a protected credential location` }
    }
  }
  return { allowed: true }
}
