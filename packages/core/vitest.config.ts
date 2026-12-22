import { defineProject } from 'vitest/config'

export default defineProject({
  test: {
    name: 'core',
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Generous: several agents and builds share this machine, and a slow run is not a failure.
    testTimeout: 30_000,
  },
})
