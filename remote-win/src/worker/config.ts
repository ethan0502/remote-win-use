/**
 * Worker configuration, sourced from environment variables. All security-
 * sensitive values (the shared token, TLS material) come from the environment
 * or files — never hard-coded.
 */
import * as fs from 'fs'

export interface WorkerConfig {
  /** Shared bearer token the controller must present. REQUIRED. */
  token: string
  /** Interface to bind. Default loopback; set REMOTE_WIN_HOST to a VPN IP for remote access. */
  host: string
  port: number
  /** Optional TLS (recommended if the link isn't already encrypted by the VPN). */
  tls?: { keyPath: string; certPath: string }
  /** Idle session reaping. */
  sessionTtlMs: number
  /** Heartbeat interval pushed over WS. */
  heartbeatMs: number
  logLevel: 'debug' | 'info' | 'warn' | 'error'
}

function req(name: string): string {
  const v = process.env[name]
  if (!v || !v.trim()) {
    throw new Error(
      `Missing required env var ${name}. Set it before starting the worker, e.g.\n` +
        `  PowerShell:  $env:${name} = "..."\n` +
        `  bash:        export ${name}="..."`,
    )
  }
  return v.trim()
}

export function loadConfig(): WorkerConfig {
  const token = req('REMOTE_WIN_TOKEN')
  if (token.length < 16) {
    throw new Error('REMOTE_WIN_TOKEN must be at least 16 characters. Generate one with: openssl rand -hex 32')
  }
  const tlsKey = process.env.REMOTE_WIN_TLS_KEY
  const tlsCert = process.env.REMOTE_WIN_TLS_CERT
  let tls: WorkerConfig['tls']
  if (tlsKey && tlsCert) {
    if (!fs.existsSync(tlsKey)) throw new Error(`REMOTE_WIN_TLS_KEY not found: ${tlsKey}`)
    if (!fs.existsSync(tlsCert)) throw new Error(`REMOTE_WIN_TLS_CERT not found: ${tlsCert}`)
    tls = { keyPath: tlsKey, certPath: tlsCert }
  }
  return {
    token,
    host: process.env.REMOTE_WIN_HOST?.trim() || '127.0.0.1',
    port: Number(process.env.REMOTE_WIN_PORT) || 8765,
    tls,
    sessionTtlMs: Number(process.env.REMOTE_WIN_SESSION_TTL_MS) || 30 * 60 * 1000,
    heartbeatMs: Number(process.env.REMOTE_WIN_HEARTBEAT_MS) || 30 * 1000,
    logLevel: (process.env.REMOTE_WIN_LOG_LEVEL as WorkerConfig['logLevel']) || 'info',
  }
}
