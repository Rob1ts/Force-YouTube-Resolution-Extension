# Chrome Web Store listing draft

This folder contains the local, untracked-by-store preparation for a Chrome Web
Store submission of Force YouTube Resolution `2.1.0`. Nothing here has been
uploaded, submitted or published.

## Store listing fields

| Field | Value |
| --- | --- |
| Extension name (75 character limit) | `Force YouTube Resolution` |
| Short description (132 character limit) | `Keep YouTube at your chosen maximum resolution, with skip buttons for videos and channels, on watch pages and embeds.` |
| Category | Productivity / Tools (choose the closest category shown in the Developer Dashboard) |
| Primary language | English (`en`) |
| Pricing | Free; no in-app purchases, subscriptions or ads |
| Developer | Rob1ts |
| Homepage URL | https://github.com/Rob1ts/Force-YouTube-Resolution-Extension |
| Support URL | https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/issues |
| Privacy policy URL | https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/blob/main/docs/chrome-web-store/privacy-policy.md |
| Store icon | `src/icons/icon128.png` (128 × 128) |
| Screenshot | `docs/chrome-web-store/screenshot-1280x800.png` (1280 × 800) |

`docs/screenshot-popup.png` is 720 × 894 and is used only by the README. It is
not one of the Chrome Web Store screenshot sizes (1280 × 800 or 640 × 400).

## Single purpose statement

Force YouTube video playback to stay at or below the maximum quality the user
selects, with optional per-video and per-channel skips.

## Detailed description

**Force YouTube Resolution keeps YouTube at the maximum resolution you choose,
even when YouTube tries to change it.**

YouTube's adaptive bitrate picks a resolution from your connection, screen,
codec support and current network conditions. The same video can start at 720p
one time and 2160p the next, and choosing a quality from the gear menu does not
stay put after a new video, a buffer underrun, an ad or an adaptive switch.

This extension re-applies your chosen maximum resolution whenever the player
drifts away from it.

- **Choose a ceiling, not a random target.** Highest available, or cap at
  144p, 240p, 360p, 480p, 720p, 1080p, 1440p, 2160p, 2880p or 4320p.
- **Never exceeds your cap.** If the exact level is not offered, the closest
  lower quality is used. If a video offers only qualities above the cap, the
  lowest offered quality is used and the popup explains why.
- **Strict cap option.** Prefer to leave playback alone instead of falling back
  below the cap? Turn on Strict maximum resolution in the options page.
- **Per-video and per-channel skips.** Pause forcing for the current video or
  channel from the popup. Manage or remove skipped entries on the options page.
- **Ads are left alone.** Enforcement pauses while an ad plays and restores your
  quality when the video returns.
- **Works across YouTube.** Watch pages, Shorts, live streams and
  `youtube.com/embed` players, including players embedded on other sites.
- **Live status popup.** See the current quality, the quality actually offered,
  fallback decisions and the reason when the extension is waiting or paused.
- **Synced settings and keyboard shortcut.** Settings sync through your
  browser when available with a local copy as fallback. `Alt+Shift+Y` toggles
  Force quality on or off.
- **Copy diagnostics.** The popup can copy a sanitized JSON snapshot for bug
  reports. It includes no browsing history or page content beyond the current
  YouTube video or channel ID.

## Permissions justification

| Requested item | Justification for the Developer Dashboard |
| --- | --- |
| `storage` | Stores the user's selected maximum quality, strict-cap preference, enabled toggle and per-video/per-channel skip lists. Settings are synced when the browser provides storage sync and mirrored to local storage as a fallback. |
| Host permission `*://*.youtube.com/*` | Runs the content script and page-world player bridge on YouTube pages and YouTube embed frames so the extension can read available quality levels and re-apply the user's maximum resolution. The extension does nothing on any other host. |

Not requested: `tabs`, `activeTab`, `scripting`, `webRequest`, `history`,
`cookies` or broad host permissions. The extension reads the URL of a tab
through the browser's tabs API only to find an open YouTube tab; it cannot see
URLs on other sites.

## Remote code

The extension does not use remote code. All JavaScript is packaged inside the
extension, there is no `eval` or `new Function`, and no script, stylesheet or
WASM is loaded from the network.

## Privacy practices tab answers

- **Single purpose:** use the statement above.
- **Data collection:** The extension does not transmit personal data, usage
  data or page content to the developer or any third party. It stores settings
  and the skip-list entries the user explicitly creates in browser extension
  storage. If the browser syncs extension storage, those values move only
  through the user's own browser sync account. Disclose this local storage
  accurately in the data-usage section of the dashboard; the Chrome Web Store
  definition of collection can include data handled off the page, so do not
  claim "collects nothing" without describing the stored skip lists.
- **Sale, transfer or sharing:** No. Data is never sold, transferred to third
  parties, used for advertising, or used for purposes unrelated to the single
  purpose.
- **Certification:** Certify that the extension does not use remote code and
  complies with the Developer Program Policies and Limited Use requirements.

## Assets and package to upload

- Upload package: `dist/force-youtube-resolution-chromium-2.1.0-cws.zip`.
  This archive is byte-identical to the unpacked Chromium build except that the
  manifest's `key` field is removed, because the Chrome Web Store assigns its
  own extension ID and rejects uploads that contain a `key`.
- Do **not** upload `force-youtube-resolution-chromium-2.1.0.crx`,
  `force-youtube-resolution-chromium-2.1.0.zip` or the source ZIP as the store
  package. They are for local installation, releases and source distribution.
- Store screenshot: `docs/chrome-web-store/screenshot-1280x800.png`.
- Optional assets (not yet generated): 440 × 280 small promo tile, 1400 × 560
  marquee image and a YouTube demo video.

## Release notes for version 2.1.0

- Live popup status delivered over a persistent port instead of polling, with
  automatic reconnect.
- Strict maximum resolution option for videos whose offered levels are all
  above the chosen cap.
- Per-video and per-channel skip controls in the popup and an options page to
  manage skipped entries.
- Settings synced across browsers with a local fallback copy.
- `Alt+Shift+Y` keyboard shortcut to toggle Force quality.
- Copy diagnostics button for sanitized bug-report snapshots.
- Embedded YouTube players on other sites are now supported.
