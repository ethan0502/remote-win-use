#!/usr/bin/env node
/**
 * remote-win MCP server — the surface Claude Code (on the Mac) uses to drive
 * the remote worker desktop. Speaks MCP over stdio and forwards every tool call
 * to the worker via RemoteWinClient.
 *
 * Crucially, the `screenshot` tool returns an IMAGE content block so the model
 * can actually see the remote screen and decide where to click — the core of
 * the computer-use loop, fully self-hosted.
 *
 * Configure via env: REMOTE_WIN_URL, REMOTE_WIN_TOKEN, REMOTE_WIN_INSECURE_TLS.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { RemoteWinClient } from './client.js'
import type { ActionResult } from '../protocol.js'

const baseUrl = process.env.REMOTE_WIN_URL
const token = process.env.REMOTE_WIN_TOKEN
if (!baseUrl || !token) {
  console.error('[remote-win-mcp] REMOTE_WIN_URL and REMOTE_WIN_TOKEN must be set')
  process.exit(1)
}

const client = new RemoteWinClient({
  baseUrl,
  token,
  insecureTls: process.env.REMOTE_WIN_INSECURE_TLS === '1',
})

const server = new McpServer({ name: 'remote-win', version: '1.0.0' })

/** Render a non-screenshot ActionResult as compact text content. */
function textResult(r: ActionResult) {
  const clone: any = { ...r }
  delete clone.screenshot
  delete clone.frontendScreenshot
  return { content: [{ type: 'text' as const, text: JSON.stringify(clone) }], isError: r.success === false }
}

/** Render a screenshot ActionResult as an image content block. */
function imageResult(r: ActionResult) {
  if (!r.success || typeof r.screenshot !== 'string') {
    return { content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: r.error || 'screenshot failed' }) }], isError: true }
  }
  const m = /^data:(image\/\w+);base64,(.+)$/.exec(r.screenshot)
  if (!m) return { content: [{ type: 'text' as const, text: 'unexpected screenshot payload' }], isError: true }
  return {
    content: [
      { type: 'image' as const, data: m[2], mimeType: m[1] },
      { type: 'text' as const, text: `resolution=${r.resolution ?? '?'}` },
    ],
  }
}

// ── Tools ────────────────────────────────────────────────────────────────

server.tool('remote_win_health', 'Get the remote worker info and capabilities (screen size, platform, what it can do).', {}, async () => {
  const info = await client.health()
  return { content: [{ type: 'text', text: JSON.stringify(info) }] }
})

server.tool('remote_win_screenshot', 'Capture the remote desktop and return it as an image so you can see the current screen state.', {}, async () => {
  return imageResult(await client.screenshot())
})

server.tool('remote_win_click', 'Left/right/middle click at logical screen coordinates (origin top-left). Use coordinates from the most recent screenshot.', {
  x: z.number().describe('x coordinate in logical pixels'),
  y: z.number().describe('y coordinate in logical pixels'),
  button: z.enum(['left', 'right', 'middle']).optional(),
}, async ({ x, y, button }) => textResult(await client.action({ command: 'click', parameters: { x, y, button } })))

server.tool('remote_win_double_click', 'Double-click at logical screen coordinates.', {
  x: z.number(), y: z.number(),
}, async ({ x, y }) => textResult(await client.action({ command: 'double_click', parameters: { x, y } })))

server.tool('remote_win_type', 'Type a UTF-8 string at the current focus (does not press Enter).', {
  text: z.string(),
}, async ({ text }) => textResult(await client.action({ command: 'type', parameters: { text } })))

server.tool('remote_win_key', 'Press a key or key combo, e.g. "enter", "ctrl+a", "cmd+space", "alt+tab".', {
  keys: z.string().describe('a single key or a +-joined chord'),
}, async ({ keys }) => textResult(await client.action({ command: 'key_combo', parameters: { keys } })))

server.tool('remote_win_scroll', 'Scroll the wheel. Positive=up, negative=down. Optionally move the cursor to (x,y) first.', {
  clicks: z.number().describe('notches; positive scrolls up, negative down'),
  direction: z.enum(['vertical', 'horizontal']).optional(),
  x: z.number().optional(), y: z.number().optional(),
}, async (p) => textResult(await client.action({ command: 'scroll', parameters: p })))

server.tool('remote_win_drag', 'Drag from (x1,y1) to (x2,y2).', {
  x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number(),
}, async (p) => textResult(await client.action({ command: 'drag', parameters: p })))

server.tool('remote_win_launch_app', 'Launch an application by name or path (e.g. "notepad", "chrome", "explorer").', {
  app: z.string(), args: z.array(z.string()).optional(),
}, async (p) => textResult(await client.action({ command: 'launch_app', parameters: p })))

server.tool('remote_win_open_url', 'Open a URL in the default browser on the remote machine.', {
  url: z.string(),
}, async ({ url }) => textResult(await client.action({ command: 'open_url', parameters: { url } })))

server.tool('remote_win_run', 'Run a terminal command on the remote machine (PowerShell by default on Windows; cmd or bash optional). Returns stdout/stderr/exit_code.', {
  command: z.string(),
  shell: z.enum(['powershell', 'cmd', 'bash']).optional(),
  timeout: z.number().optional().describe('seconds'),
}, async (p) => textResult(await client.action({ command: 'terminal_execute', parameters: p })))

server.tool('remote_win_window', 'Window management: list, switch (by title), minimize, maximize, restore, close.', {
  op: z.enum(['list', 'switch', 'minimize', 'maximize', 'restore', 'close']),
  title: z.string().optional(),
}, async ({ op, title }) => {
  const map: Record<string, string> = { list: 'list_windows', switch: 'switch_to_window', minimize: 'minimize_window', maximize: 'maximize_window', restore: 'restore_window', close: 'close_window' }
  return textResult(await client.action({ command: map[op], parameters: title ? { window: title } : {} }))
})

server.tool('remote_win_file_read', 'Read a text file on the remote machine (first 10KB).', {
  path: z.string(),
}, async ({ path }) => textResult(await client.action({ command: 'file_read', parameters: { path } })))

server.tool('remote_win_file_write', 'Write a text file on the remote machine (creates parent dirs).', {
  path: z.string(), content: z.string(),
}, async ({ path, content }) => textResult(await client.action({ command: 'file_write', parameters: { path, content } })))

server.tool('remote_win_action', 'Escape hatch: send any raw protocol action by command name + params (e.g. browser_navigate, directory_list).', {
  command: z.string(), parameters: z.record(z.any()).optional(), retries: z.number().optional(),
}, async ({ command, parameters, retries }) => {
  const r = await client.action({ command, parameters: parameters || {}, retries })
  return typeof r.screenshot === 'string' ? imageResult(r) : textResult(r)
})

async function main() {
  // Fail fast if the worker is unreachable, with a clear message in the logs.
  try {
    const p = await client.ping()
    console.error(`[remote-win-mcp] connected to worker (protocol ${p.protocolVersion}) at ${baseUrl}`)
  } catch (e: any) {
    console.error(`[remote-win-mcp] WARNING: worker not reachable yet at ${baseUrl}: ${e?.message || e}`)
  }
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error('[remote-win-mcp] ready on stdio')
}

main().catch((e) => { console.error('[remote-win-mcp] fatal:', e); process.exit(1) })
