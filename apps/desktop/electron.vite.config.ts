import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

const shared = resolve('src/shared')

/**
 * Pages may only load what ships with the app. `blob:` is for the audio worklet, which is
 * created from a string at runtime. Left out of dev, where hot reload relies on inline scripts.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
].join('; ')

function contentSecurityPolicy(): Plugin {
  return {
    name: 'vocalis:csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    build: {
      // The shared core ships as TypeScript source, so it is bundled rather than loaded at run time.
      externalizeDeps: { exclude: ['@undertone/core'] },
      rollupOptions: {
        // The second entry is the stand-alone notes server that other AI tools launch.
        input: { index: resolve('src/main/index.ts'), mcp: resolve('src/mcp/server.ts') },
      },
    },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    build: { externalizeDeps: { exclude: ['@undertone/core'] } },
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { '@shared': shared, '@renderer': resolve('src/renderer') } },
    plugins: [react(), contentSecurityPolicy()],
    build: {
      rollupOptions: {
        input: {
          pill: resolve('src/renderer/pill/index.html'),
          hub: resolve('src/renderer/hub/index.html'),
          answer: resolve('src/renderer/answer/index.html'),
          links: resolve('src/renderer/links/index.html'),
          call: resolve('src/renderer/call/index.html'),
        },
      },
    },
  },
})
