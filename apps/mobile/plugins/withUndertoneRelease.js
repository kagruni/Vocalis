// Release builds (apps/mobile/README.md, "Release builds").
//
// Android: the prebuild template signs release builds with the debug key. This plugin gives the
// app an `upload` signing config read from Gradle properties or environment variables, never from
// a committed file:
//
//   UNDERTONE_UPLOAD_STORE_FILE      path to the upload keystore (.jks), outside the repository
//   UNDERTONE_UPLOAD_STORE_PASSWORD
//   UNDERTONE_UPLOAD_KEY_ALIAS
//   UNDERTONE_UPLOAD_KEY_PASSWORD
//
// (as `-PUNDERTONE_UPLOAD_STORE_FILE=…`, in ~/.gradle/gradle.properties, or exported). A release
// task (assembleRelease, bundleRelease) stops with an error when they are missing, so a release
// can never go out signed with the debug key by mistake. Play App Signing re-signs with the app
// signing key Google keeps; this is the upload key.
//
// R8 (minify and resource shrinking) is turned on for release in app.config.ts through
// expo-build-properties, with Undertone's keep rules there.
const { withAppBuildGradle } = require('expo/config-plugins')

const MARKER = '// Undertone release signing (plugins/withUndertoneRelease.js)'

const SIGNING_GRADLE = `
${MARKER}
def undertoneSigning = { String name -> (project.findProperty(name) ?: System.getenv(name))?.toString() }
def undertoneUploadStore = undertoneSigning('UNDERTONE_UPLOAD_STORE_FILE')
android {
    signingConfigs {
        upload {
            if (undertoneUploadStore) {
                storeFile file(undertoneUploadStore)
                storePassword undertoneSigning('UNDERTONE_UPLOAD_STORE_PASSWORD')
                keyAlias undertoneSigning('UNDERTONE_UPLOAD_KEY_ALIAS')
                keyPassword undertoneSigning('UNDERTONE_UPLOAD_KEY_PASSWORD')
            }
        }
    }
    buildTypes {
        release {
            signingConfig undertoneUploadStore ? signingConfigs.upload : signingConfigs.debug
        }
    }
}
gradle.taskGraph.whenReady { graph ->
    def releasing = graph.allTasks.any { it.project == project && it.name ==~ /(assemble|bundle|package)Release/ }
    if (releasing && !undertoneUploadStore) {
        throw new GradleException('Release builds need the upload key: set UNDERTONE_UPLOAD_STORE_FILE, UNDERTONE_UPLOAD_STORE_PASSWORD, UNDERTONE_UPLOAD_KEY_ALIAS and UNDERTONE_UPLOAD_KEY_PASSWORD (Gradle properties or environment). See apps/mobile/README.md.')
    }
}
`

/** Appends the signing block to app/build.gradle once. Pure, for tests. */
function applyReleaseSigning(contents) {
  if (contents.includes(MARKER)) return contents
  return contents.trimEnd() + '\n' + SIGNING_GRADLE
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
function withUndertoneRelease(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') throw new Error('withUndertoneRelease expects a Groovy app/build.gradle')
    mod.modResults.contents = applyReleaseSigning(mod.modResults.contents)
    return mod
  })
}

module.exports = withUndertoneRelease
module.exports.applyReleaseSigning = applyReleaseSigning
