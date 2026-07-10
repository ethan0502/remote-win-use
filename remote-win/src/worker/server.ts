/**
 * Worker HTTP + WebSocket server.
 *
 *   - Auth:        shared bearer token (timing-safe compare). HTTP via the
 *                  Authorization header; WS via the first `hello` frame body.
 *   - REST:        /ping (unauth liveness), /health, /session, /sessions,
 *                  /action, /screenshot, /cancel/:taskId.
 *   - WebSocket:   /ws — actions, results, cancellation, heartbeats, and
 *                  subscriptions for live log + screenshot streaming.
 *
 * No external orchestrator: this is the entire self-hosted control plane.
 */
import http from 'http'
import https from 'https'
import { readFileSync } from 'fs'
import { timingSafeEqual, randomUUID } from 'crypto'
import * as os from 'os'
import express, { type Request, type Response, type NextFunction } from 'express'
import { WebSocketServer, WebSocket } from 'ws'
import type { WorkerConfig } from './config.js'
import { Logger } from './logger.js'
import { Executor } from './executor.js'
import { SessionRegistry } from './sessions.js'
import { getActiveDisplay } from './automation/display.js'
import { libnutAvailable } from './automation/libnut-loader.js'
import { screenshotAvailable } from './automation/screenshot.js'
import { browserAvailable } from './automation/browser.js'
import {
  PROTOCOL_VERSION, type WorkerInfo, type ActionRequest, type WsFrame, type WsTopic,
} from '../protocol.js'

export interface WorkerServer {
  close: () => Promise<void>
  port: number
}

function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  try { return timingSafeEqual(a, b) } catch { return false }
}

function bearerFrom(req: Request): string | undefined {
  const h = req.headers['authorization']
  if (typeof h === 'string' && h.startsWith('Bearer ')) return h.slice(7).trim()
  const x = req.headers['x-remote-win-token']
  return typeof x === 'string' ? x.trim() : undefined
}

export async function buildWorkerInfo(startedAt: number): Promise<WorkerInfo> {
  const d = getActiveDisplay()
  return {
    protocolVersion: PROTOCOL_VERSION,
    platform: process.platform,
    hostname: os.hostname(),
    screen: { width: d.size.width, height: d.size.height, scaleFactor: d.scaleFactor },
    capabilities: {
      desktop: libnutAvailable(),
      screenshot: await screenshotAvailable(),
      terminal: true,
      browser: browserAvailable(),
    },
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    startedAt,
  }
}

export async function startServer(cfg: WorkerConfig): Promise<WorkerServer> {
  const startedAt = Date.now()
  const log = new Logger(cfg.logLevel)
  const executor = new Executor()
  const sessions = new SessionRegistry(cfg.sessionTtlMs)

  const app = express()
  app.use(express.json({ limit: '32mb' }))

  // ── Auth middleware (everything except /ping) ──────────────────────────
  const auth = (req: Request, res: Response, next: NextFunction) => {
    if (!tokenMatches(bearerFrom(req), cfg.token)) {
      log.warn(`auth rejected from ${req.ip} ${req.method} ${req.path}`)
      return res.status(401).json({ success: false, error: 'unauthorized', code: 'auth' })
    }
    next()
  }

  app.get('/ping', (_req, res) => res.json({ ok: true, protocolVersion: PROTOCOL_VERSION }))

  app.get('/health', auth, async (_req, res) => res.json(await buildWorkerInfo(startedAt)))

  app.post('/session', auth, (req, res) => {
    const s = sessions.createSession(req.body?.label)
    log.info(`session created ${s.sessionId}`)
    res.json({ success: true, ...s })
  })

  app.get('/sessions', auth, (_req, res) => res.json({ success: true, sessions: sessions.listSessions() }))

  app.delete('/session/:id', auth, (req, res) => {
    const ok = sessions.closeSession(req.params.id)
    res.json({ success: ok, ...(ok ? {} : { error: 'session not found' }) })
  })

  app.post('/action', auth, async (req, res) => {
    const body = req.body as ActionRequest
    if (!body?.command) return res.status(400).json({ success: false, error: 'missing "command"' })
    const session = sessions.resolveSession(body.sessionId)
    const task = sessions.startTask(session.sessionId, body.command, body.taskId)
    log.info(`action ${body.command} task=${task.taskId} session=${session.sessionId}`)
    try {
      const result = await executor.execute(body.command, body.parameters || {}, body.retries ?? 0)
      const enriched = { ...result, taskId: task.taskId, sessionId: session.sessionId, cancelled: task.cancelled }
      res.json(enriched)
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || String(e), taskId: task.taskId, sessionId: session.sessionId })
    } finally {
      sessions.endTask(task.taskId)
    }
  })

  // Convenience: GET /screenshot returns the screenshot action result.
  app.get('/screenshot', auth, async (_req, res) => {
    const result = await executor.execute('screenshot', {})
    res.json(result)
  })

  app.post('/cancel/:taskId', auth, (req, res) => {
    const ok = sessions.cancelTask(req.params.taskId)
    res.json({ success: ok, ...(ok ? {} : { error: 'task not found' }) })
  })

  // ── HTTP(S) server ─────────────────────────────────────────────────────
  const server = cfg.tls
    ? https.createServer({ key: readFileSync(cfg.tls.keyPath), cert: readFileSync(cfg.tls.certPath) }, app)
    : http.createServer(app)

  // ── WebSocket ──────────────────────────────────────────────────────────
  const wss = new WebSocketServer({ server, path: '/ws' })

  wss.on('connection', (ws: WebSocket) => {
    let authed = false
    const subscriptions = new Set<WsTopic>()
    let screenTimer: NodeJS.Timeout | null = null
    const id = randomUUID().slice(0, 8)
    log.debug(`ws ${id} connected`)

    const send = (frame: WsFrame) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame)) }

    const unsubLogs = log.onLog((e) => {
      if (authed && subscriptions.has('logs')) send({ type: 'log', level: e.level, message: e.message, ts: e.ts, context: e.context })
    })

    const heartbeat = setInterval(() => { if (authed) send({ type: 'heartbeat', ts: Date.now() }) }, cfg.heartbeatMs)

    ws.on('message', async (raw) => {
      let frame: WsFrame
      try { frame = JSON.parse(String(raw)) } catch { return send({ type: 'error', error: 'invalid JSON frame' }) }

      if (frame.type === 'hello') {
        if (!tokenMatches(frame.auth?.token, cfg.token)) {
          send({ type: 'error', error: 'unauthorized' })
          return ws.close(4401, 'unauthorized')
        }
        authed = true
        send({ type: 'welcome', info: await buildWorkerInfo(startedAt) })
        return
      }

      if (!authed) { send({ type: 'error', error: 'send hello first' }); return }

      switch (frame.type) {
        case 'action': {
          const req = frame.request
          const session = sessions.resolveSession(req.sessionId)
          const task = sessions.startTask(session.sessionId, req.command, req.taskId)
          try {
            const result = await executor.execute(req.command, req.parameters || {}, req.retries ?? 0)
            send({ type: 'result', result: { ...result, taskId: task.taskId, sessionId: session.sessionId, cancelled: task.cancelled } })
          } catch (e: any) {
            send({ type: 'result', result: { success: false, error: e?.message || String(e), taskId: task.taskId, sessionId: session.sessionId } })
          } finally {
            sessions.endTask(task.taskId)
          }
          break
        }
        case 'cancel': {
          sessions.cancelTask(frame.taskId)
          send({ type: 'cancelled', taskId: frame.taskId })
          break
        }
        case 'subscribe': {
          for (const t of frame.topics) subscriptions.add(t)
          if (subscriptions.has('screen')) {
            if (screenTimer) clearInterval(screenTimer)
            const interval = Math.max(250, frame.intervalMs ?? 1000)
            screenTimer = setInterval(async () => {
              const shot = await executor.execute('screenshot', {})
              if (shot.success && typeof shot.screenshot === 'string') {
                send({ type: 'frame', screenshot: shot.screenshot, resolution: String(shot.resolution ?? ''), ts: Date.now() })
              }
            }, interval)
          }
          break
        }
        default:
          send({ type: 'error', error: `unsupported frame type: ${(frame as any).type}` })
      }
    })

    ws.on('close', () => {
      clearInterval(heartbeat)
      if (screenTimer) clearInterval(screenTimer)
      unsubLogs()
      log.debug(`ws ${id} closed`)
    })
  })

  // ── Idle session reaper ─────────────────────────────────────────────────
  const reaper = setInterval(() => {
    const reaped = sessions.reap()
    if (reaped.length) log.debug(`reaped ${reaped.length} idle session(s)`)
  }, Math.min(cfg.sessionTtlMs, 60_000))

  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host, resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : cfg.port
  log.info(`remote-win worker listening on ${cfg.tls ? 'https' : 'http'}://${cfg.host}:${port} (protocol ${PROTOCOL_VERSION})`)
  const info = await buildWorkerInfo(startedAt)
  log.info(`capabilities: ${JSON.stringify(info.capabilities)} screen=${info.screen.width}x${info.screen.height}@${info.screen.scaleFactor}`)

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(reaper)
        wss.clients.forEach((c) => c.terminate())
        wss.close(() => server.close(() => resolve()))
      }),
  }
}
