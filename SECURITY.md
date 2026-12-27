# Security Policy

Force YouTube Resolution is a local browser extension. It has no server, no
analytics, no accounts and no remote code. We still take security reports
seriously, especially anything that could escape the content-script sandbox,
inject markup into the extension UI, or corrupt the build and release pipeline.

## Supported versions

| Version | Supported |
| --- | --- |
| 2.1.x | Yes |
| 2.0.x and older | No; upgrade to 2.1.x |

Only the latest release on the `main` branch is supported. Please reproduce a
report on the current `HEAD` build before submitting it.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.**

Use GitHub's private vulnerability reporting:

1. Open the [Security Advisories page](https://github.com/Rob1ts/Force-YouTube-Resolution-Extension/security/advisories/new).
2. Describe the problem, the affected version, browser and operating system.
3. Include concrete reproduction steps or a minimal proof of concept.
4. Explain the impact and any suggested fix, if you have one.

We aim to acknowledge reports within 5 business days and to coordinate a fix
and disclosure timeline with the reporter. This is a volunteer project, so
those timings are best-effort rather than a contractual guarantee.

## In scope

- Extension runtime code in `src/`, including `core.js`, `storage.js`,
  `content.js`, `page.js`, `background.js`, `popup.js` and `options.js`.
- Packaging, signing and build scripts in `scripts/`.
- Generated packages: XPI, Chromium ZIP, CWS upload ZIP, CRX and source ZIP.
- CI and release workflows in `.github/workflows/`.

## Out of scope

- Vulnerabilities in YouTube, Google, Mozilla or browser software itself.
- DRM, regional restrictions, ads or YouTube's own availability limits.
- Bypassing prior authorization or physical access requirements.
- Reports that only describe a browser policy refusal, such as Chrome
  rejecting a CRX distributed outside the Chrome Web Store.

## Security model and safeguards

- **Minimal permissions.** The manifest requests `storage` and the single host
  permission `*://*.youtube.com/*`. No `tabs`, `activeTab`, `scripting` or
  broad host permission is requested.
- **Two isolated worlds.** `src/content.js` runs in the extension's isolated
  world, validates every message from the page, and is the only code that
  touches extension storage. `src/page.js` runs in the page's MAIN world and
  only talks to the player and the bridge.
- **Untrusted input is allowlisted.** Quality identifiers, video IDs, channel
  IDs or handles, status states and reasons are validated in `src/core.js`.
  Stored skip lists are de-duplicated and capped at 200 entries each.
- **No DOM HTML sinks.** Runtime code writes user-visible values with
  `textContent`. `eval`, `new Function`, inline scripts, `innerHTML`,
  `outerHTML`, `insertAdjacentHTML` and `document.write` are not used.
- **No network access.** The extension makes no requests of its own, loads no
  remote code and embeds no third-party scripts.
- **Signing material is never committed.** `.keys/` and private key formats
  are ignored by git and excluded from packaged artifacts and the source ZIP.
  The CRX signing key used by GitHub Releases is supplied through the
  `CHROMIUM_PRIVATE_KEY` repository secret. Only its public key is embedded in
  the packaged Chromium manifest.
- **Reproducible supply chain.** GitHub Actions are pinned to full commit
  SHAs, dev dependencies and the `web-ext` CLI are pinned to exact versions,
  the build is deterministic and `dist/SHA256SUMS.txt` covers every artifact.

## Verifying a build

Requirements are Node.js 20.12 or newer and npm. From a clean checkout:

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:e2e
npx --yes web-ext@10.10.0 lint --source-dir dist/firefox
```

`npm test` includes packaging checks that inspect the archives for secrets,
forbidden runtime sinks and manifest drift. To verify a downloaded release,
compare it against `dist/SHA256SUMS.txt`:

```bash
cd dist && sha256sum -c SHA256SUMS.txt
```

On Windows PowerShell:

```powershell
Get-Content dist\SHA256SUMS.txt | ForEach-Object {
    $hash, $name = $_ -split '\s+', 2
    (Get-FileHash "dist\$name" -Algorithm SHA256).Hash.ToLower() -eq $hash
}
```

## License

This repository is licensed under `GPL-3.0-only`. See `LICENSE`. Security
reports are handled under the same license terms as the rest of the project.
