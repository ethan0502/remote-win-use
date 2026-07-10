/**
 * Browser automation — a compact, lazily-loaded wrapper around puppeteer-core,
 * mirroring the OSS electron/src/main/browser-automation.ts command surface
 * (open/navigate/click/type/state/screenshot/execute/close). puppeteer-core is
 * an OPTIONAL worker capability: if it (or a Chromium-family browser) is not
 * installed, every browser_* action returns a clean { success:false } instead
 * of crashing the worker. Uses an isolated temp user-data-dir to avoid locking
 * the user's real Chrome profile (same approach as the OSS module).
 */
import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

let puppeteer: any = null
let browser: any = null
let page: any = null

function loadPuppeteer(): any {
  if (puppeteer) return puppeteer
  puppeteer = require('puppeteer-core')
  return puppeteer
}

/** Discover an installed Chrome/Edge/Brave executable across platforms. */
export function findBrowserExecutable(): string | null {
  const plat = process.platform
  const candidates: string[] = []
  if (plat === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files'
    const pfx86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const local = process.env['LOCALAPPDATA'] || ''
    candidates.push(
      path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(pfx86, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(pfx86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
    )
  } else if (plat === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium-browser', '/usr/bin/chromium',
      '/usr/bin/microsoft-edge', '/usr/bin/brave-browser',
    )
  }
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c } catch { /* ignore */ }
  }
  // Last resort on Unix: `which`
  if (plat !== 'win32') {
    for (const name of ['google-chrome', 'chromium', 'microsoft-edge', 'brave-browser']) {
      try { return execFileSync('which', [name], { encoding: 'utf-8' }).trim() } catch { /* next */ }
    }
  }
  return null
}

/** True if the worker can drive a browser (puppeteer-core + an executable). */
export function browserAvailable(): boolean {
  try { loadPuppeteer() } catch { return false }
  return !!findBrowserExecutable()
}

async function ensurePage(): Promise<any> {
  if (page && !page.isClosed?.()) return page
  const pp = loadPuppeteer()
  const exe = findBrowserExecutable()
  if (!exe) throw new Error('No Chrome/Edge/Brave executable found on this host')
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-win-chrome-'))
  browser = await pp.launch({
    executablePath: exe,
    headless: false,
    userDataDir,
    defaultViewport: null,
    args: ['--no-first-run', '--no-default-browser-check'],
  })
  page = await browser.newPage()
  return page
}

export async function openBrowser(params: { url?: string } = {}): Promise<any> {
  try {
    const p = await ensurePage()
    if (params.url) await p.goto(params.url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    return { success: true, message: `Browser open${params.url ? ` at ${params.url}` : ''}` }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function navigateBrowser(params: { url: string }): Promise<any> {
  try {
    const p = await ensurePage()
    await p.goto(params.url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    return { success: true, url: p.url(), message: `Navigated to ${params.url}` }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function clickBrowser(params: { selector: string }): Promise<any> {
  try {
    const p = await ensurePage()
    await p.click(params.selector)
    return { success: true, message: `Clicked ${params.selector}` }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function typeBrowser(params: { selector: string; text: string }): Promise<any> {
  try {
    const p = await ensurePage()
    await p.type(params.selector, String(params.text ?? ''))
    return { success: true, message: `Typed into ${params.selector}` }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function getBrowserState(): Promise<any> {
  try {
    const p = await ensurePage()
    return { success: true, url: p.url(), title: await p.title() }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function screenshotBrowser(): Promise<any> {
  try {
    const p = await ensurePage()
    const buf = await p.screenshot({ type: 'jpeg', quality: 70, encoding: 'base64' })
    return { success: true, screenshot: `data:image/jpeg;base64,${buf}`, frontendScreenshot: `data:image/jpeg;base64,${buf}` }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function executeBrowser(params: { script: string }): Promise<any> {
  try {
    const p = await ensurePage()
    // eslint-disable-next-line no-new-func
    const result = await p.evaluate((s: string) => eval(s), String(params.script ?? ''))
    return { success: true, result }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}

export async function closeBrowser(): Promise<any> {
  try {
    if (browser) await browser.close()
    browser = null; page = null
    return { success: true, message: 'Browser closed' }
  } catch (e: any) { return { success: false, error: e?.message || String(e) } }
}
