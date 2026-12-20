# Privacy Policy — Force YouTube Resolution

**Effective date:** 20 December 2026
**Applies to:** Force YouTube Resolution version 2.1.0 and its Firefox and
Chromium builds.

Force YouTube Resolution is published by Rob1ts as an open-source browser
extension. This policy explains what the extension does with information when
you install and use it.

## Summary

- We do not collect, receive, sell, rent or share your personal data.
- The extension has no server, analytics, telemetry, advertising, accounts or
  tracking.
- The extension makes no network requests of its own and loads no remote code.
- Settings live in your browser's extension storage. If your browser provides
  extension sync, they may sync through your own browser account.

## Information the extension stores

The extension stores the following settings using the browser's extension
storage API (`storage.sync` when available, mirrored to `storage.local`):

- **Force quality toggle:** whether enforcement is on or off.
- **Maximum resolution:** Highest available, or a ceiling from 144p through
  4320p.
- **Strict cap:** whether qualities above the cap should be refused entirely.
- **Skipped videos:** the YouTube video IDs you explicitly skip from the popup.
- **Skipped channels:** the YouTube channel IDs or handles you explicitly skip
  from the popup.

Skipped-video and skipped-channel lists are capped at 200 unique entries each.
Local storage also keeps two internal bookkeeping flags (`syncPending` and
`syncSeeded`) that record whether a failed sync write needs retrying and
whether local settings were already migrated; they are never sent anywhere.
You can remove individual entries on the extension's options page. Removing the
extension clears its local storage; data in browser sync is managed by your
browser account and can be removed through the browser's sync or extension
settings.

## Information the extension reads

On pages matching `*://*.youtube.com/*`, and inside YouTube embed frames, the
extension reads the current video's player metadata needed to do its job:

- the video ID from the page URL,
- the channel ID or handle from the player response or page metadata,
- the player's available quality levels and current playback quality.

This information stays in the page and in extension storage as described
above. It is not transmitted to the developer or anyone else. The extension
also asks the browser's tabs API for open tab URLs so the popup can connect to
a YouTube tab; because no `tabs` permission is requested, non-YouTube URLs are
not available to the extension.

## Diagnostics copying

The popup has a **Copy diagnostics** button. When you click it, the extension
writes a JSON snapshot to your clipboard. The snapshot contains the extension
version, the current time, the current tab type (`youtube`, `other` or `none`),
your sanitized settings, and the sanitized status of the active YouTube tab
(including the current video ID and channel ID if known). Nothing is sent
anywhere; nothing is copied unless you click the button, and you decide where
to paste it. Remove the snapshot's `videoId` and `channelId` fields before
sharing if you do not want to disclose which video or channel you were
watching.

## Permissions

- **`storage`** — saves the settings listed above and syncs them through your
  browser when available.
- **`*://*.youtube.com/*`** — runs the extension on YouTube pages and embed
  frames. The extension does nothing on any other website.

## Data sharing and third parties

We do not share, sell or transfer any data. The extension contains no
third-party analytics, ads or trackers. If you install the extension from
Mozilla Add-ons or the Chrome Web Store, that store processes installation and
update data under its own privacy policy; that is outside our control and we
do not receive personal data from it.

## Children's privacy

The extension is not directed to children and does not knowingly collect
personal information from anyone.

## Changes to this policy

If a future version changes how the extension handles information, this file
will be updated in the repository and the effective date revised. Continued use
after an update means you accept the revised policy.

## Contact

Questions or concerns about this policy can be raised through the repository's
[issue tracker](https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/issues)
or privately through
[GitHub Security Advisories](https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/security/advisories/new)
for security matters. See `SECURITY.md` for the vulnerability reporting process.

Force YouTube Resolution is not affiliated with, endorsed by, or connected to
Google or YouTube. "YouTube" is a trademark of Google LLC.
