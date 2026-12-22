# Releasing

Every change ships the same way: **build it in a pull request, merge it into `main`, then run a
release**. CI only checks; nothing is published until a maintainer starts a release by hand.

The two release workflows are not in this repository. They hold the signing certificate, the Apple
keys and the storage keys, so they live in a private one, check out `main` from here and run the
scripts in `apps/desktop/scripts/release/`. Everything that ends up in the app is built from this
repository. Forks can run the same scripts with their own keys (see "Release environment").

| Workflow | When | What it does |
|---|---|---|
| `CI` (`ci.yml`) | every pull request, and every push to `main` | typecheck and unit tests, the desktop smoke test in Electron, and (when desktop files change) the macOS app build with the Swift helper |
| `Release / Desktop (macOS)` (private) | by hand | builds, signs and notarizes the Mac app for Apple silicon and Intel, checks it, uploads it to the update bucket and points a channel at it |
| `Desktop updates (channels)` (private) | by hand | promotes a release from beta to stable, rolls a channel back, or sets a minimum version |

CI and release jobs use GitHub-hosted `ubuntu-24.04` and `macos-15` runners. The `CI passed`
job is the one check to require in branch protection.

## The desktop app

### How installed copies update

The app checks its channel's feed 30 seconds after it starts and every 4 hours after that, and
downloads a newer version in the background. Then:

- an **Update to x.y.z** button appears at the foot of the sidebar, and **Restart to Update** in
  the menu-bar menu; one click restarts into the new version;
- with **Install updates automatically** on (the default), it also restarts by itself once the
  computer has been idle for 10 minutes;
- otherwise the update goes in the next time Vocalis quits.

**Nothing restarts the app during a meeting or a dictation**, not even a click on Update: it
says "Updates after the meeting" and restarts when the recording ends. An automatic restart comes
back quietly in the menu bar; a clicked one reopens the window.

Settings → General → Updates shows the version and the status, has **Check now**, the
automatic-install switch and the **release channel** (Stable or Beta). The code is in
`apps/desktop/src/main/updates/` (`updatePolicy.ts` holds the rules, `updateService.ts` the
state machine, `electronUpdates.ts` the Electron side) and is covered by
`apps/desktop/tests/updates.test.ts`.

macOS only lets an app replace itself from the Applications folder, so a copy started from
anywhere else (Downloads, the mounted dmg) offers to move itself there on launch.

### The bucket

Builds live in the S3-compatible object-storage bucket (Contabo), in a folder the public can read:

```text
mac-updates/
  releases/<version>/        every file of a release; never changed once uploaded
    Vocalis-<version>-arm64.zip (+ .blockmap)   what Apple silicon copies download to update
    Vocalis-<version>-x64.zip   (+ .blockmap)   what Intel copies download
    Vocalis-<version>-arm64.dmg, …-x64.dmg      first installs
    latest-mac.yml                              the release's own feed
  beta/latest-mac.yml         what beta copies read
  stable/latest-mac.yml       what everyone else reads
  stable/policy.json          optional {"minimumVersion": "x.y.z"}
  installers/Vocalis-latest-arm64.dmg, Vocalis-latest-x64.dmg   for the website's download links
```

A channel's `latest-mac.yml` points at `../releases/<version>/…`, so moving a channel is one small
file and every release stays as it was uploaded. The app has the stable address baked in
(`<VOCALIS_UPDATE_BASE_URL>/mac-updates/stable`); the beta feed is the folder next to it. The
blockmaps let an update download only the parts that changed since the installed version.

### Preparing the desktop What’s New tour

Before the version PR, use the repository skill [`$vocalis-release-tour`](../.agents/skills/vocalis-release-tour/SKILL.md).
Compare the candidate with the
versions served by both channels. Choose a few user-visible changes, then update the slides and
offline demos in `apps/desktop/src/renderer/hub/whatsNew/`. Set `TOUR_VERSION` in `release.ts` to
the new package version. Skip that change for a release without a tour. The workflow’s optional
Markdown notes are separate from the bundled demos.

In development, open Settings → General → Updates → Preview tour. On the matching beta, check that
an existing profile sees the tour once when the hub opens, a quiet restart stays quiet, and a
clean install goes straight to setup. Check Replay tour in Settings. Promotion to stable reuses
the same build and does not repeat the tour for beta users who saw it.

### Shipping a version

1. In a pull request, raise the version:
   `npm version patch -w apps/desktop --no-git-tag-version` (or `minor`, `major`, or an exact
   version). Merge it.
2. Run **Release / Desktop (macOS)** with channel **beta** and, optionally, release notes
   (shown in the app). It refuses a version that was already released, builds both architectures
   with an architecture-matched helper, signs them with the Developer ID, notarizes and staples the apps and the dmgs,
   runs `scripts/release/verify-mac.sh`, uploads the release and points beta at it,
   and records the version and commit as a `desktop-v<version>` tag in the private repository. Tick
   **dry run** to do all of it except publishing and tagging.
3. On a Mac set to the Beta channel, check the update arrives and works.
4. Run **Desktop updates** with `promote`, the version, channel **stable**. Everyone gets it, and
   the website's `installers/` dmgs now are this version.

The same steps work from a Mac without CI: `npm run dist:mac`, `scripts/release/notarize-dmg.sh`,
`scripts/release/verify-mac.sh`, then `node scripts/release/mac-updates.mjs publish --channel beta`
(all from `apps/desktop`, with the variables below set and the AWS CLI installed).

## Release environment

Set these on the `production` environment of the repository that runs the release. The
update bucket must allow public reads because installed apps download from it without credentials.

| Name | Kind | What |
|---|---|---|
| `VOCALIS_UPDATE_BASE_URL` | variable | Public bucket address, baked into the app |
| `VOCALIS_S3_ENDPOINT` | variable | S3-compatible endpoint |
| `VOCALIS_S3_BUCKET` | variable | Bucket name |
| `VOCALIS_S3_REGION` | variable | Storage region, passed to `AWS_REGION` |
| `VOCALIS_S3_ACCESS_KEY_ID`, `VOCALIS_S3_SECRET_ACCESS_KEY` | secrets | Write access to the update bucket |
| `MAC_CERTIFICATE_P12_BASE64`, `MAC_CERTIFICATE_PASSWORD` | secrets | Developer ID Application certificate and password |
| `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | secrets | App Store Connect API key for notarization |

For a local release, map the repository names to the tools' environment names. Set
`MAC_CERTIFICATE_P12_BASE64` as `CSC_LINK`, `MAC_CERTIFICATE_PASSWORD` as `CSC_KEY_PASSWORD`,
and `VOCALIS_S3_REGION` as `AWS_REGION`. Set the S3 access key and secret as
`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Write `APPLE_API_KEY_P8` to a `.p8` file and set
`APPLE_API_KEY` to that file's path, alongside `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.

### When something goes wrong

- **Bad release on stable:** run **Desktop updates** with `rollback`, the last good version,
  channel stable. New installs and copies that have not updated yet get the good one; copies that
  already updated stay on the bad one until a fixed, higher version ships, so the fix is always a
  new version.
- **An old version must stop being used** (a provider shuts down an API it depends on): run
  `set-minimum` with the first version that works. Older copies show a "no longer supported"
  banner and restart into the update after a minute of idle time, whatever the automatic-install
  setting says. `clear-minimum` takes it back.
- `status` shows what each channel serves.

### Rules that keep updates working

- **Never change the signing identity, `appId` (`io.vocalis.desktop`) or the product name.** macOS
  ties the permissions (microphone, Accessibility, Input Monitoring, Screen Recording) and the
  Keychain entry that encrypts saved API keys to them; a change makes everyone grant permissions
  again and re-enter their keys.
- **Settings and the database only migrate forwards.** That is why a rollback never downgrades
  installed copies.
- **The first release people install must already contain the updater**; copies from before it
  have to be replaced by hand once.
