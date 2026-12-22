// Metro, set up for the npm workspace. Expo's defaults already watch the workspace root and
// resolve hoisted packages from it; this makes the two things the app relies on explicit:
// @undertone/core is compiled from its TypeScript source (its package.json `exports` point at
// src/), and nothing from the desktop app can leak into the bundle.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const workspaceRoot = path.resolve(projectRoot, '../..')

const config = getDefaultConfig(projectRoot)

config.watchFolders = [...new Set([...(config.watchFolders ?? []), path.join(workspaceRoot, 'packages/core')])]
config.resolver.nodeModulesPaths = [path.join(projectRoot, 'node_modules'), path.join(workspaceRoot, 'node_modules')]
config.resolver.unstable_enablePackageExports = true
config.resolver.blockList = [
  ...[].concat(config.resolver.blockList ?? []),
  new RegExp(`^${escape(path.join(workspaceRoot, 'apps/desktop'))}/.*`),
]
// expo-sqlite's web build loads SQLite as WebAssembly.
config.resolver.assetExts = [...new Set([...config.resolver.assetExts, 'wasm'])]

function escape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

module.exports = config
