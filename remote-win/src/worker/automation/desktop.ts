/**
 * Headless desktop automation (mouse / keyboard / scroll / drag).
 *
 * Adapted from the OSS electron/src/main/desktop-automation.ts: same signed
 * libnut backend, same key-vocabulary translation, same multi-monitor + DPI
 * handling, same per-notch scroll semantics. The Electron-specific bits are
 * removed because the worker has no overlay window:
 *   - no `withOverlayHidden` / `blurOverlayForScroll` (nothing to hide)
 *   - no macOS Accessibility prompt UI (we just report the OS error)
 *   - display info comes from the headless display.ts shim, not Electron screen
 *
 * Every exported function keeps the OSS signature and `{ success, ... }` shape
 * so the executor can dispatch the OSS command vocabulary unchanged.
 */
import { execFile } from 'child_process'
import { loadLibnut, type LibnutAPI } from './libnut-loader.js'
import { getActiveDisplay } from './display.js'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function validateInt(v: unknown, name: string): number {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`Invalid ${name}: expected a number`)
  return Math.round(n)
}

let _libnut: LibnutAPI | null = null
function lib(): LibnutAPI {
  if (_libnut) return _libnut
  _libnut = loadLibnut()
  return _libnut
}

// ─── Multi-monitor + DPI-aware cursor positioning (from OSS) ───────────────

async function moveMouseAbsolute(x: number, y: number): Promise<void> {
  if (process.platform === 'win32') {
    const display = getActiveDisplay()
    const isPrimary = display.bounds.x === 0 && display.bounds.y === 0
    if (!isPrimary) {
      await runPowershellCursor(x, y)
      return
    }
    const scale = display.scaleFactor || 1
    lib().moveMouse(Math.round(x * scale), Math.round(y * scale))
    return
  }
  lib().moveMouse(x, y)
}

/** Signed-assembly PowerShell cursor move (no inline C# — AMSI-friendly). */
function runPowershellCursor(x: number, y: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const script =
      `Add-Type -AssemblyName System.Windows.Forms; ` +
      `[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x}, ${y})`
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 5000 }, (err) =>
      err ? reject(err) : resolve(),
    )
  })
}

// ─── Key vocabulary (verbatim from OSS desktop-automation.ts) ──────────────

const KEY_TO_LIBNUT: Record<string, string> = {
  enter: 'enter', return: 'enter', kp_enter: 'enter',
  tab: 'tab',
  escape: 'escape', esc: 'escape',
  backspace: 'backspace', back_space: 'backspace',
  delete: 'delete', del: 'delete', forwarddelete: 'delete', kp_delete: 'delete',
  space: 'space', insert: 'insert',
  up: 'up', down: 'down', left: 'left', right: 'right',
  home: 'home', end: 'end',
  pageup: 'pageup', page_up: 'pageup', pagedown: 'pagedown', page_down: 'pagedown',
  capslock: 'caps_lock', caps_lock: 'caps_lock',
  numlock: 'num_lock', num_lock: 'num_lock',
  scrolllock: 'scroll_lock', scroll_lock: 'scroll_lock',
  printscreen: 'printscreen', print: 'printscreen', sys_req: 'printscreen',
  pause: 'pause', break: 'pause', menu: 'menu',
  ctrl: 'control', control: 'control',
  alt: 'alt', option: 'alt', shift: 'shift',
  cmd: 'cmd', command: 'cmd',
  win: 'win', super: 'win', meta: 'win', fn: 'fn', function: 'fn',
}
for (let i = 1; i <= 24; i++) KEY_TO_LIBNUT[`f${i}`] = `f${i}`
KEY_TO_LIBNUT.spacebar = 'space'
KEY_TO_LIBNUT.space_bar = 'space'
KEY_TO_LIBNUT.return_key = 'enter'
KEY_TO_LIBNUT.arrowup = 'up'; KEY_TO_LIBNUT.arrow_up = 'up'
KEY_TO_LIBNUT.arrowdown = 'down'; KEY_TO_LIBNUT.arrow_down = 'down'
KEY_TO_LIBNUT.arrowleft = 'left'; KEY_TO_LIBNUT.arrow_left = 'left'
KEY_TO_LIBNUT.arrowright = 'right'; KEY_TO_LIBNUT.arrow_right = 'right'

function toLibnutKey(key: string): string {
  if (!key) throw new Error('Empty key name')
  const lower = key.toLowerCase()
  const mapped = KEY_TO_LIBNUT[lower]
  if (mapped) return mapped
  if (/^[a-z0-9]$/.test(lower)) return lower
  if (/^[,./;'\[\]\\\-=`]$/.test(lower)) return lower
  throw new Error(`Unsupported key for automation: "${key}"`)
}

/** Flatten chord inputs (['ctrl','c'] | 'ctrl+c' | ['ctrl+c']) → token list.
 *  Verbatim semantics from OSS expandChordKeys(). */
export function expandChordKeys(input: unknown): string[] {
  const out: string[] = []
  const visit = (val: unknown): void => {
    if (val == null) return
    if (Array.isArray(val)) { for (const v of val) visit(v); return }
    if (typeof val !== 'string') return
    if (val.length === 0) return
    if (val.length === 1) { out.push(val); return }
    const parts = val.split(/\s*\+\s*/).map((s) => s.trim()).filter((s) => s.length > 0)
    if (parts.length === 0) { out.push(val); return }
    for (const p of parts) out.push(p)
  }
  visit(input)
  return out
}

function toLibnutModifier(key: string): string {
  const lower = key.toLowerCase()
  if (process.platform === 'darwin') {
    switch (lower) {
      case 'ctrl': case 'control': case 'cmd': case 'command':
      case 'meta': case 'win': case 'super': return 'cmd'
      case 'alt': case 'option': return 'alt'
      case 'shift': return 'shift'
      case 'fn': return 'fn'
    }
  }
  switch (lower) {
    case 'ctrl': case 'control': return 'control'
    case 'alt': case 'option': return 'alt'
    case 'shift': return 'shift'
    case 'cmd': case 'command': case 'meta': case 'win': case 'super': return 'win'
    case 'fn': return 'fn'
  }
  return lower
}

function toLibnutButton(button?: string): 'left' | 'right' | 'middle' {
  switch ((button || '').toLowerCase()) {
    case 'right': return 'right'
    case 'middle': case 'center': return 'middle'
    default: return 'left'
  }
}

// ─── Public API (OSS-compatible) ───────────────────────────────────────────

export async function desktopClick(params: { x: number; y: number; button?: string }): Promise<any> {
  try {
    const x = validateInt(params.x, 'x')
    const y = validateInt(params.y, 'y')
    await moveMouseAbsolute(x, y)
    // Settle before the click, same as clickWithModifiers/drag already do below.
    // Without this, some Windows hit-testing (observed: Explorer ListView
    // selection) sees the synthesized move+click as simultaneous and never
    // registers a selection, even though the click itself lands correctly.
    await sleep(30)
    lib().mouseClick(toLibnutButton(params.button))
    return { success: true, message: `Clicked at (${x}, ${y})` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopDoubleClick(params: { x: number; y: number }): Promise<any> {
  try {
    const x = validateInt(params.x, 'x')
    const y = validateInt(params.y, 'y')
    await moveMouseAbsolute(x, y)
    await sleep(30)
    lib().mouseClick('left', true)
    return { success: true, message: `Double-clicked at (${x}, ${y})` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopClickWithModifiers(params: {
  x: number; y: number; button?: string; hold_keys?: string[]; clicks?: number
}): Promise<any> {
  try {
    const x = validateInt(params.x, 'x')
    const y = validateInt(params.y, 'y')
    const button = toLibnutButton(params.button)
    const clicks = params.clicks !== undefined ? validateInt(params.clicks, 'clicks') : 1
    const holdKeys = (params.hold_keys ?? []).map(toLibnutModifier)
    const libnut = lib()
    for (const mod of holdKeys) libnut.keyToggle(mod, 'down')
    if (holdKeys.length) await sleep(50)
    await moveMouseAbsolute(x, y)
    await sleep(30)
    if (clicks >= 2) {
      libnut.mouseClick(button, true)
      for (let i = 2; i < clicks; i++) { await sleep(50); libnut.mouseClick(button) }
    } else {
      libnut.mouseClick(button)
    }
    if (holdKeys.length) await sleep(30)
    for (const mod of [...holdKeys].reverse()) libnut.keyToggle(mod, 'up')
    return { success: true, message: `Clicked at (${x}, ${y}) with [${holdKeys.join(', ')}]` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopType(params: { text: string }): Promise<any> {
  try {
    const text = String(params.text ?? '')
    lib().typeString(text)
    const t = text.length > 50 ? `${text.slice(0, 50)}...` : text
    return { success: true, message: `Typed "${t}"` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopKeyPress(params: { keys: string[] | string }): Promise<any> {
  try {
    const keys = expandChordKeys(params?.keys)
    if (keys.length === 0) return { success: false, error: 'No keys specified' }
    const looksLikeChord =
      (typeof params?.keys === 'string' && /\+/.test(params.keys)) ||
      (Array.isArray(params?.keys) && params.keys.some((k) => typeof k === 'string' && /\+/.test(k)))
    if (looksLikeChord && keys.length >= 2) return desktopKeyCombo({ keys })
    const libnut = lib()
    for (const k of keys) libnut.keyTap(toLibnutKey(k))
    return { success: true, message: `Pressed keys: ${keys.join(', ')}` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopKeyCombo(params: { keys: string[] | string }): Promise<any> {
  try {
    const keys = expandChordKeys(params?.keys)
    if (keys.length === 0) return { success: false, error: 'No keys specified' }
    if (keys.length === 1) return desktopKeyPress({ keys })
    const finalKey = keys[keys.length - 1]
    const modifiers = keys.slice(0, -1).map(toLibnutModifier)
    lib().keyTap(toLibnutKey(finalKey), modifiers.length === 1 ? modifiers[0] : modifiers)
    return { success: true, message: `Key combo: ${keys.join('+')}` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

const MAX_SCROLL_CLICKS = 100

export async function desktopScroll(params: {
  clicks: number; direction?: 'vertical' | 'horizontal'; x?: number; y?: number
}): Promise<any> {
  try {
    const rawClicks = validateInt(params.clicks, 'clicks')
    const amount = Math.min(Math.abs(rawClicks), MAX_SCROLL_CLICKS)
    const direction = params.direction || 'vertical'
    const sign = rawClicks > 0 ? 1 : -1
    if (params.x !== undefined && params.y !== undefined) {
      await moveMouseAbsolute(validateInt(params.x, 'x'), validateInt(params.y, 'y'))
      await sleep(100)
    }
    // Per-platform wheel unit (OSS values): Win 120, mac 100px, Linux 1 notch.
    const perClick = process.platform === 'win32' ? 120 : process.platform === 'darwin' ? 100 : 1
    const perNotchDelta = sign * perClick
    const horizSignFlip = process.platform === 'darwin' ? 1 : -1
    const interNotchMs = process.platform === 'win32' ? 50 : 16
    const libnut = lib()
    for (let i = 0; i < amount; i++) {
      if (direction === 'vertical') libnut.scrollMouse(0, perNotchDelta)
      else libnut.scrollMouse(horizSignFlip * perNotchDelta, 0)
      if (i + 1 < amount) await sleep(interNotchMs)
    }
    return { success: true, message: `Scrolled ${sign > 0 ? 'up' : 'down'} ${amount} clicks` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function desktopDrag(params: {
  x1: number; y1: number; x2: number; y2: number; hold_keys?: string[]
}): Promise<any> {
  try {
    const x1 = validateInt(params.x1, 'x1')
    const y1 = validateInt(params.y1, 'y1')
    const x2 = validateInt(params.x2, 'x2')
    const y2 = validateInt(params.y2, 'y2')
    const holdKeys = (params.hold_keys ?? []).map(toLibnutModifier)
    const libnut = lib()
    for (const mod of holdKeys) libnut.keyToggle(mod, 'down')
    if (holdKeys.length) await sleep(50)
    // OSS composes down→move→up by hand (libnut.dragMouse is broken on Windows).
    await moveMouseAbsolute(x1, y1)
    await sleep(100)
    libnut.mouseToggle('down', 'left')
    await sleep(50)
    await moveMouseAbsolute(Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2))
    await sleep(50)
    await moveMouseAbsolute(x2, y2)
    await sleep(100)
    libnut.mouseToggle('up', 'left')
    if (holdKeys.length) await sleep(30)
    for (const mod of [...holdKeys].reverse()) libnut.keyToggle(mod, 'up')
    return { success: true, message: `Dragged from (${x1}, ${y1}) to (${x2}, ${y2})` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}
