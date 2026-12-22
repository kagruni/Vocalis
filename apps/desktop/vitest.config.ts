import { resolve } from 'node:path'
import { defineProject } from 'vitest/config'

export default defineProject({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  test: {
    name: 'desktop',
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Generous: several agents and builds share this machine, and a slow run is not a failure.
    testTimeout: 30_000,
  },
})
