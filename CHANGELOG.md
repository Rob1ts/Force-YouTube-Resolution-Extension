# Changelog

All notable changes to this project are documented here. Release artifacts for
each entry are attached to the matching GitHub tag.

## [2.1.0] - 2026-12-20

### Added

- Enforcement now covers YouTube players embedded on other sites. Embed frames
  get their own scoped content-script entry, while ordinary YouTube pages keep a
  single injected world per frame.
- Popup strings and quality labels come from `_locales/en/messages.json`, with
  English fallbacks in code so a missing message can never blank the UI.
- The popup now keeps a persistent port to the content script and receives
  live status pushes instead of polling. It reconnects automatically when the
  port is missing, drops or the tab regains focus/visibility, and can fall back
  to any open YouTube tab when opened as its own page.
- **Strict maximum resolution** option on the new options page. When enabled,
  a video that offers nothing at or below the cap is left alone with status
  `waiting` and reason `strict-cap-unmet`; nothing above the cap is used, and
  any quality previously applied by the extension is released.
- Per-video and per-channel skip controls in the popup. Skipped entries are
  stored as sanitized, de-duplicated lists capped at 200 entries each, reported
  as status `excluded` with reasons `video-excluded` or `channel-excluded`,
  and can be removed on the options page.
- Shared `src/storage.js` helper that reads `storage.sync` first with a
  `storage.local` fallback and one-way first-run seeding, and writes all five
  settings (`enabled`, `maxQuality`, `strictCap`, `disabledChannels`,
  `disabledVideos`) to both areas. A single failed mirror does not lose the
  setting.
- Options page (`options.html`) and the `toggle-force-quality` keyboard command
  (`Alt+Shift+Y`), handled by a shared background script for Chromium and
  Firefox.
- **Copy diagnostics** button in the popup. It copies a sanitized JSON snapshot
  of version, settings and current status, with a textarea/`execCommand`
  clipboard fallback.
- Chrome Web Store preparation: key-free
  `force-youtube-resolution-chromium-2.1.0-cws.zip` upload package, listing
  copy, privacy policy, submission checklist and a 1280 × 800 store screenshot
  generated from the live popup. Nothing is uploaded or published by the build.
- `SECURITY.md` with the vulnerability reporting process, scope and security
  model.
- TypeScript `checkJs` type-checking (`tsconfig.json`, `src/globals.d.ts`,
  `npm run typecheck`) wired into CI and the release workflow.
- Firefox Selenium end-to-end test job in CI with pinned Firefox, Python,
  Selenium and GitHub Actions versions. All workflow actions are pinned by full
  commit SHA, and `web-ext` is pinned to `8.10.0`.
- Deterministic source ZIP (`force-youtube-resolution-2.1.0-source.zip`) added
  to the build output and `SHA256SUMS.txt`, covering the complete corresponding
  source without `node_modules`, `dist`, `.keys` or private key files.
- SPDX (`GPL-3.0-only`) headers across runtime code, scripts, tests, fixtures
  and workflows.

### Fixed

- A player that kept refusing a quality no longer left enforcement permanently
  stopped. Retries now back off (500 ms up to 30 s) and reset on playback events
  instead of exhausting a fixed attempt budget.
- Switching **Force quality** off now returns the player to YouTube's automatic
  quality instead of leaving it pinned at the last forced resolution, if the
  extension had applied a quality.
- When a video offers only levels above the cap and strict mode is off, the
  status reports `above-limit-fallback` and the popup explains that the lowest
  offered quality is being used because every level was above the selected cap.
- The page script tracks whether it actually applied a quality and guards
  `setPlaybackQualityRange` re-entrancy, so synchronous quality-change events
  from a mock or real player cannot recurse or release a quality the extension
  never set.
- The content script, popup and options page all save and react to the same
  settings shape; legacy values from batch 1 are sanitized to defaults on read
  and synced on first run.
- The URL watcher and quality watchdog skip hidden tabs and catch up on
  visibility, and navigation is also detected from media load events.
- The page and background bundles remove their temporary
  `YTMaxQualityCore`/`YTMaxQualityStorage` globals after capturing them,
  leaving nothing on the page's `window`.
- README now documents the actual settings, permissions, keyboard shortcut,
  options page, store preparation and the five release artifacts, and no longer
  claims a single local-only stored value or omits the source ZIP.
- Channel skips now match a channel by its canonical `UC…` id or its `@handle`,
  so an override keeps working when a page exposes only one of the two forms.
- Storage reads distinguish a failed `storage.sync` read from an empty one, seed
  sync from local settings only once, and keep a local pending write when the
  sync mirror fails. The popup and options page warn about a partial save
  instead of claiming everything was stored.
- The page script clears its "quality applied" state when a player disappears,
  a video is excluded, strict mode refuses every level, or the page becomes
  inactive, so a later video cannot inherit stale state.
- CI and release workflows pin exact Node, Python and Firefox versions, add job
  timeouts and concurrency groups, and use GitHub Actions releases that run on
  Node 24.
- Copy fixes ("titles" to "videos", "button below" to "button above"), full
  `strict` TypeScript checking, a shared `src/theme.css` for the duplicated popup
  and options design tokens, and assorted null-check and packaging-test nits.

## [2.0.1] - 2026-12-10

- Hardened the popup, player scan and packaging scripts. Pointer to the
  published AMO listing in the README.

## [2.0.0] - 2026-10-20

- Rewritten enforcement around YouTube's player API in the page's main world,
  with an isolated bridge that validates every value crossing the boundary.
- Deterministic packaging: XPI, unpacked Chromium ZIP, signed CRX3 with
  `SHA256SUMS.txt`.
- Playwright Chromium end-to-end test and Firefox Selenium end-to-end script.

## [1.1.2] - 2026-10-19

- Fixed "sometimes it doesn't force the resolution" in the v1 enforcement path.

## [1.1.1] - 2026-10-16

- Security fixes for quality-key ownership and sender validation.
