/**
 * Session + task registry. Sessions group related tasks and track liveness;
 * idle sessions are reaped after a TTL. Tasks carry an id so the controller can
 * cancel an in-flight action. This reuses the OSS "sessions/runs" vocabulary
 * (see app/api/machines/[id]/sessions) but self-hosted and in-memory.
 */
import { randomUUID } from 'crypto'
import type { SessionInfo } from '../protocol.js'

interface Task {
  taskId: string
  sessionId: string
  command: string
  startedAt: number
  /** Set true when a cancel is requested; handlers cooperatively check it. */
  cancelled: boolean
  abort: AbortController
}

export class SessionRegistry {
  private sessions = new Map<string, SessionInfo>()
  private tasks = new Map<string, Task>()

  constructor(private ttlMs: number) {}

  createSession(label?: string): SessionInfo {
    const now = Date.now()
    const s: SessionInfo = { sessionId: randomUUID(), createdAt: now, lastSeen: now, label, taskCount: 0 }
    this.sessions.set(s.sessionId, s)
    return s
  }

  getSession(id: string): SessionInfo | undefined {
    return this.sessions.get(id)
  }

  /** Return an existing session or create a default one. */
  resolveSession(id?: string): SessionInfo {
    if (id && this.sessions.has(id)) return this.sessions.get(id)!
    if (id) {
      // Caller supplied an id we don't know — adopt it (controller-chosen id).
      const now = Date.now()
      const s: SessionInfo = { sessionId: id, createdAt: now, lastSeen: now, taskCount: 0 }
      this.sessions.set(id, s)
      return s
    }
    return this.createSession()
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()]
  }

  closeSession(id: string): boolean {
    for (const t of this.tasks.values()) if (t.sessionId === id) this.cancelTask(t.taskId)
    return this.sessions.delete(id)
  }

  startTask(sessionId: string, command: string, taskId?: string): Task {
    const s = this.resolveSession(sessionId)
    s.lastSeen = Date.now()
    s.taskCount++
    const task: Task = {
      taskId: taskId || randomUUID(),
      sessionId: s.sessionId,
      command,
      startedAt: Date.now(),
      cancelled: false,
      abort: new AbortController(),
    }
    this.tasks.set(task.taskId, task)
    return task
  }

  endTask(taskId: string): void {
    this.tasks.delete(taskId)
  }

  getTask(taskId: string): Task | undefined {
    return this.tasks.get(taskId)
  }

  cancelTask(taskId: string): boolean {
    const t = this.tasks.get(taskId)
    if (!t) return false
    t.cancelled = true
    try { t.abort.abort() } catch { /* ignore */ }
    return true
  }

  /** Reap idle sessions whose lastSeen exceeds the TTL. Returns reaped ids. */
  reap(): string[] {
    const now = Date.now()
    const reaped: string[] = []
    for (const [id, s] of this.sessions) {
      const hasLiveTask = [...this.tasks.values()].some((t) => t.sessionId === id)
      if (!hasLiveTask && now - s.lastSeen > this.ttlMs) {
        this.sessions.delete(id)
        reaped.push(id)
      }
    }
    return reaped
  }
}
