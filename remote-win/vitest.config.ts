import { defineConfig } from 'vitest/config'

// Local config so vitest does not climb up into the open-computer-use root
// config (which needs the web app's dependencies). remote-win is self-contained.
export default defineConfig({
  root: __dirname,
  css: {
    postcss: { plugins: [] },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
  },
})
