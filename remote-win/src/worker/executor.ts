/**
 * Headless command executor — the worker's analogue of the OSS
 * electron/src/main/local-executor.ts. Maps the shared action vocabulary to the
 * headless automation modules, applies the same parameter normalisation
 * (filepath→path, find→old_text, coordinate coercion to Number as injection
 * defence), and adds per-action retries with backoff.
 */
import {
  desktopClick, desktopDoubleClick, desktopClickWithModifiers, desktopType,
  desktopKeyPress, desktopKeyCombo, desktopScroll, desktopDrag,
} from './automation/desktop.js'
import { captureScreenshot } from './automation/screenshot.js'
import {
  readFile, writeFile, editFile, appendFile, deleteFile, fileExists, listDirectory, deleteDirectory,
} from './automation/files.js'
import { connectTerminal, executeTerminal, closeTerminal } from './automation/terminal.js'
import { launchApp, openPath, openUrl } from './automation/apps.js'
import { listWindows, switchToWindow, windowOp } from './automation/windows.js'
import {
  openBrowser, navigateBrowser, clickBrowser, typeBrowser, getBrowserState,
  screenshotBrowser, executeBrowser, closeBrowser,
} from './automation/browser.js'
import type { ActionResult } from '../protocol.js'

type Handler = (params: any) => Promise<any>

const COORD_COMMANDS = new Set(['click', 'click_with_modifiers', 'double_click', 'scroll', 'drag'])

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class Executor {
  private handlers: Map<string, Handler> = new Map()

  constructor() {
    this.register()
  }

  /** Normalise backend-style param names to handler names + coerce coords. */
  private normalize(command: string, params: any): any {
    const p = { ...(params || {}) }
    if (p.filepath !== undefined && p.path === undefined) p.path = p.filepath
    if (p.dirpath !== undefined && p.path === undefined) p.path = p.dirpath
    if (p.find !== undefined && p.old_text === undefined) p.old_text = p.find
    if (p.replace !== undefined && p.new_text === undefined) p.new_text = p.replace
    if (COORD_COMMANDS.has(command)) {
      for (const f of ['x', 'y', 'x1', 'y1', 'x2', 'y2'] as const) if (p[f] !== undefined) p[f] = Number(p[f])
      if (p.clicks !== undefined) p.clicks = Number(p.clicks)
    }
    return p
  }

  async execute(command: string, parameters: any = {}, retries = 0): Promise<ActionResult> {
    const handler = this.handlers.get(command)
    if (!handler) return { success: false, error: `Unknown command: ${command}` }
    const attempts = Math.max(0, Number(retries) || 0) + 1
    let last: ActionResult = { success: false, error: 'no attempt made' }
    for (let i = 0; i < attempts; i++) {
      try {
        const normalized = this.normalize(command, parameters)
        const res = await handler(normalized)
        last = res && typeof res === 'object' ? res : { success: true, result: res }
        if (last.success !== false) return last
      } catch (e: any) {
        last = { success: false, error: e?.message || String(e) }
      }
      if (i + 1 < attempts) await sleep(250 * (i + 1)) // linear backoff
    }
    return last
  }

  /** Names of every command this worker can dispatch. */
  commands(): string[] {
    return [...this.handlers.keys()].sort()
  }

  private register(): void {
    // desktop / screenshot
    this.handlers.set('screenshot', () => captureScreenshot())
    this.handlers.set('click', (p) => desktopClick(p))
    this.handlers.set('double_click', (p) => desktopDoubleClick(p))
    this.handlers.set('click_with_modifiers', (p) => desktopClickWithModifiers(p))
    this.handlers.set('type', (p) => desktopType(p))
    this.handlers.set('key_press', (p) => desktopKeyPress(p))
    this.handlers.set('key_combo', (p) => desktopKeyCombo(p))
    this.handlers.set('scroll', (p) => desktopScroll(p))
    this.handlers.set('drag', (p) => desktopDrag(p))

    // window management
    this.handlers.set('list_windows', () => listWindows())
    this.handlers.set('switch_to_window', (p) => switchToWindow(p))
    this.handlers.set('minimize_window', (p) => windowOp('minimize', p?.window || p?.title))
    this.handlers.set('maximize_window', (p) => windowOp('maximize', p?.window || p?.title))
    this.handlers.set('restore_window', (p) => windowOp('restore', p?.window || p?.title))
    this.handlers.set('close_window', (p) => windowOp('close', p?.window || p?.title))

    // app launch
    this.handlers.set('launch_app', (p) => launchApp(p))
    this.handlers.set('open_path', (p) => openPath(p))
    this.handlers.set('open_url', (p) => openUrl(p))

    // terminal
    this.handlers.set('terminal_connect', (p) => connectTerminal(p))
    this.handlers.set('terminal_execute', (p) => executeTerminal(p))
    this.handlers.set('execute_command', (p) => executeTerminal(p)) // OSS alias
    this.handlers.set('terminal_close', (p) => closeTerminal(p))

    // files
    this.handlers.set('file_read', (p) => readFile(p))
    this.handlers.set('file_write', (p) => writeFile(p))
    this.handlers.set('file_edit', (p) => editFile(p))
    this.handlers.set('file_append', (p) => appendFile(p))
    this.handlers.set('file_delete', (p) => deleteFile(p))
    this.handlers.set('file_exists', (p) => fileExists(p))
    this.handlers.set('directory_list', (p) => listDirectory(p))
    this.handlers.set('directory_delete', (p) => deleteDirectory(p))

    // browser (optional capability)
    this.handlers.set('browser_open', (p) => openBrowser(p))
    this.handlers.set('browser_navigate', (p) => navigateBrowser(p))
    this.handlers.set('browser_click', (p) => clickBrowser(p))
    this.handlers.set('browser_type', (p) => typeBrowser(p))
    this.handlers.set('browser_state', () => getBrowserState())
    this.handlers.set('browser_screenshot', async () => {
      const r = await screenshotBrowser()
      return r.success ? r : captureScreenshot()
    })
    this.handlers.set('browser_execute', (p) => executeBrowser(p))
    this.handlers.set('browser_close', () => closeBrowser())
  }
}
