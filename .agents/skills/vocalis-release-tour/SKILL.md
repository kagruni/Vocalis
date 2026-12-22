---
name: vocalis-release-tour
description: Prepare or refresh the Vocalis desktop What’s New popup, animated feature demos, and matching updater notes when planning or cutting a desktop release.
---

# Vocalis desktop announcements

Use the current Vocalis checkout. Read `docs/releasing.md` and inspect the release candidate before writing copy. Preparing the announcement does not authorize publishing, pushing, merging, moving channels, or changing the release version.

## Find what users will actually get

- Read the version from `apps/desktop/package.json`. Verify stable and beta independently. The public installer link in `site/public/index.html` points into `mac-updates/installers/`. From the same base read `mac-updates/{stable,beta}/latest-mac.yml` and use the top-level version. A tag alone does not establish what is live.
- Check `git status -sb`. Released versions are recorded as `desktop-v<version>` tags in the private release repository, whose messages name the commit built here. Compare the target to those commits for each audience. Inspect desktop and desktop-used core changes, including staged and unstaged work for a local preview. Before shipping, compare the actual candidate commit. Flag features that are still on other branches or only in the working tree. Verify any settings labels and claims against the candidate code.
- Pick a few meaningful user actions. Lead with the most useful change. State differences between beta and stable in the handoff so returning beta users are accounted for. A promotion of the same version reuses the already built tour. For maintenance releases with nothing worth demonstrating, leave the prior version gate untouched and draft text notes only.

## Prepare the tour

- Edit `apps/desktop/src/renderer/hub/whatsNew/`. Set `TOUR_VERSION` in `release.ts` to the intended desktop version. If the bump is pending, label it a proposal and recheck before release. In `WhatsNew.tsx` replace the slide list and demos for that version. Remove obsolete demo markup, styles and keyframes from `whatsNew.css`.
- Give each slide a short benefit, one concrete action, and a brief offline demonstration. Use sample data and local SVG or CSS. Keep the final frame intelligible with reduced motion. Do not record user content, operate real controls, or fetch remote markup. Preserve skip, replay, Escape, keyboard navigation and the one-time per-profile behavior.
- Draft concise plain Markdown for the release workflow's optional notes input from the same verified changes. The workflow notes and bundled post-update tour are separate.
- Run `npm run typecheck -w apps/desktop`, `npm test -w apps/desktop`, `npm run build -w apps/desktop` and `git diff --check`. Preview through Settings → General → Updates → Preview tour in development. On a matching build with isolated VOCALIS_USER_DATA, check an existing profile, repeat launch, first-run setup, a quiet restart followed by opening the hub, Settings replay, and the narrowest hub size. Never clear a real profile to test this.
- Report the base versions, candidate, highlights, notes, verification, omitted changes and outstanding checks. Separate simulated updates from a verified installed upgrade.
