#!/usr/bin/env node
/**
 * remote-win worker entrypoint. Runs on the machine to be controlled (the
 * remote Windows PC). Reads config from the environment and starts the server.
 *
 *   REMOTE_WIN_TOKEN=...  REMOTE_WIN_HOST=10.0.0.2  REMOTE_WIN_PORT=8765 \
 *     remote-win-worker
 */
import { loadConfig } from './config.js'
import { startServer } from './server.js'

async function main() {
  let cfg
  try {
    cfg = loadConfig()
  } catch (e: any) {
    console.error(`\n[remote-win worker] configuration error:\n${e.message}\n`)
    process.exit(1)
    return
  }

  const server = await startServer(cfg)

  const shutdown = async (sig: string) => {
    console.log(`\n[remote-win worker] received ${sig}, shutting down…`)
    await server.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((e) => {
  console.error('[remote-win worker] fatal:', e)
  process.exit(1)
})
