#!/usr/bin/env node
/**
 * CorelDRAW MCP server. This process is intended to run on the Windows target
 * where CorelDRAW is installed, usually reached from the Mac through
 * scripts/remote-coreldraw-mcp-wrapper.sh.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { CorelDrawClient, type CorelDrawResult, type PowerShellResult } from './client.js'

const client = new CorelDrawClient()
const server = new McpServer({ name: 'coreldraw-mcp', version: '0.1.0' })

function result(r: CorelDrawResult | PowerShellResult) {
  const success = 'success' in r ? r.success : false
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(r) }],
    isError: success === false,
  }
}

server.tool('coreldraw_ping', 'Start or attach to CorelDRAW.Application through COM and report whether it is reachable.', {}, async () => {
  return result(await client.ping())
})

server.tool('coreldraw_get_version', 'Return installed CorelDRAW version and application path through COM.', {}, async () => {
  return result(await client.getVersion())
})

server.tool('coreldraw_open_document', 'Open a .cdr document on the Windows target through CorelDRAW COM automation.', {
  path: z.string().describe('Absolute .cdr path on the Windows target'),
  visible: z.boolean().optional().describe('Whether to make the CorelDRAW UI visible'),
}, async ({ path, visible }) => {
  return result(await client.openDocument(path, visible ?? true))
})

server.tool('coreldraw_get_document_state', 'Return active document name, path, page count, size, selection count, and dirty state.', {}, async () => {
  return result(await client.getDocumentState())
})

server.tool('coreldraw_export_pdf', 'Export a .cdr document or the active document to PDF.', {
  outputPath: z.string().describe('Absolute PDF output path on the Windows target'),
  sourcePath: z.string().optional().describe('Optional absolute .cdr source path; uses active document if omitted'),
}, async ({ outputPath, sourcePath }) => {
  return result(await client.exportPdf(outputPath, sourcePath))
})

server.tool('coreldraw_export_png', 'Export a .cdr document or the active document to PNG (current page, RGB, 96 DPI) via early-bound ExportBitmap. Omit width/height for natural size.', {
  outputPath: z.string().describe('Absolute PNG output path on the Windows target'),
  sourcePath: z.string().optional().describe('Optional absolute .cdr source path; uses active document if omitted'),
  width: z.number().optional(),
  height: z.number().optional(),
}, async ({ outputPath, sourcePath, width, height }) => {
  return result(await client.exportPng(outputPath, sourcePath, width, height))
})

server.tool('coreldraw_list_shapes', 'Enumerate shapes on the active page (per-layer: type, name, center, size, uniform fill RGB). Preferred verification channel over screenshots — catches overlapping/duplicate shapes a render cannot.', {
  maxShapes: z.number().optional().describe('Cap on shapes returned (default 200)'),
}, async ({ maxShapes }) => {
  return result(await client.listShapes(maxShapes ?? 200))
})

server.tool('coreldraw_run_powershell', 'Development escape hatch: run a vetted PowerShell snippet on the Windows target. Use for CorelDRAW COM/VBA/JS probing only.', {
  script: z.string(),
}, async ({ script }) => {
  return result(await client.runPowerShell(script))
})

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error('[coreldraw-mcp] ready on stdio')
}

main().catch((e) => {
  console.error('[coreldraw-mcp] fatal:', e)
  process.exit(1)
})
