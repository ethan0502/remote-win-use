/**
 * Tiny leveled logger with a pub/sub tap so the WS layer can stream logs to
 * subscribed controllers (the `log` frame in the protocol). Replaces the OSS
 * error-reporter's CloudWatch sink with a self-hosted, in-process bus.
 */
import type { LogLevel } from '../protocol.js'

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export interface LogEntry {
  level: LogLevel
  message: string
  ts: number
  context?: unknown
}

type Listener = (e: LogEntry) => void

export class Logger {
  private listeners = new Set<Listener>()
  constructor(private threshold: LogLevel = 'info') {}

  onLog(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(level: LogLevel, message: string, context?: unknown) {
    const entry: LogEntry = { level, message, ts: Date.now(), context }
    if (ORDER[level] >= ORDER[this.threshold]) {
      const line = `[${new Date(entry.ts).toISOString()}] ${level.toUpperCase()} ${message}`
      if (level === 'error') console.error(line, context ?? '')
      else if (level === 'warn') console.warn(line, context ?? '')
      else console.log(line, context ?? '')
    }
    for (const l of this.listeners) {
      try { l(entry) } catch { /* a listener must never break logging */ }
    }
  }

  debug(m: string, c?: unknown) { this.emit('debug', m, c) }
  info(m: string, c?: unknown) { this.emit('info', m, c) }
  warn(m: string, c?: unknown) { this.emit('warn', m, c) }
  error(m: string, c?: unknown) { this.emit('error', m, c) }
}
