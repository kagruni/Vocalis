// Adds Undertone's App Intents to the app target, and turns Live
// Activities on for the app:
// - native/AppIntents/*.swift: the app's own intents and its App Shortcuts (Shortcuts, Siri,
//   Spotlight, the Action button);
// - targets/ios/widgets/Shared/UndertoneIntents.swift: the intents the widget extension uses too
//   (Dictate, Start meeting, and Stop/Cancel, which as LiveActivityIntents run in the app).
// They are copied into ios/<app>/AppIntents/ at prebuild and added to the app's sources; the
// widget extension compiles its own copy of the shared file from its folder. Their English strings
// (native/AppIntents/en.lproj: Localizable.strings and the App Shortcut phrases in
// AppShortcuts.strings, written by scripts/native-strings.mjs) go into the app's resources.
const fs = require('node:fs')
const path = require('node:path')
const { IOSConfig, withDangerousMod, withInfoPlist, withXcodeProject } = require('expo/config-plugins')

const ROOT = path.join(__dirname, '..')
const FOLDER = 'AppIntents'

/** The Swift files the app compiles for its intents, as [source path, file name]. */
function intentSources() {
  const own = path.join(ROOT, 'native/AppIntents')
  const files = fs.readdirSync(own).filter((name) => name.endsWith('.swift')).sort().map((name) => [path.join(own, name), name])
  files.push([path.join(ROOT, 'targets/ios/widgets/Shared/UndertoneIntents.swift'), 'UndertoneIntents.swift'])
  return files
}

/** The app's string tables, as [source path, path under AppIntents/]. */
function stringTables() {
  const dir = path.join(ROOT, 'native/AppIntents/en.lproj')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((name) => name.endsWith('.strings')).sort().map((name) => [path.join(dir, name), `en.lproj/${name}`])
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = function withUndertoneAppIntents(config) {
  config = withInfoPlist(config, (mod) => {
    // The recording Live Activity (in-app dictation, keyboard sessions).
    mod.modResults.NSSupportsLiveActivities = true
    return mod
  })

  config = withDangerousMod(config, [
    'ios',
    (mod) => {
      const projectName = IOSConfig.XcodeUtils.getProjectName(mod.modRequest.projectRoot)
      const target = path.join(mod.modRequest.platformProjectRoot, projectName, FOLDER)
      fs.mkdirSync(target, { recursive: true })
      for (const [source, name] of intentSources()) {
        const banner = `// Copied from ${path.relative(ROOT, source)} by plugins/withUndertoneAppIntents.js at prebuild.\n`
        fs.writeFileSync(path.join(target, name), banner + fs.readFileSync(source, 'utf8'))
      }
      for (const [source, name] of stringTables()) {
        fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true })
        fs.copyFileSync(source, path.join(target, name))
      }
      return mod
    },
  ])

  return withXcodeProject(config, (mod) => {
    const project = mod.modResults
    const projectName = IOSConfig.XcodeUtils.getProjectName(mod.modRequest.projectRoot)
    for (const [, name] of intentSources()) {
      const filepath = `${projectName}/${FOLDER}/${name}`
      if (!project.hasFile(filepath)) {
        IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName: projectName, project })
      }
    }
    // Inside an .lproj folder, so Xcode copies each table into the bundle's en.lproj.
    for (const [, name] of stringTables()) {
      const filepath = `${projectName}/${FOLDER}/${name}`
      if (!project.hasFile(filepath)) {
        IOSConfig.XcodeUtils.addResourceFileToGroup({ filepath, groupName: projectName, project, isBuildFile: true })
      }
    }
    return mod
  })
}

module.exports.intentSources = intentSources
module.exports.stringTables = stringTables
