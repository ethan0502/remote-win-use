/**
 * End-to-end: start the real worker server on localhost and drive it with the
 * real controller client. Exercises auth, sessions, the action path, terminal
 * execution, and screenshot capture — the whole self-hosted control plane,
 * minus the libnut desktop input (which would move the real mouse). On a Mac
 * runner the native screenshot path (screencapture) is used.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { startServer, type WorkerServer } from '../src/worker/server.js'
import { RemoteWinClient } from '../src/controller/client.js'
import type { WorkerConfig } from '../src/worker/config.js'

const TOKEN = 'test-token-0123456789abcdef0123456789abcdef'
let server: WorkerServer
let client: RemoteWinClient
let baseUrl: string

const cfg: WorkerConfig = {
  token: TOKEN,
  host: '127.0.0.1',
  port: 0, // ephemeral
  sessionTtlMs: 60_000,
  heartbeatMs: 1_000,
  logLevel: 'error',
}

beforeAll(async () => {
  server = await startServer(cfg)
  baseUrl = `http://127.0.0.1:${server.port}`
  client = new RemoteWinClient({ baseUrl, token: TOKEN })
})

afterAll(async () => {
  await server?.close()
})

describe('worker <-> controller e2e', () => {
  it('ping does not require auth', async () => {
    const p = await client.ping()
    expect(p.ok).toBe(true)
    expect(typeof p.protocolVersion).toBe('string')
  })

  it('rejects a bad token', async () => {
    const bad = new RemoteWinClient({ baseUrl, token: 'wrong-token-wrong-token-wrong-tok' })
    await expect(bad.health()).rejects.toThrow(/unauthorized|401/i)
  })

  it('reports health + capabilities', async () => {
    const info = await client.health()
    expect(info.protocolVersion).toBeTruthy()
    expect(info.platform).toBe(process.platform)
    expect(info.capabilities).toHaveProperty('terminal', true)
    expect(info.screen.width).toBeGreaterThan(0)
  })

  it('creates and lists sessions', async () => {
    const s = await client.createSession('e2e')
    expect(s.success).toBe(true)
    expect(s.sessionId).toBeTruthy()
    const list = await client.listSessions()
    expect(list.sessions.some((x) => x.sessionId === s.sessionId)).toBe(true)
  })

  it('runs a terminal command end to end', async () => {
    const isWin = process.platform === 'win32'
    const command = isWin ? 'Write-Output 42' : 'echo 42'
    const r = await client.action({ command: 'terminal_execute', parameters: { command } })
    expect(r.success).toBe(true)
    expect(String(r.output)).toContain('42')
    expect(r.taskId).toBeTruthy()
  })

  it('blocks dangerous terminal commands', async () => {
    const r = await client.action({ command: 'terminal_execute', parameters: { command: 'rm -rf /' } })
    expect(r.success).toBe(false)
    expect(String(r.error)).toMatch(/refused/i)
  })

  it('does a file write/read round-trip', async () => {
    const path = `${process.env.TMPDIR || '/tmp'}/remote-win-e2e-${Date.now()}.txt`
    const w = await client.action({ command: 'file_write', parameters: { path, content: 'roundtrip-ok' } })
    expect(w.success).toBe(true)
    const rd = await client.action({ command: 'file_read', parameters: { path } })
    expect(rd.success).toBe(true)
    expect(rd.content).toBe('roundtrip-ok')
  })

  it('returns a structured error for unknown commands', async () => {
    const r = await client.action({ command: 'definitely_not_a_command' })
    expect(r.success).toBe(false)
    expect(String(r.error)).toMatch(/unknown command/i)
  })

  it('captures a screenshot (native path)', async () => {
    const r = await client.screenshot()
    // On a headless CI box without a display this may fail cleanly; assert the
    // contract either way.
    if (r.success) {
      expect(String(r.screenshot)).toMatch(/^data:image\/jpeg;base64,/)
      expect(String(r.resolution)).toMatch(/^\d+x\d+$/)
    } else {
      expect(typeof r.error).toBe('string')
    }
  })

  it('streams over WebSocket and reports welcome info', async () => {
    const stream = await client.connectStream()
    expect(stream.info.protocolVersion).toBeTruthy()
    const r = await stream.action({ command: 'terminal_execute', parameters: { command: process.platform === 'win32' ? 'Write-Output ws' : 'echo ws' } })
    expect(r.success).toBe(true)
    expect(String(r.output)).toContain('ws')
    stream.close()
  })
})
