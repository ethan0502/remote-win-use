/**
 * Headless display info — the worker's replacement for the OSS
 * electron/src/main/display-manager.ts, which depends on Electron's `screen`
 * API. The worker has no Electron runtime, so we resolve the primary display's
 * logical size from libnut (getScreenSize) and read the DPI scale factor from
 * the OS when possible.
 *
 * The agent reasons in LOGICAL pixels (the resolution the screenshot is
 * captured at) and emits clicks in that same space, exactly like the OSS
 * pipeline. desktop.ts multiplies by `scaleFactor` on Windows to bridge
 * logical -> physical for libnut, preserving OSS high-DPI behaviour.
 */
import { execFileSync } from 'child_process'
import { loadLibnut } from './libnut-loader.js'

export interface ActiveDisplay {
  id: number
  size: { width: number; height: number }
  bounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
}

let cachedScale: number | null = null

/** Read the primary-monitor DPI scale factor (1.0, 1.25, 1.5, 2.0, …). */
function detectScaleFactor(): number {
  if (cachedScale !== null) return cachedScale
  let scale = 1
  try {
    if (process.platform === 'win32') {
      // LogPixels / 96 = scale factor. Read without inline C# (AMSI-friendly).
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "(Get-ItemProperty 'HKCU:\\Control Panel\\Desktop\\WindowMetrics' -Name AppliedDPI -ErrorAction SilentlyContinue).AppliedDPI",
        ],
        { timeout: 4000, encoding: 'utf-8' },
      ).trim()
      const dpi = Number(out)
      if (Number.isFinite(dpi) && dpi > 0) scale = dpi / 96
    }
    // macOS/Linux: libnut already operates in logical coords; scale stays 1.
  } catch {
    /* best-effort; default 1 */
  }
  cachedScale = scale
  return scale
}

/** Resolve the active (primary) display. Single-monitor model — multi-monitor
 *  selection can be added later, mirroring display-manager's setActiveDisplayId. */
export function getActiveDisplay(): ActiveDisplay {
  let width = 1920
  let height = 1080
  try {
    const size = loadLibnut().getScreenSize()
    if (size?.width && size?.height) {
      width = size.width
      height = size.height
    }
  } catch {
    /* libnut unavailable — fall back to a sane default so screenshot math works */
  }
  const scaleFactor = detectScaleFactor()
  return {
    id: 0,
    size: { width, height },
    bounds: { x: 0, y: 0, width, height },
    scaleFactor,
  }
}
