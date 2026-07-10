/**
 * Native, Electron-free screenshot capture — the worker's replacement for the
 * OSS electron/src/main/screenshot.ts, which relies on Electron's
 * `desktopCapturer`. The worker is headless, so we shell out to each OS's
 * built-in capture tool and return the SAME contract the OSS code returns:
 *
 *   { success, screenshot: 'data:image/jpeg;base64,...', resolution, capturePath }
 *
 * Capture path per platform:
 *   - Windows: PowerShell + System.Drawing.Bitmap.CopyFromScreen (no extra
 *     install; uses Microsoft-signed assemblies, no inline C# → AMSI-friendly).
 *   - macOS:   /usr/sbin/screencapture -x -t jpg (built in).
 *   - Linux:   gnome-screenshot / scrot / ImageMagick `import` (first found).
 *
 * The agent reasons at the captured (logical) resolution and emits clicks in
 * that space, identical to the OSS pipeline.
 */
import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getActiveDisplay } from './display.js'

const JPEG_QUALITY = 70

export interface CaptureResult {
  success: boolean
  screenshot?: string
  frontendScreenshot?: string
  resolution?: string
  capturePath?: string
  error?: string
  code?: string
}

function run(cmd: string, args: string[], opts: { timeout?: number } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeout ?? 15000, maxBuffer: 64 * 1024 * 1024 }, (err) =>
      err ? reject(err) : resolve(),
    )
  })
}

async function tmpFile(ext: string): Promise<string> {
  return path.join(os.tmpdir(), `remote-win-shot-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`)
}

async function fileToDataUrl(file: string): Promise<{ dataUrl: string; bytes: number }> {
  const buf = await fs.readFile(file)
  if (!buf || buf.length === 0) throw new Error('capture produced an empty file')
  return { dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`, bytes: buf.length }
}

// ─── Windows ───────────────────────────────────────────────────────────────

const WIN_PS_CAPTURE = (outPath: string, quality: number) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]${quality})
$bmp.Save('${outPath.replace(/\\/g, '\\\\')}', $codec, $ep)
$g.Dispose(); $bmp.Dispose()
Write-Output ("" + $b.Width + "x" + $b.Height)
`

async function captureWindows(): Promise<CaptureResult> {
  const out = await tmpFile('jpg')
  try {
    let resolution = ''
    await new Promise<void>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN_PS_CAPTURE(out, JPEG_QUALITY)],
        { timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return reject(err)
          resolution = (stdout || '').trim()
          resolve()
        },
      )
    })
    const { dataUrl } = await fileToDataUrl(out)
    if (!resolution) {
      const d = getActiveDisplay()
      resolution = `${d.size.width}x${d.size.height}`
    }
    return { success: true, screenshot: dataUrl, frontendScreenshot: dataUrl, resolution, capturePath: 'powershell-gdi' }
  } catch (e: any) {
    return { success: false, error: `Screenshot failed: ${e?.message || e}`, code: 'native_helper_failed' }
  } finally {
    fs.unlink(out).catch(() => {})
  }
}

// ─── macOS ───────────────────────────────────────────────────────────────

async function captureMac(): Promise<CaptureResult> {
  const out = await tmpFile('jpg')
  try {
    await run('/usr/sbin/screencapture', ['-x', '-t', 'jpg', out], { timeout: 15000 })
    const { dataUrl } = await fileToDataUrl(out)
    const d = getActiveDisplay()
    return {
      success: true,
      screenshot: dataUrl,
      frontendScreenshot: dataUrl,
      resolution: `${d.size.width}x${d.size.height}`,
      capturePath: 'screencapture',
    }
  } catch (e: any) {
    const msg = String(e?.message || e)
    const denied = /not authorized|permission|screen recording/i.test(msg)
    return {
      success: false,
      error: `Screenshot failed: ${msg}`,
      code: denied ? 'permission_denied' : 'native_helper_failed',
    }
  } finally {
    fs.unlink(out).catch(() => {})
  }
}

// ─── Linux ───────────────────────────────────────────────────────────────

async function captureLinux(): Promise<CaptureResult> {
  const out = await tmpFile('jpg')
  const candidates: Array<{ cmd: string; args: string[] }> = [
    { cmd: 'gnome-screenshot', args: ['-f', out] },
    { cmd: 'scrot', args: ['-o', out] },
    { cmd: 'import', args: ['-window', 'root', out] }, // ImageMagick
  ]
  for (const c of candidates) {
    try {
      await run(c.cmd, c.args, { timeout: 15000 })
      const { dataUrl } = await fileToDataUrl(out)
      const d = getActiveDisplay()
      return {
        success: true,
        screenshot: dataUrl,
        frontendScreenshot: dataUrl,
        resolution: `${d.size.width}x${d.size.height}`,
        capturePath: c.cmd,
      }
    } catch {
      /* try next tool */
    } finally {
      fs.unlink(out).catch(() => {})
    }
  }
  return {
    success: false,
    error: 'Screenshot failed: no capture tool found (install gnome-screenshot, scrot, or ImageMagick)',
    code: 'native_helper_failed',
  }
}

export async function captureScreenshot(): Promise<CaptureResult> {
  switch (process.platform) {
    case 'win32': return captureWindows()
    case 'darwin': return captureMac()
    case 'linux': return captureLinux()
    default:
      return { success: false, error: `Screenshot unsupported on ${process.platform}`, code: 'native_helper_failed' }
  }
}

/** True if a capture backend appears usable (best-effort, no full capture). */
export async function screenshotAvailable(): Promise<boolean> {
  if (process.platform === 'win32' || process.platform === 'darwin') return true
  // Linux: check for any known tool on PATH.
  for (const tool of ['gnome-screenshot', 'scrot', 'import']) {
    try {
      await run('/bin/sh', ['-c', `command -v ${tool}`], { timeout: 3000 })
      return true
    } catch { /* keep checking */ }
  }
  return false
}
