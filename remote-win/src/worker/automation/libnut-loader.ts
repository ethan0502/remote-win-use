/**
 * Cross-platform libnut loader — vendored from the OSS
 * electron/src/main/libnut-loader.ts (unchanged logic), so the self-hosted
 * worker drives the exact same signed native input backend (@nut-tree-fork/libnut)
 * the rest of open-computer-use uses. No Electron dependency.
 *
 * libnut is loaded lazily at runtime: the platform-specific binding ships its
 * own prebuilt .node binary, and a static import would force one platform.
 */
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

export interface LibnutAPI {
  setKeyboardDelay(ms: number): void
  keyTap(key: string, modifier?: string | string[]): void
  keyToggle(key: string, down: 'down' | 'up', modifier?: string | string[]): void
  typeString(s: string): void
  typeStringDelayed(s: string, cpm: number): void
  setMouseDelay(delay: number): void
  moveMouse(x: number, y: number): void
  moveMouseSmooth(x: number, y: number): void
  mouseClick(button?: 'left' | 'right' | 'middle', double?: boolean): void
  mouseToggle(down?: 'down' | 'up', button?: 'left' | 'right' | 'middle'): void
  dragMouse(x: number, y: number): void
  scrollMouse(x: number, y: number): void
  getMousePos(): { x: number; y: number }
  getScreenSize(): { width: number; height: number }
}

let cached: LibnutAPI | null = null
let loadError: Error | null = null

function isWaylandSession(): boolean {
  if (process.platform !== 'linux') return false
  return (process.env.XDG_SESSION_TYPE ?? '').toLowerCase() === 'wayland'
}

/** True if libnut is available on this host without throwing. */
export function libnutAvailable(): boolean {
  try {
    loadLibnut()
    return true
  } catch {
    return false
  }
}

export function loadLibnut(): LibnutAPI {
  if (cached) return cached
  if (loadError) throw loadError

  if (isWaylandSession()) {
    loadError = new Error(
      'libnut requires X11; this session is Wayland (XDG_SESSION_TYPE=wayland). ' +
        'Switch to an X11/Xorg session, or run under XWayland with GDK_BACKEND=x11.',
    )
    throw loadError
  }

  const platform = process.platform
  let pkg: string
  if (platform === 'win32') pkg = '@nut-tree-fork/libnut-win32'
  else if (platform === 'linux') pkg = '@nut-tree-fork/libnut-linux'
  else if (platform === 'darwin') pkg = '@nut-tree-fork/libnut-darwin'
  else {
    loadError = new Error(`libnut: unsupported platform "${platform}"`)
    throw loadError
  }

  try {
    cached = require(pkg) as LibnutAPI
    return cached
  } catch (e: any) {
    loadError = new Error(
      `Failed to load ${pkg}: ${e?.message || e}. ` +
        `Install it on the worker host with "npm install" (it ships a prebuilt .node binary).`,
    )
    throw loadError
  }
}
