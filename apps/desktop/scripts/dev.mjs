import { spawn, spawnSync } from 'node:child_process'
import process from 'node:process'

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

if (process.platform === 'darwin') {
  const helper = spawnSync(npm, ['run', 'build:helper'], { stdio: 'inherit' })
  if (helper.status !== 0) process.exit(helper.status ?? 1)
}

const dev = spawn(npm, ['run', 'dev:electron'], { stdio: 'inherit' })
const stop = (signal) => dev.kill(signal)
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
dev.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
