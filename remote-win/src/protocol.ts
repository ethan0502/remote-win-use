/**
 * remote-win wire protocol — the single source of truth shared by the Windows
 * worker and the Mac controller (CLI + MCP).
 *
 * Design goals:
 *   - Self-hostable: plain HTTP + WebSocket over a private network (VPN). No
 *     coasty.ai backend, no Supabase, no Stripe, no AWS.
 *   - Reuses the OSS "command + parameters" action vocabulary from
 *     electron/src/main/local-executor.ts so the worker speaks the exact same
 *     dialect the rest of open-computer-use already emits (click, type,
 *     key_combo, screenshot, terminal_execute, browser_*, file_*, …).
 *   - Stable, versioned, and easy to validate without a schema library.
 */

export const PROTOCOL_VERSION = '1.0.0'

/** Auth: every request carries a bearer token in the Authorization header
 *  (HTTP) or in the first WebSocket message body (never the URL — mirrors the
 *  OSS ws-bridge convention of keeping secrets out of proxy/CDN logs). */
export interface AuthEnvelope {
  token: string
}

/**
 * The canonical action set. These names are a 1:1 subset of the OSS
 * local-executor command registry, so a worker built on top of the OSS
 * automation modules can dispatch them unchanged.
 */
export type ActionCommand =
  // desktop / screenshot
  | 'screenshot'
  | 'click'
  | 'double_click'
  | 'click_with_modifiers'
  | 'type'
  | 'key_press'
  | 'key_combo'
  | 'scroll'
  | 'drag'
  // window management
  | 'list_windows'
  | 'switch_to_window'
  | 'minimize_window'
  | 'maximize_window'
  | 'restore_window'
  | 'close_window'
  // app launch
  | 'launch_app'
  | 'open_path'
  | 'open_url'
  // terminal
  | 'terminal_connect'
  | 'terminal_execute'
  | 'terminal_close'
  // files
  | 'file_read'
  | 'file_write'
  | 'file_edit'
  | 'file_append'
  | 'file_delete'
  | 'file_exists'
  | 'directory_list'
  | 'directory_delete'
  // browser (puppeteer-core, optional on the worker)
  | 'browser_open'
  | 'browser_navigate'
  | 'browser_click'
  | 'browser_type'
  | 'browser_state'
  | 'browser_screenshot'
  | 'browser_execute'
  | 'browser_close'

/** A single action request. `command` + `parameters` mirror the OSS bridge. */
export interface ActionRequest {
  command: ActionCommand | string
  parameters?: Record<string, unknown>
  /** Optional client-supplied id for correlation; the worker echoes it back. */
  taskId?: string
  /** Session this action belongs to. If omitted the worker uses a default. */
  sessionId?: string
  /** Per-action override for how many times the worker retries on failure. */
  retries?: number
}

/** Uniform result shape. `success` is always present. */
export interface ActionResult {
  success: boolean
  taskId?: string
  sessionId?: string
  /** Free-form payload from the handler (output, content, items, …). */
  [key: string]: unknown
  error?: string
}

/** A control session groups related tasks and tracks liveness. */
export interface SessionInfo {
  sessionId: string
  createdAt: number
  lastSeen: number
  label?: string
  /** Number of actions executed in this session. */
  taskCount: number
}

/** Worker self-description returned by GET /health and the WS hello. */
export interface WorkerInfo {
  protocolVersion: string
  platform: NodeJS.Platform
  hostname: string
  /** Logical screen size the worker captures/clicks against. */
  screen: { width: number; height: number; scaleFactor: number }
  /** Which optional capabilities are actually available on this host. */
  capabilities: {
    desktop: boolean // libnut loaded
    screenshot: boolean
    terminal: boolean
    browser: boolean // puppeteer-core + a Chromium-family browser present
  }
  uptimeSeconds: number
  startedAt: number
}

/** WebSocket frames (controller <-> worker). The WS channel is used for live
 *  screenshot streaming, log streaming, and cancellation. One-shot actions can
 *  also go over WS, but the REST endpoints are the simplest path. */
export type WsFrame =
  | { type: 'hello'; auth: AuthEnvelope; info?: Partial<WorkerInfo> }
  | { type: 'welcome'; info: WorkerInfo }
  | { type: 'action'; request: ActionRequest }
  | { type: 'result'; result: ActionResult }
  | { type: 'cancel'; taskId: string }
  | { type: 'cancelled'; taskId: string }
  | { type: 'subscribe'; topics: WsTopic[]; intervalMs?: number }
  | { type: 'log'; level: LogLevel; message: string; ts: number; context?: unknown }
  | { type: 'frame'; screenshot: string; resolution: string; ts: number } // streamed screenshot
  | { type: 'heartbeat'; ts: number }
  | { type: 'error'; error: string }

export type WsTopic = 'logs' | 'screen'
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** HTTP error body. */
export interface ErrorBody {
  success: false
  error: string
  code?: string
}

/** Helper: a result is "ok" only when success === true. */
export function isOk(r: ActionResult | undefined | null): r is ActionResult {
  return !!r && r.success === true
}
