# Chrome Web Store submission checklist

Status: **local preparation only.** No artifact in this repository has been
uploaded, submitted, published, tagged or pushed. Complete the manual steps
below from the maintainer's Chrome Web Store Developer Dashboard when you
decide to publish.

## 1. Before touching the dashboard

- [ ] Confirm the version in `package.json` (`2.1.0`) and add the release
      notes in `CHANGELOG.md` and `docs/chrome-web-store/listing.md` are
      accurate.
- [ ] Install dependencies from the lockfile only: `npm ci`.
- [ ] Type-check, build and test from a clean tree:

      npm run typecheck
      npm run build
      npm test
      npm run test:e2e
      npx --yes web-ext@10.10.0 lint --source-dir dist/firefox

      `python test/firefox-e2e.py` should also pass with Firefox 128+ and
      Selenium installed; CI runs it on every push/PR.
- [ ] Verify checksums: `cd dist && sha256sum -c SHA256SUMS.txt` (Linux/macOS)
      or the PowerShell equivalent in `SECURITY.md`.
- [ ] Confirm no signing material or build directories were added to git:
      `.keys/`, `dist/`, `node_modules/`, `test-results/`, `*.pem`, `*.key`
      must remain ignored and absent from the source ZIP.
- [ ] Confirm the source ZIP (`dist/force-youtube-resolution-2.1.0-source.zip`)
      contains `LICENSE`, `SECURITY.md`, `README.md`, `CHANGELOG.md`, `src/`,
      `scripts/`, `test/`, workflows and the Chrome Web Store docs, and no
      `node_modules`, `dist`, `.keys` or private keys.
- [ ] Verify `dist/force-youtube-resolution-chromium-2.1.0-cws.zip` exists and
      its `manifest.json` has **no `key` field**. The `-cws.zip` variant is the
      only package to upload; the unpacked `chromium-2.1.0.zip` keeps its key
      for a stable local extension ID, and the store rejects uploads whose
      manifest contains `key`.
- [ ] Confirm `manifest.json` still requests only `storage` and
      `*://*.youtube.com/*`, has `options_ui` (`options.html`), the
      `toggle-force-quality` command and the four content-script entries
      (general/embed pairs, one `MAIN` world per pair). `npm test` checks all
      of this.
- [ ] Verify the store screenshot `docs/chrome-web-store/screenshot-1280x800.png`
      is exactly 1280 × 800 (regenerate with `npm run docs:screenshot` if the
      popup UI changed). Note `docs/screenshot-popup.png` is 720 × 894 and is
      **not** a valid Chrome Web Store screenshot size.
- [ ] Confirm `src/icons/icon128.png` is the 128 × 128 store icon.

## 2. Dashboard — Package tab

- [ ] Open the existing Force YouTube Resolution item (published extension ID
      `donpidbdhgonhfbjfjpochojflkbjflf`) or create a new item if necessary.
- [ ] Upload `dist/force-youtube-resolution-chromium-2.1.0-cws.zip`.
- [ ] Confirm the dashboard shows version `2.1.0` and no manifest errors.
- [ ] Do not upload the CRX or the source ZIP. Do not paste or upload
      `CHROMIUM_PRIVATE_KEY` anywhere.

## 3. Dashboard — Store listing tab

- [ ] Copy the name, short description, detailed description, category and
      language from `docs/chrome-web-store/listing.md`.
- [ ] Check the short description is still within 132 characters.
- [ ] Set the store icon from `src/icons/icon128.png`.
- [ ] Upload at least one screenshot: `docs/chrome-web-store/screenshot-1280x800.png`.
      Optionally add up to four more 1280 × 800 or 640 × 400 screenshots and
      the optional 440 × 280 small promo tile / 1400 × 560 marquee image.
- [ ] Set Homepage, Support and Privacy policy URLs from the listing table.
      The privacy policy URL must be publicly reachable **before** submission
      (commit and push `docs/chrome-web-store/privacy-policy.md` to the public
      repository, or host the same text elsewhere and use that URL).
- [ ] Confirm pricing is Free with no additional purchase mechanisms.

## 4. Dashboard — Privacy practices tab

- [ ] Paste the single purpose statement from `listing.md`.
- [ ] Add permission justifications for `storage` and
      `*://*.youtube.com/*` from `listing.md`.
- [ ] Answer the data-usage questions accurately. The extension sends no data
      to the developer or third parties, but it does store settings and the
      video/channel IDs the user chooses to skip in browser extension storage
      (including optional browser sync). Disclose that local/sync storage
      rather than claiming no data is handled, and do not select any sale,
      transfer or unrelated-use purposes.
- [ ] Answer **No** to remote code use. Confirm no `eval`, `new Function`,
      remote scripts or WASM are shipped. `npm test` scans the packaged runtime
      for forbidden sinks.
- [ ] Certify the Developer Program Policies and Limited Use requirements.

## 5. Dashboard — Distribution and submission

- [ ] Choose visibility and regions. Public with no payment is the expected
      configuration.
- [ ] Choose deferred publishing (recommended) so the listing can be reviewed
      before it goes live.
- [ ] Add release notes for `2.1.0` from `listing.md`.
- [ ] Submit for review only after every item above is checked.
- [ ] Remember that the review and any publication are manual steps outside
      this repository. Nothing in the local build or CI publishes to the store.

## 6. After the store listing is live

- [ ] Install the extension from the Chrome Web Store in a clean Chromium
      profile and verify the popup, options page, `Alt+Shift+Y` shortcut,
      strict-cap switch, skip buttons and diagnostics copy.
- [ ] Confirm the installed ID is `donpidbdhgonhfbjfjpochojflkbjflf` and that
      settings survive a reload and a second video navigation.
- [ ] Tag the release only if the maintainer wants a GitHub release, then
      verify the attached assets (`*.xpi`, `*-chromium-*.zip`, `*-cws.zip`,
      `*.crx`, `*-source.zip`, `SHA256SUMS.txt`). The release workflow requires
      the `CHROMIUM_PRIVATE_KEY` secret and validates the checksums.
