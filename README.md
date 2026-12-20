<div align="center">
  <img src="docs/logo.png" width="104" height="104" alt="Force YouTube Resolution logo">
  <h1>Force YouTube Resolution</h1>
  <p>Keep YouTube at the resolution you choose — even when YouTube changes it.</p>
</div>

<div align="center">

[![Firefox Add-on](https://img.shields.io/amo/v/force-youtube-resolution?label=Firefox%20Add-on&logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/en-US/firefox/addon/force-youtube-resolution/)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-EA4335?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Firefox MV3](https://img.shields.io/badge/Firefox-Manifest%20V3-FF7139?logo=firefoxbrowser&logoColor=white)](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/manifest_version)
[![License: GPL v3](https://img.shields.io/badge/License-GPL%20v3-blue.svg)](LICENSE)
[![No dependencies](https://img.shields.io/badge/runtime%20dependencies-none-success)](https://github.com/Rob1ts/Force-YouTube-Resolution-Extension)

</div>

---

<div align="center">
  <img src="docs/screenshot-popup.png" width="380" alt="The Force YouTube Resolution popup showing an active 1080p cap">
</div>

## Why this exists

YouTube's adaptive bitrate chooses a resolution from your connection, screen,
codec support and current network conditions. The same video can start at 720p
one time and 2160p the next. Choosing a quality from YouTube's gear menu is not
reliable either: a new video, a buffer underrun, an ad or the adaptive bitrate
itself can change it back.

**Force YouTube Resolution keeps re-applying your chosen maximum resolution.**

## What it does

- **Sets a maximum, not a random target.** Choose *Highest available*, or cap
  playback at 144p, 240p, 360p, 480p, 720p, 1080p, 1440p, 2160p, 2880p or
  4320p.
- **Never exceeds your cap.** Ask for 1080p and YouTube will use 1080p when it
  is offered. If it is not, the extension picks the best lower quality instead
  of silently going higher. Only when a video offers *nothing* at or below the
  cap does it play the lowest quality offered (and the popup says so), unless
  **Strict maximum resolution** is turned on in the options page. With strict
  cap on, such a video is left alone instead of playing above your limit.
- **Skip one video or a channel.** The popup can pause forcing for the current
  video or channel and restore it with another click. Skipped entries are
  managed and removed on the options page.
- **Re-applies the target when it drifts.** The extension watches the player and
  restores the selected quality after manual changes, source changes, SPA
  navigation and YouTube's own adaptive switches. If the player keeps refusing,
  retries slow down instead of stopping, so a transient stall recovers on its
  own.
- **Does not fight ads.** Enforcement pauses while an ad is playing and resumes
  with your chosen quality when the video returns.
- **Shows what is actually happening.** The popup receives live status over a
  persistent port instead of polling. It reports the active resolution,
  available qualities, fallback decisions, whether the player is ready and why
  forcing is paused.
- **Copies sanitized diagnostics.** A button in the popup copies a small JSON
  snapshot (version, settings, current status) to the clipboard for bug reports.
  Nothing is sent anywhere unless you paste it yourself.
- **Works across YouTube.** Watch pages, Shorts, live streams and
  `youtube.com/embed` pages are supported without a page reload, including
  players embedded on other sites.
- **Settings follow you.** `enabled`, `maxQuality`, `strictCap`,
  `disabledChannels` and `disabledVideos` are saved through
  `browser.storage.sync` when available and mirrored to `storage.local` as a
  fallback, so settings survive reinstalls and can sync between browsers.
- **Keyboard shortcut.** `Alt+Shift+Y` toggles Force quality on or off from any
  YouTube tab.

The popup has the on/off switch, the maximum-resolution selector, skip buttons
for the current video and channel, an **Options** link and **Copy diagnostics**.
Settings are saved automatically. The options page holds the strict-cap switch
and the lists of skipped videos and channels.

### Status meanings

| Status | Meaning |
| --- | --- |
| **Active** | Your target quality is playing. |
| **Active · fallback** | Your exact cap is unavailable; the best lower quality is playing (or, when nothing is at or below the cap and strict mode is off, the lowest offered quality is used and the popup explains that every level was above the cap). |
| **Strict cap not met** | Strict maximum resolution is on and the video offers nothing at or below your cap. Playback is left alone; nothing above the cap is forced. |
| **Waiting for player** | The YouTube player is still loading, the video has not started, or quality metadata is not ready yet. |
| **Ad playing** | Enforcement is paused until the ad finishes. |
| **Video skipped / Channel skipped** | You paused forcing for this video or channel. Use the popup button to force it again, or remove the entry on the options page. |
| **No video detected** | The current tab is not a supported YouTube video page. |
| **Extension paused** | The toggle is off and YouTube controls quality normally. |
| **Reload this page** | The extension was installed or updated after this tab loaded. |

## Install

### Firefox

**Install the signed build from Mozilla Add-ons:**

[**Force YouTube Resolution on addons.mozilla.org**](https://addons.mozilla.org/en-US/firefox/addon/force-youtube-resolution/)

1. Open the AMO listing.
2. Click **Add to Firefox** and confirm the install.
3. Open a YouTube video and use the toolbar popup.

Mozilla signs and distributes the AMO build, so it installs permanently and
updates automatically. Requires Firefox **128 or newer**.

#### Temporary testing builds

The XPI attached to GitHub releases is **unsigned**. To test a build without
signing it:

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on**.
3. Select `force-youtube-resolution-firefox-2.1.0.xpi`.
4. Open a YouTube video. Firefox removes temporary add-ons when it restarts.

Use the [AMO listing](https://addons.mozilla.org/en-US/firefox/addon/force-youtube-resolution/)
for permanent installation.

### Chromium / Chrome / Edge / Brave / Opera / Vivaldi

Download the latest Chromium package from the
[**Releases page**](https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/releases/latest).
The unpacked ZIP is the most reliable local installation method:

1. Download and unzip `force-youtube-resolution-chromium-2.1.0.zip`.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the unzipped folder.
5. Open a YouTube video and use the toolbar popup.

You can also drag the `.crx` onto the extensions page. Branded Chrome may reject
CRX files distributed outside the Chrome Web Store with
`CRX_REQUIRED_PROOF_MISSING`; that is a browser policy, not a package error. Use
the unpacked ZIP or install from the Chrome Web Store for a store installation.

Requires Chromium **111 or newer** because the player bridge uses
`world: "MAIN"` content scripts.

### Release downloads

| Download | Use |
| --- | --- |
| `force-youtube-resolution-firefox-2.1.0.xpi` | Firefox 128+ (unsigned; use AMO instead) |
| `force-youtube-resolution-chromium-2.1.0.crx` | Chromium 111+ |
| `force-youtube-resolution-chromium-2.1.0.zip` | Chromium unpacked build (keeps a stable local extension ID) |
| `force-youtube-resolution-chromium-2.1.0-cws.zip` | Chrome Web Store upload package (manifest `key` field removed) |
| `force-youtube-resolution-2.1.0-source.zip` | Complete corresponding source |

`SHA256SUMS.txt` covers all five artifacts.

### Upgrading from v1.x

Version 2 keeps the Firefox add-on ID (`force-youtube-resolution@local`), so the
AMO build updates the existing Firefox add-on in place and preserves its
settings. Firefox normally applies this update automatically.

The Chromium extension ID has changed from
`imgigdnmkglkofpdomceeenaalemkjdk` to
`donpidbdhgonhfbjfjpochojflkbjflf` (the published store ID). Remove the old
Chromium extension before loading v2; Chromium settings start fresh because
storage is scoped to the extension ID. The unpacked local build uses a
different key-derived ID; that is expected.

## Use

1. Open a YouTube watch, Shorts, live or embed page.
2. Click the extension icon.
3. Choose a maximum resolution. **Highest available** uses the best quality the
   video offers.
4. Use **Skip this video** or **Skip this channel** to pause forcing for the
   current page; click **Force this video/channel** again to resume.
5. Switch **Force quality** off, or press `Alt+Shift+Y`, whenever you want
   YouTube to control playback again. Turning it off hands the player back to
   YouTube's own automatic quality instead of leaving it pinned at the forced
   resolution.
6. Open **Options** to turn on **Strict maximum resolution** or remove skipped
   videos and channels.
7. Use **Copy diagnostics** if you need to report a problem; it copies
   sanitized JSON for the current tab.

The setting applies as soon as the popup reports that the extension is active.
Reload a YouTube tab after installing or updating the extension if it shows
**Reload this page**. Release notes live in [CHANGELOG.md](CHANGELOG.md).

## Privacy and permissions

- **`storage`** stores five settings: `enabled`, `maxQuality`, `strictCap`,
  `disabledChannels` and `disabledVideos`. They are read from `storage.sync`
  first when the browser provides it and mirrored to `storage.local` as a
  fallback. The local copy also keeps two internal bookkeeping flags
  (`syncPending`, `syncSeeded`) that retry a failed sync mirror and prevent
  cleared sync data from being re-seeded. Skipped lists are validated,
  de-duplicated and capped at 200 entries each. Channel overrides match both
  canonical channel IDs and handles.
- **`*://*.youtube.com/*`** is the only host permission. The extension does
  nothing on other sites.
- No analytics, telemetry, tracking, accounts, network requests or remote code.
- No `eval`, `new Function`, inline scripts, `innerHTML` or `document.write` in
  runtime code.
- Messages from the page are untrusted. Quality identifiers, video IDs, channel
  IDs/handles, state names and heights are validated against fixed allowlists,
  and the popup renders values with `textContent`.
- **Copy diagnostics** only reads the current tab's sanitized status into a
  clipboard snapshot when you click the button; nothing is transmitted.
- The Chromium signing key is not part of this repository. Only its public key is
  embedded in the packaged manifest. The Chrome Web Store upload ZIP removes
  even that public `key` field because the store assigns its own extension ID.

The extension calls YouTube's player API directly. It does not bypass DRM,
regional restrictions, ads, or the availability limits imposed by YouTube.

## How it works

YouTube attaches its player methods to the `#movie_player` element as own
properties. Those properties exist only in the page's JavaScript world, so an
ordinary isolated content script cannot see them. This extension therefore uses
two layers:

- `src/page.js` runs in the **page world** with `world: "MAIN"` and talks to the
  real player through `getAvailableQualityLevels`, `setPlaybackQualityRange` and
  `setPlaybackQuality`.
- `src/content.js` runs in the isolated extension world, validates messages,
  owns settings and bridges them to the page script. The popup connects to it
  through a named port (`ytmq-popup`): status is pushed instead of polled, and
  the popup reconnects automatically if the port drops or the tab regains
  focus.
- `src/storage.js` is a small shared UMD helper used by the content script,
  popup, options page and background shortcut handler so every entry point
  reads and writes the same five settings through `storage.sync` and
  `storage.local`, with local-only bookkeeping flags for retrying a failed
  sync mirror.
- `src/background.js` listens for the `toggle-force-quality` command and
  toggles the stored `enabled` value; every open page picks the change up
  through `storage.onChanged`.

A one-second watchdog checks the actual player quality and reasserts the target
only when it differs. It skips ads, restores the target after ads, and reacts to
player replacement and YouTube SPA navigation. If the player is left alone
(disabled, strict cap unmet, skipped video/channel), the extension remembers
whether it applied a quality and releases the player only when needed.

The maximum resolution is always a ceiling. The selection algorithm sorts the
levels the video actually offers, chooses the highest level at or below the
cap, and reports when the requested level was unavailable. In strict mode it
selects nothing when every offered level is above the cap.

## Chrome Web Store preparation

Local preparation for a Chrome Web Store listing lives in
[`docs/chrome-web-store/`](docs/chrome-web-store/):

- [`listing.md`](docs/chrome-web-store/listing.md) — store text, permission
  justifications and privacy-practices answers.
- [`privacy-policy.md`](docs/chrome-web-store/privacy-policy.md) — standalone
  privacy policy suitable for a public URL.
- [`submission-checklist.md`](docs/chrome-web-store/submission-checklist.md) —
  manual dashboard steps and verification checklist.
- `docs/chrome-web-store/screenshot-1280x800.png` — store-sized screenshot
  generated from the real popup.

These files do not publish anything. Submitting to the store is a manual step
for the maintainer in the Chrome Web Store Developer Dashboard, using
`dist/force-youtube-resolution-chromium-2.1.0-cws.zip`. No store submission or
GitHub release has been made from this working tree.

## Security

See [SECURITY.md](SECURITY.md) for the reporting process, scope and security
model.

## Build from source

Requirements:

- Node.js 20.12 or newer
- npm
- Chromium/Chrome for the Playwright test and screenshot generation
- Python 3.10+ and Selenium for the optional Firefox test

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:e2e
```

`npm run typecheck` runs TypeScript's `checkJs` type-checking over the runtime
scripts using `tsconfig.json` and `src/globals.d.ts`. `npm run build` creates
unpacked builds in `dist/chromium` and `dist/firefox`, plus versioned keyed XPI,
ZIP, key-free CWS ZIP, CRX, source ZIP and `SHA256SUMS.txt` files. `npm test`
runs the unit, packaging, signature and security checks. `npm run test:e2e`
runs the Chromium Playwright test against a mock YouTube player.
`npm run docs:screenshot` regenerates the README popup image and the 1280 × 800
store screenshot from the real popup markup and controller.

The Firefox end-to-end test is a separate Selenium script, also run in CI:

```bash
pip install selenium==4.55.0
python test/firefox-e2e.py
```

It serves the mock player through `www.youtube.com` using Firefox's
`network.dns.localDomains` preference, so the production manifest, host checks,
content-script bridge and MAIN-world injection are exercised without contacting
YouTube. Selenium Manager can provide geckodriver automatically.

## Troubleshooting

- **Chrome says the CRX is not from the Web Store.** Use the unpacked ZIP or
  install/publish through the Chrome Web Store. The store upload package is
  `force-youtube-resolution-chromium-2.1.0-cws.zip`.
- **Firefox refuses the GitHub XPI permanently.** That build is unsigned. Install
  the signed version from the
  [AMO listing](https://addons.mozilla.org/en-US/firefox/addon/force-youtube-resolution/).
- **AMO reports an add-on ID mismatch.** Check that you uploaded the XPI from
  this project, not a build of another extension. The Force YouTube Resolution
  ID is `force-youtube-resolution@local` and must match the AMO listing being
  updated. A listing showing `resize-yt-to-window-size@local` belongs to a
  different add-on.
- **The requested resolution is not used.** The source may not offer it, or
  DRM, device limits or the network may restrict it. The popup's **fallback**
  status and **Available** row show what the player actually offers.
- **Status says Strict cap not met.** Strict maximum resolution is on and every
  level this video offers is above your cap. Lower the cap, turn strict mode
  off to use the lowest offered quality, or force this video from the popup.
- **Status says Video skipped or Channel skipped.** You paused forcing for this
  video or channel. Click the button in the popup to resume, or remove the
  entry on the options page.
- **The popup says Reload this page.** Reload the YouTube tab after installing
  or updating the extension.
- **The switch is off.** Turn on **Force quality** in the popup or press
  `Alt+Shift+Y`.

## License

Copyright (C) 2026 Rob1ts.

This project is free software licensed under the
[GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`). You may
redistribute it and/or modify it under the terms of that license. There is no
warranty, to the extent permitted by law.

Not affiliated with, endorsed by, or connected to Google or YouTube. "YouTube"
is a trademark of Google LLC.
