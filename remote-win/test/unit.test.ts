import { describe, it, expect } from 'vitest'
import { isOk } from '../src/protocol.js'
import { loadConfig } from '../src/worker/config.js'
import { expandChordKeys } from '../src/worker/automation/desktop.js'
import { checkDangerousCommand, validateFilePath, sanitizeChildEnv } from '../src/worker/automation/security.js'
import { SessionRegistry } from '../src/worker/sessions.js'

describe('protocol.isOk', () => {
  it('only true for success:true', () => {
    expect(isOk({ success: true })).toBe(true)
    expect(isOk({ success: false })).toBe(false)
    expect(isOk(undefined)).toBe(false)
    expect(isOk(null)).toBe(false)
  })
})

describe('expandChordKeys (OSS parity)', () => {
  it('splits +-joined chords', () => {
    expect(expandChordKeys('ctrl+c')).toEqual(['ctrl', 'c'])
    expect(expandChordKeys(['command+space'])).toEqual(['command', 'space'])
    expect(expandChordKeys(['cmd', 'shift', 'a'])).toEqual(['cmd', 'shift', 'a'])
  })
  it('preserves single-char tokens including +', () => {
    expect(expandChordKeys('+')).toEqual(['+'])
    expect(expandChordKeys(['cmd', ','])).toEqual(['cmd', ','])
  })
  it('handles whitespace around +', () => {
    expect(expandChordKeys('cmd + shift + a')).toEqual(['cmd', 'shift', 'a'])
  })
})

describe('security.checkDangerousCommand', () => {
  it('blocks catastrophic commands', () => {
    expect(checkDangerousCommand('rm -rf /').blocked).toBe(true)
    expect(checkDangerousCommand('shutdown /s /t 0').blocked).toBe(true)
    expect(checkDangerousCommand('Format-Volume -DriveLetter C').blocked).toBe(true)
  })
  it('allows ordinary commands', () => {
    expect(checkDangerousCommand('echo hello').blocked).toBe(false)
    expect(checkDangerousCommand('Get-Process | Select-Object -First 3').blocked).toBe(false)
  })
})

describe('security.validateFilePath', () => {
  it('blocks credential locations', () => {
    const ssh = process.platform === 'win32' ? `${process.env.USERPROFILE}\\.ssh\\id_rsa` : `${process.env.HOME}/.ssh/id_rsa`
    expect(validateFilePath(ssh, 'read').allowed).toBe(false)
  })
  it('allows normal paths', () => {
    expect(validateFilePath('/tmp/whatever.txt', 'write').allowed).toBe(true)
  })
})

describe('security.sanitizeChildEnv', () => {
  it('strips secret-looking env vars', () => {
    process.env.REMOTE_WIN_TOKEN = 'super-secret-value'
    process.env.SOME_API_KEY = 'abc'
    const clean = sanitizeChildEnv()
    expect(clean.REMOTE_WIN_TOKEN).toBeUndefined()
    expect(clean.SOME_API_KEY).toBeUndefined()
    expect(clean.PATH).toBeDefined()
  })
})

describe('worker config', () => {
  it('binds to loopback by default unless REMOTE_WIN_HOST is configured', () => {
    const originalToken = process.env.REMOTE_WIN_TOKEN
    const originalHost = process.env.REMOTE_WIN_HOST
    try {
      process.env.REMOTE_WIN_TOKEN = 'test-token-0123456789abcdef'
      delete process.env.REMOTE_WIN_HOST
      expect(loadConfig().host).toBe('127.0.0.1')
      process.env.REMOTE_WIN_HOST = '10.0.0.2'
      expect(loadConfig().host).toBe('10.0.0.2')
    } finally {
      if (originalToken === undefined) delete process.env.REMOTE_WIN_TOKEN
      else process.env.REMOTE_WIN_TOKEN = originalToken
      if (originalHost === undefined) delete process.env.REMOTE_WIN_HOST
      else process.env.REMOTE_WIN_HOST = originalHost
    }
  })
})

describe('SessionRegistry', () => {
  it('creates, resolves, and cancels', () => {
    const reg = new SessionRegistry(1000)
    const s = reg.createSession('test')
    expect(reg.getSession(s.sessionId)).toBeTruthy()
    const resolved = reg.resolveSession(s.sessionId)
    expect(resolved.sessionId).toBe(s.sessionId)
    const task = reg.startTask(s.sessionId, 'click')
    expect(reg.cancelTask(task.taskId)).toBe(true)
    expect(reg.getTask(task.taskId)?.cancelled).toBe(true)
  })
  it('adopts controller-chosen session ids', () => {
    const reg = new SessionRegistry(1000)
    const s = reg.resolveSession('my-own-id')
    expect(s.sessionId).toBe('my-own-id')
  })
  it('reaps idle sessions past TTL', async () => {
    const reg = new SessionRegistry(10)
    const s = reg.createSession()
    await new Promise((r) => setTimeout(r, 30))
    expect(reg.reap()).toContain(s.sessionId)
  })
})
