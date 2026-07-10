/**
 * RemoteWinClient — the Mac controller's typed client for the worker. Used by
 * both the CLI and the MCP server. Talks plain HTTP for one-shot actions and
 * opens a WebSocket for streaming (logs, screen) and cancellation.
 *
 * Self-hosted: the only inputs are the worker's base URL and the shared token.
 * No coasty.ai, Supabase, or cloud dependency.
 */
import { WebSocket } from 'ws'
import type {
  ActionRequest, ActionResult, SessionInfo, WorkerInfo, WsFrame, WsTopic,
} from '../protocol.js'

export interface ClientOptions {
  /** e.g. http://10.0.0.2:8765 or https://10.0.0.2:8765 */
  baseUrl: string
  token: string
  /** Per-request timeout (ms). */
  timeoutMs?: number
  /** Allow self-signed TLS (common on a private VPN). Default false. */
  insecureTls?: boolean
}

export class RemoteWinError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message)
    this.name = 'RemoteWinError'
  }
}

export class RemoteWinClient {
  private base: string
  private token: string
  private timeoutMs: number

  constructor(opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '')
    this.token = opts.token
    this.timeoutMs = opts.timeoutMs ?? 60_000
    if (opts.insecureTls) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' }
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs)
    try {
      const res = await fetch(`${this.base}${path}`, {
        method,
        headers: this.headers(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      })
      const text = await res.text()
      let json: any
      try { json = text ? JSON.parse(text) : {} } catch { json = { raw: text } }
      if (!res.ok) throw new RemoteWinError(json?.error || `HTTP ${res.status}`, res.status, json?.code)
      return json as T
    } catch (e: any) {
      if (e instanceof RemoteWinError) throw e
      if (e?.name === 'AbortError') throw new RemoteWinError(`request timed out after ${this.timeoutMs}ms`)
      throw new RemoteWinError(`cannot reach worker at ${this.base}: ${e?.message || e}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /** Liveness check that does not require auth. */
  async ping(): Promise<{ ok: boolean; protocolVersion: string }> {
    return this.req('GET', '/ping')
  }

  health(): Promise<WorkerInfo> {
    return this.req('GET', '/health')
  }

  createSession(label?: string): Promise<SessionInfo & { success: boolean }> {
    return this.req('POST', '/session', { label })
  }

  listSessions(): Promise<{ success: boolean; sessions: SessionInfo[] }> {
    return this.req('GET', '/sessions')
  }

  closeSession(id: string): Promise<{ success: boolean }> {
    return this.req('DELETE', `/session/${encodeURIComponent(id)}`)
  }

  /** Execute one action and await its result. */
  action(req: ActionRequest): Promise<ActionResult> {
    return this.req('POST', '/action', req)
  }

  screenshot(): Promise<ActionResult> {
    return this.req('GET', '/screenshot')
  }

  cancel(taskId: string): Promise<{ success: boolean }> {
    return this.req('POST', `/cancel/${encodeURIComponent(taskId)}`)
  }

  /** Open an authenticated WebSocket. Resolves once the worker says welcome. */
  connectStream(): Promise<StreamSession> {
    const wsUrl = this.base.replace(/^http/, 'ws') + '/ws'
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { rejectUnauthorized: process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' })
      const timer = setTimeout(() => { ws.terminate(); reject(new RemoteWinError('WS connect timed out')) }, this.timeoutMs)
      ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', auth: { token: this.token } } satisfies WsFrame)))
      ws.on('message', (raw) => {
        let frame: WsFrame
        try { frame = JSON.parse(String(raw)) } catch { return }
        if (frame.type === 'welcome') { clearTimeout(timer); resolve(new StreamSession(ws, frame.info)) }
        else if (frame.type === 'error') { clearTimeout(timer); ws.terminate(); reject(new RemoteWinError(frame.error)) }
      })
      ws.on('error', (err) => { clearTimeout(timer); reject(new RemoteWinError(`WS error: ${err.message}`)) })
    })
  }
}

/** A live WebSocket session for streaming + cancellation. */
export class StreamSession {
  constructor(private ws: WebSocket, readonly info: WorkerInfo) {}

  private send(frame: WsFrame) { this.ws.send(JSON.stringify(frame)) }

  subscribe(topics: WsTopic[], intervalMs?: number) { this.send({ type: 'subscribe', topics, intervalMs }) }

  onLog(fn: (level: string, message: string, ts: number) => void) {
    this.ws.on('message', (raw) => {
      try { const f = JSON.parse(String(raw)) as WsFrame; if (f.type === 'log') fn(f.level, f.message, f.ts) } catch { /* ignore */ }
    })
  }

  onFrame(fn: (screenshot: string, resolution: string, ts: number) => void) {
    this.ws.on('message', (raw) => {
      try { const f = JSON.parse(String(raw)) as WsFrame; if (f.type === 'frame') fn(f.screenshot, f.resolution, f.ts) } catch { /* ignore */ }
    })
  }

  /** Send an action over WS, resolve with the matching result. */
  action(req: ActionRequest): Promise<ActionResult> {
    return new Promise((resolve) => {
      const onMsg = (raw: any) => {
        try {
          const f = JSON.parse(String(raw)) as WsFrame
          if (f.type === 'result') { this.ws.off('message', onMsg); resolve(f.result) }
        } catch { /* ignore */ }
      }
      this.ws.on('message', onMsg)
      this.send({ type: 'action', request: req })
    })
  }

  cancel(taskId: string) { this.send({ type: 'cancel', taskId }) }

  close() { try { this.ws.close() } catch { /* ignore */ } }
}
