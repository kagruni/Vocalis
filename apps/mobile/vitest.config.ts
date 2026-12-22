import { defineProject } from 'vitest/config'

// The app's pure logic (settings, providers, the database repository, the dictation controller)
// runs under Node. Anything that touches React Native or Expo is kept out of these modules.
export default defineProject({
  test: {
    name: 'mobile',
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Some tests load Expo's config-plugin tooling, which takes several seconds on a busy machine.
    testTimeout: 30_000,
  },
})
