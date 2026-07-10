#!/usr/bin/env node
/**
 * remote-win — Mac controller CLI.
 *
 * Connection is configured via env (REMOTE_WIN_URL, REMOTE_WIN_TOKEN) or flags
 * (--url, --token). Examples:
 *
 *   remote-win health
 *   remote-win screenshot -o shot.jpg
 *   remote-win click 640 480
 *   remote-win type "hello world"
 *   remote-win key ctrl+a
 *   remote-win run "Get-Process | Select-Object -First 5"
 *   remote-win launch notepad
 *   remote-win open-url https://example.com
 *   remote-win action click '{"x":100,"y":200}'
 *   remote-win watch --screen --interval 1000
 */
import { writeFileSync } from 'fs'
import { RemoteWinClient } from './client.js'
import type { ActionResult } from '../protocol.js'

interface Parsed {
  cmd: string
  positional: string[]
  flags: Record<string, string | boolean>
}

// Flags that never take a value (presence = true).
const BOOLEAN_FLAGS = new Set(['screen', 'logs', 'insecure', 'help'])

function parseArgs(argv: string[]): Parsed {
  const flags: Record<string, string | boolean> = {}
  const positional: string[] = []
  let cmd = ''
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const isLong = a.startsWith('--')
    const isShort = a.startsWith('-') && !isLong && a.length === 2
    if (isLong || isShort) {
      const key = isLong ? a.slice(2) : a.slice(1)
      const next = argv[i + 1]
      const takesValue = !BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('-')
      if (takesValue) { flags[key] = next; i++ } else { flags[key] = true }
    } else if (!cmd) {
      cmd = a
    } else {
      positional.push(a)
    }
  }
  return { cmd, positional, flags }
}

function makeClient(flags: Record<string, string | boolean>): RemoteWinClient {
  const baseUrl = String(flags.url || process.env.REMOTE_WIN_URL || '')
  const token = String(flags.token || process.env.REMOTE_WIN_TOKEN || '')
  if (!baseUrl) fail('No worker URL. Set REMOTE_WIN_URL or pass --url http://10.0.0.2:8765')
  if (!token) fail('No token. Set REMOTE_WIN_TOKEN or pass --token <token>')
  return new RemoteWinClient({
    baseUrl,
    token,
    insecureTls: !!flags.insecure || process.env.REMOTE_WIN_INSECURE_TLS === '1',
    timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
  })
}

function fail(msg: string): never {
  console.error(`error: ${msg}`)
  process.exit(1)
}

function printResult(r: ActionResult) {
  // Don't dump giant base64 screenshots to the terminal.
  const clone: any = { ...r }
  if (typeof clone.screenshot === 'string') clone.screenshot = `<${clone.screenshot.length} bytes data-url>`
  if (typeof clone.frontendScreenshot === 'string') clone.frontendScreenshot = '<omitted>'
  console.log(JSON.stringify(clone, null, 2))
  if (r.success === false) process.exitCode = 2
}

function saveScreenshot(r: ActionResult, outPath: string) {
  if (!r.success || typeof r.screenshot !== 'string') fail(`screenshot failed: ${r.error || 'no image'}`)
  const m = /^data:image\/\w+;base64,(.+)$/.exec(r.screenshot as string)
  if (!m) fail('unexpected screenshot payload')
  writeFileSync(outPath, Buffer.from(m[1], 'base64'))
  console.error(`saved ${outPath} (${r.resolution || '?'})`)
}

const HELP = `remote-win — control a remote worker desktop

USAGE
  remote-win <command> [args] [--url URL] [--token TOKEN] [--insecure]

CONNECTION
  --url URL         worker base url (or REMOTE_WIN_URL)
  --token TOKEN     shared token   (or REMOTE_WIN_TOKEN)
  --insecure        accept self-signed TLS

COMMANDS
  ping                          unauth liveness check
  health                        worker info + capabilities
  sessions                      list active sessions
  screenshot [-o file.jpg]      capture screen (prints json, or saves with -o)
  click X Y [--button right]    mouse click at logical coords
  double-click X Y
  move-click X Y                alias of click
  type "TEXT"                   type a string
  key CHORD                     key combo, e.g. ctrl+a, cmd+space, enter
  scroll N [--dir vertical|horizontal] [--x X --y Y]
  drag X1 Y1 X2 Y2
  launch APP [--args '["a","b"]']
  open-url URL
  open-path PATH
  run "COMMAND" [--shell powershell|cmd|bash]   terminal execution
  window list|switch|min|max|restore|close [TITLE]
  action COMMAND '<json params>'    raw action (any protocol command)
  watch [--screen] [--logs] [--interval MS] [-o dir]   live stream
  cancel TASKID
`

async function main() {
  const { cmd, positional, flags } = parseArgs(process.argv.slice(2))
  if (!cmd || cmd === 'help' || flags.help) { console.log(HELP); return }

  const c = makeClient(flags)

  switch (cmd) {
    case 'ping': console.log(JSON.stringify(await c.ping())); break
    case 'health': console.log(JSON.stringify(await c.health(), null, 2)); break
    case 'sessions': console.log(JSON.stringify((await c.listSessions()).sessions, null, 2)); break

    case 'screenshot': {
      const r = await c.screenshot()
      const out = flags.o || flags.out
      if (out) saveScreenshot(r, String(out))
      else printResult(r)
      break
    }

    case 'click': case 'move-click':
      printResult(await c.action({ command: 'click', parameters: { x: num(positional[0], 'X'), y: num(positional[1], 'Y'), button: flags.button } }))
      break
    case 'double-click':
      printResult(await c.action({ command: 'double_click', parameters: { x: num(positional[0], 'X'), y: num(positional[1], 'Y') } }))
      break
    case 'type':
      printResult(await c.action({ command: 'type', parameters: { text: positional[0] ?? '' } }))
      break
    case 'key':
      printResult(await c.action({ command: 'key_combo', parameters: { keys: positional[0] ?? '' } }))
      break
    case 'scroll':
      printResult(await c.action({ command: 'scroll', parameters: { clicks: num(positional[0], 'N'), direction: flags.dir, x: flags.x ? Number(flags.x) : undefined, y: flags.y ? Number(flags.y) : undefined } }))
      break
    case 'drag':
      printResult(await c.action({ command: 'drag', parameters: { x1: num(positional[0], 'X1'), y1: num(positional[1], 'Y1'), x2: num(positional[2], 'X2'), y2: num(positional[3], 'Y2') } }))
      break

    case 'launch':
      printResult(await c.action({ command: 'launch_app', parameters: { app: positional[0], args: flags.args ? JSON.parse(String(flags.args)) : undefined } }))
      break
    case 'open-url':
      printResult(await c.action({ command: 'open_url', parameters: { url: positional[0] } }))
      break
    case 'open-path':
      printResult(await c.action({ command: 'open_path', parameters: { path: positional[0] } }))
      break

    case 'run':
      printResult(await c.action({ command: 'terminal_execute', parameters: { command: positional[0], shell: flags.shell }, retries: flags.retries ? Number(flags.retries) : 0 }))
      break

    case 'window': {
      const sub = positional[0]
      const title = positional[1]
      const map: Record<string, string> = { list: 'list_windows', switch: 'switch_to_window', min: 'minimize_window', max: 'maximize_window', restore: 'restore_window', close: 'close_window' }
      const command = map[sub]
      if (!command) fail(`unknown window subcommand: ${sub}`)
      printResult(await c.action({ command, parameters: title ? { window: title } : {} }))
      break
    }

    case 'action': {
      const command = positional[0]
      if (!command) fail('action requires a command name')
      let parameters: Record<string, unknown> = {}
      if (positional[1]) { try { parameters = JSON.parse(positional[1]) } catch { fail('params must be valid JSON') } }
      printResult(await c.action({ command, parameters, retries: flags.retries ? Number(flags.retries) : 0 }))
      break
    }

    case 'cancel':
      console.log(JSON.stringify(await c.cancel(positional[0])))
      break

    case 'watch': {
      const stream = await c.connectStream()
      console.error(`connected to ${stream.info.hostname} (${stream.info.platform}) ${stream.info.screen.width}x${stream.info.screen.height}`)
      const topics: any[] = []
      if (flags.logs) topics.push('logs')
      if (flags.screen) topics.push('screen')
      if (topics.length === 0) topics.push('logs')
      stream.subscribe(topics, flags.interval ? Number(flags.interval) : undefined)
      stream.onLog((level, message, ts) => console.log(`[${new Date(ts).toISOString()}] ${level} ${message}`))
      let n = 0
      const dir = flags.o || flags.out
      stream.onFrame((shot, res, ts) => {
        if (dir) {
          const m = /^data:image\/\w+;base64,(.+)$/.exec(shot)
          if (m) { const f = `${dir}/frame-${String(++n).padStart(5, '0')}.jpg`; writeFileSync(f, Buffer.from(m[1], 'base64')); console.error(`frame ${f} ${res}`) }
        } else {
          console.error(`frame @ ${new Date(ts).toISOString()} ${res} (${shot.length} bytes) — pass -o <dir> to save`)
        }
      })
      process.on('SIGINT', () => { stream.close(); process.exit(0) })
      // keep alive
      await new Promise(() => {})
      break
    }

    default:
      fail(`unknown command: ${cmd}\n\n${HELP}`)
  }
}

function num(v: string | undefined, name: string): number {
  const n = Number(v)
  if (!Number.isFinite(n)) fail(`${name} must be a number`)
  return n
}

main().catch((e) => fail(e?.message || String(e)))
