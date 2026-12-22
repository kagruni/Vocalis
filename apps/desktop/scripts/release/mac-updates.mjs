#!/usr/bin/env node
// Publishes macOS builds to the update bucket (S3-compatible object storage) and moves channels
// between releases. Run by the release workflow (docs/releasing.md) or by hand on a Mac.
//
//   node scripts/release/mac-updates.mjs publish --channel beta [--notes notes.md]
//       Uploads release/ (built by `npm run dist:mac`) as an immutable release, then points the
//       channel at it. Uploading the channel's latest-mac.yml is the last step: that is the moment
//       installed copies on that channel start updating.
//   node scripts/release/mac-updates.mjs promote --version 0.2.0 --channel stable [--rollback]
//       Points a channel at a release that is already in the bucket (beta → stable, or back to an
//       older one with --rollback). Promoting to stable also refreshes the website's installers.
//   node scripts/release/mac-updates.mjs status
//   node scripts/release/mac-updates.mjs policy --channel stable (--minimum 0.2.0 | --clear)
//
// Needs the AWS CLI and, in the environment: VOCALIS_S3_ENDPOINT, VOCALIS_S3_BUCKET,
// AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (and AWS_REGION if the storage asks for one).
// VOCALIS_UPDATE_BASE_URL, when set, is used to print the public addresses.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  CHANNELS,
  channelFeed,
  channelKey,
  installerKey,
  releaseKey,
  requiredFiles,
  versionOf,
  withFileEntry,
  withReleaseNotes,
} from './feed.mjs'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'no-cache, max-age=0'
/** The website links to these; a short cache lets a promotion show within minutes. */
const INSTALLER_CACHE = 'public, max-age=300'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    channel: { type: 'string' },
    version: { type: 'string' },
    notes: { type: 'string' },
    dir: { type: 'string', default: join(desktop, 'release') },
    minimum: { type: 'string' },
    clear: { type: 'boolean', default: false },
    rollback: { type: 'boolean', default: false },
  },
})

const endpoint = process.env.VOCALIS_S3_ENDPOINT
const bucket = process.env.VOCALIS_S3_BUCKET
const publicBase = process.env.VOCALIS_UPDATE_BASE_URL?.replace(/\/+$/, '')
const work = mkdtempSync(join(tmpdir(), 'vocalis-release-'))

try {
  if (!endpoint || !bucket) fail('Set VOCALIS_S3_ENDPOINT and VOCALIS_S3_BUCKET (and the AWS_* credentials).')
  const command = positionals[0]
  if (command === 'publish') publish()
  else if (command === 'promote') promote()
  else if (command === 'status') status()
  else if (command === 'policy') policy()
  else fail('Usage: mac-updates.mjs publish|promote|status|policy (see the top of this file)')
} finally {
  rmSync(work, { recursive: true, force: true })
}

function publish() {
  const channel = channelOption()
  const version = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version
  const dir = resolve(values.dir)
  const ymlPath = join(dir, 'latest-mac.yml')
  if (!existsSync(ymlPath)) fail(`${ymlPath} is missing: build with VOCALIS_UPDATE_BASE_URL set, or nothing writes it.`)
  let yml = readFileSync(ymlPath, 'utf8')
  if (versionOf(yml) !== version) fail(`latest-mac.yml is for ${versionOf(yml)}, but package.json says ${version}.`)
  const missing = requiredFiles(version).filter((file) => !existsSync(join(dir, file)))
  if (missing.length) fail(`The build is incomplete; missing ${missing.join(', ')}.`)
  if (exists(releaseKey(version, 'latest-mac.yml'))) {
    fail(`${version} is already published. Raise the version for a new build, or promote ${version} instead.`)
  }
  if (values.notes) yml = withReleaseNotes(yml, readFileSync(values.notes, 'utf8'))
  // Recompute every artifact entry from the files that are actually being published. This keeps a
  // locally rebuilt zip from inheriting a stale checksum in latest-mac.yml, just as stapling can
  // change a dmg after electron-builder wrote the feed.
  for (const arch of ['arm64', 'x64']) {
    for (const ext of ['zip', 'dmg']) {
      const file = `Vocalis-${version}-${arch}.${ext}`
      const bytes = readFileSync(join(dir, file))
      yml = withFileEntry(yml, file, createHash('sha512').update(bytes).digest('base64'), bytes.length)
    }
  }

  // Every file of the release first; the files that make installed copies act on it last. A dmg's
  // blockmap is left out: it describes the dmg before stapling, and updates only use the zips.
  const files = readdirSync(dir).filter((file) => file.startsWith(`Vocalis-${version}-`) && /\.(zip|zip\.blockmap|dmg)$/.test(file))
  for (const file of files) put(join(dir, file), releaseKey(version, file), IMMUTABLE)
  const releaseYml = join(work, 'release.yml')
  writeFileSync(releaseYml, yml)
  put(releaseYml, releaseKey(version, 'latest-mac.yml'), NO_CACHE)
  pointChannel(channel, version, yml)
  console.log(`Published ${version} to ${channel}.`)
}

function promote() {
  const channel = channelOption()
  const version = values.version
  if (!version) fail('Name the release to promote: --version x.y.z')
  const yml = get(releaseKey(version, 'latest-mac.yml'))
  if (yml === null) fail(`${version} is not in the bucket. Publish it first.`)
  const current = currentVersion(channel)
  if (current && compare(version, current) < 0 && !values.rollback) {
    fail(`${channel} is on ${current}; moving it back to ${version} needs --rollback. Copies already on ${current} stay there.`)
  }
  pointChannel(channel, version, yml)
  console.log(`${channel} now serves ${version}${current ? ` (was ${current})` : ''}.`)
}

function status() {
  for (const channel of CHANNELS) {
    const minimum = get(channelKey(channel, 'policy.json'))
    const note = minimum ? `, policy ${minimum.trim()}` : ''
    console.log(`${channel.padEnd(7)} ${currentVersion(channel) ?? '(nothing published)'}${note}`)
  }
  if (publicBase) console.log(`Feed: ${publicBase}/${channelKey('stable', 'latest-mac.yml')}`)
}

function policy() {
  const channel = channelOption()
  const key = channelKey(channel, 'policy.json')
  if (values.clear) {
    aws(['s3', 'rm', `s3://${bucket}/${key}`])
    console.log(`${channel}: no minimum version.`)
    return
  }
  if (!values.minimum || !/^\d+\.\d+\.\d+/.test(values.minimum)) fail('Give --minimum x.y.z, or --clear.')
  const file = join(work, 'policy.json')
  writeFileSync(file, `${JSON.stringify({ minimumVersion: values.minimum })}\n`)
  put(file, key, NO_CACHE)
  console.log(`${channel}: copies older than ${values.minimum} must update.`)
}

/** Points a channel at a release. On stable, the website's installers follow. */
function pointChannel(channel, version, yml) {
  if (channel === 'stable') {
    for (const arch of ['arm64', 'x64']) {
      copy(releaseKey(version, `Vocalis-${version}-${arch}.dmg`), installerKey(arch), INSTALLER_CACHE)
    }
  }
  const feed = join(work, `${channel}.yml`)
  writeFileSync(feed, channelFeed(yml, version))
  put(feed, channelKey(channel, 'latest-mac.yml'), NO_CACHE)
  if (publicBase) console.log(`Feed: ${publicBase}/${channelKey(channel, 'latest-mac.yml')}`)
}

function currentVersion(channel) {
  const yml = get(channelKey(channel, 'latest-mac.yml'))
  return yml ? versionOf(yml) : null
}

function channelOption() {
  const channel = values.channel
  if (!CHANNELS.includes(channel)) fail(`--channel must be one of ${CHANNELS.join(', ')}`)
  return channel
}

function put(file, key, cacheControl) {
  console.log(`  ↑ ${key}`)
  aws(['s3', 'cp', file, `s3://${bucket}/${key}`, '--cache-control', cacheControl, '--content-type', contentType(key), '--only-show-errors'])
}

function copy(from, to, cacheControl) {
  console.log(`  ⇢ ${to}`)
  aws([
    's3', 'cp', `s3://${bucket}/${from}`, `s3://${bucket}/${to}`,
    '--metadata-directive', 'REPLACE', '--cache-control', cacheControl, '--content-type', contentType(to), '--only-show-errors',
  ])
}

/** The object's text, or `null` when it does not exist. */
function get(key) {
  if (!exists(key)) return null
  const file = join(work, 'download')
  aws(['s3', 'cp', `s3://${bucket}/${key}`, file, '--only-show-errors'])
  return readFileSync(file, 'utf8')
}

function exists(key) {
  const result = aws(['s3api', 'head-object', '--bucket', bucket, '--key', key], { allowFailure: true })
  if (result.status === 0) return true
  if (result.status === 254 && /\(404\)|NoSuchKey|Not Found/.test(result.stderr)) return false
  fail(`Could not check whether s3://${bucket}/${key} exists:\n${result.stderr}`)
}

function aws(args, { allowFailure = false } = {}) {
  const result = spawnSync('aws', [...args, '--endpoint-url', endpoint], { encoding: 'utf8' })
  if (result.error) fail(`Could not run the AWS CLI: ${result.error.message}`)
  if (result.status !== 0 && !allowFailure) fail(`aws ${args.slice(0, 2).join(' ')} failed:\n${result.stderr}`)
  return result
}

function contentType(key) {
  if (key.endsWith('.yml')) return 'text/yaml; charset=utf-8'
  if (key.endsWith('.json')) return 'application/json'
  if (key.endsWith('.zip')) return 'application/zip'
  if (key.endsWith('.dmg')) return 'application/x-apple-diskimage'
  return 'application/octet-stream'
}

function compare(a, b) {
  const parts = (version) => version.split(/[.-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

function fail(message) {
  console.error(message)
  rmSync(work, { recursive: true, force: true })
  process.exit(1)
}
