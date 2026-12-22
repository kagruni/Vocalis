import { defineConfig } from 'vitest/config'

// `npm test` at the root runs every workspace's tests; each project keeps its own config.
export default defineConfig({
  test: {
    projects: ['packages/core', 'apps/desktop', 'apps/mobile'],
  },
})
