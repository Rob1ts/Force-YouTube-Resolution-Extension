/* SPDX-License-Identifier: GPL-3.0-only */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { verifyCrx3 } from '../scripts/crx.mjs';
import { readZip } from '../scripts/zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PACKAGE = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
const XPI_NAME = `force-youtube-resolution-firefox-${PACKAGE.version}.xpi`;
const ZIP_NAME = `force-youtube-resolution-chromium-${PACKAGE.version}.zip`;
const CRX_NAME = `force-youtube-resolution-chromium-${PACKAGE.version}.crx`;
const CWS_NAME = `force-youtube-resolution-chromium-${PACKAGE.version}-cws.zip`;
const SOURCE_NAME = `force-youtube-resolution-${PACKAGE.version}-source.zip`;
const SOURCE_PREFIX = `force-youtube-resolution-${PACKAGE.version}`;

async function readDistFile(...parts) {
    return fs.readFile(path.join(DIST, ...parts));
}

function extensionIdFromKey(keyBase64) {
    const digest = crypto.createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest();
    const alphabet = 'abcdefghijklmnop';
    let id = '';
    for (const byte of digest.subarray(0, 16)) {
        id += alphabet[byte >> 4] + alphabet[byte & 0x0f];
    }
    return id;
}

test('build produces both unpacked trees', async () => {
    for (const browser of ['chromium', 'firefox']) {
        const manifest = JSON.parse(await fs.readFile(path.join(DIST, browser, 'manifest.json'), 'utf8'));
        assert.equal(manifest.manifest_version, 3);
        assert.equal(manifest.name, 'Force YouTube Resolution');
        assert.equal(manifest.version, PACKAGE.version);
        assert.deepEqual(manifest.permissions, ['storage']);
        assert.deepEqual(manifest.host_permissions, ['*://*.youtube.com/*']);
        assert.equal(manifest.default_locale, 'en');
        assert.equal(manifest.content_scripts.length, 4);

        const general = manifest.content_scripts.filter((entry) =>
            !entry.matches.includes('*://*.youtube.com/embed/*'));
        const embed = manifest.content_scripts.filter((entry) =>
            entry.matches.includes('*://*.youtube.com/embed/*'));

        assert.equal(general.length, 2);
        assert.equal(embed.length, 2);
        assert.equal(general[0].run_at, 'document_start');
        assert.equal(general[0].all_frames, false);
        assert.deepEqual(general[0].exclude_matches, ['*://*.youtube.com/embed/*']);
        assert.equal(general[1].world, 'MAIN');
        assert.equal(general[1].all_frames, false);
        assert.deepEqual(general[1].exclude_matches, ['*://*.youtube.com/embed/*']);

        assert.equal(embed[0].run_at, 'document_start');
        assert.equal(embed[0].all_frames, true);
        assert.equal(embed[1].world, 'MAIN');
        assert.equal(embed[1].all_frames, true);

        for (const entry of [general[0], embed[0]]) {
            assert.deepEqual(entry.js, ['core.js', 'storage.js', 'content.js']);
            assert.equal(entry.world, undefined);
        }
        for (const entry of [general[1], embed[1]]) {
            assert.deepEqual(entry.js, ['page.bundle.js']);
        }

        assert.deepEqual(manifest.options_ui, { page: 'options.html', open_in_tab: true });
        assert.equal(manifest.commands['toggle-force-quality'].suggested_key.default, 'Alt+Shift+Y');
        assert.equal(manifest.commands['toggle-force-quality'].suggested_key.mac, 'Alt+Shift+Y');
        if (browser === 'chromium') {
            assert.deepEqual(manifest.background, { service_worker: 'background.bundle.js' });
        } else {
            assert.deepEqual(manifest.background, { scripts: ['background.bundle.js'] });
        }

        for (const file of [
            'core.js', 'storage.js', 'content.js', 'page.bundle.js', 'background.bundle.js',
            'theme.css', 'popup.html', 'popup.css', 'popup.js',
            'options.html', 'options.css', 'options.js',
            '_locales/en/messages.json'
        ]) {
            await fs.access(path.join(DIST, browser, file));
        }
    }
});

test('chromium manifest uses a valid stable key and a Chrome 111+ feature set', async () => {
    const manifest = JSON.parse(await readDistFile('chromium', 'manifest.json'));
    assert.equal(manifest.minimum_chrome_version, '111');
    assert.ok(manifest.key);
    assert.equal(Buffer.from(manifest.key, 'base64').length > 200, true);
    assert.equal(extensionIdFromKey(manifest.key).length, 32);
    assert.equal(manifest.browser_specific_settings, undefined);
});

test('firefox manifest declares Gecko metadata and no data collection', async () => {
    const manifest = JSON.parse(await readDistFile('firefox', 'manifest.json'));
    assert.equal(manifest.browser_specific_settings.gecko.id, 'force-youtube-resolution@local');
    assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '128.0');
    assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
    assert.equal(manifest.key, undefined);
});

test('CRX3 signature, id and zip payload are valid', async () => {
    const manifest = JSON.parse(await readDistFile('chromium', 'manifest.json'));
    const crx = await readDistFile(CRX_NAME);
    const result = verifyCrx3(crx);

    assert.equal(result.valid, true, result.error);
    assert.equal(result.extensionId, extensionIdFromKey(manifest.key));
    assert.equal(result.payload.subarray(0, 4).toString('binary'), 'PK\u0003\u0004');

    const files = readZip(result.payload);
    assert.ok(files.has('manifest.json'));
    assert.ok(files.has('page.bundle.js'));
    assert.ok(files.has('_locales/en/messages.json'));
    const packedManifest = JSON.parse(files.get('manifest.json').toString('utf8'));
    assert.equal(packedManifest.key, manifest.key);
    assert.equal(packedManifest.world, undefined);
    assert.equal(packedManifest.content_scripts.length, 4);
    assert.equal(packedManifest.content_scripts[3].world, 'MAIN');
    assert.equal(packedManifest.content_scripts[3].all_frames, true);
});

test('Firefox XPI is a valid archive with the expected manifest', async () => {
    const xpi = await readDistFile(XPI_NAME);
    const files = readZip(xpi);

    assert.ok(files.has('manifest.json'));
    assert.ok(files.has('core.js'));
    assert.ok(files.has('storage.js'));
    assert.ok(files.has('content.js'));
    assert.ok(files.has('page.bundle.js'));
    assert.ok(files.has('background.bundle.js'));
    assert.ok(files.has('options.html'));
    assert.ok(files.has('_locales/en/messages.json'));
    assert.ok(files.has('icons/icon128.png'));
    assert.equal(files.has('.keys/chromium-private.pem'), false);

    const manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
    assert.equal(manifest.browser_specific_settings.gecko.id, 'force-youtube-resolution@local');
    assert.equal(manifest.default_locale, 'en');
    assert.equal(manifest.content_scripts[1].world, 'MAIN');
    assert.equal(manifest.content_scripts[3].world, 'MAIN');
    assert.equal(manifest.content_scripts[3].all_frames, true);
});

test('Chromium ZIP is a valid unpacked build', async () => {
    const files = readZip(await readDistFile(ZIP_NAME));
    assert.ok(files.has('manifest.json'));
    assert.ok(files.has('page.bundle.js'));
    assert.ok(files.has('background.bundle.js'));
    assert.ok(files.has('storage.js'));
    assert.ok(files.has('options.js'));
    assert.equal(files.has('manifest.firefox.json'), false);
});

test('Chrome Web Store upload ZIP omits the manifest key and matches the unpacked build', async () => {
    const cwsFiles = readZip(await readDistFile(CWS_NAME));
    const unpackedFiles = readZip(await readDistFile(ZIP_NAME));

    assert.deepEqual([...cwsFiles.keys()].sort(), [...unpackedFiles.keys()].sort());

    const cwsManifest = JSON.parse(cwsFiles.get('manifest.json').toString('utf8'));
    const unpackedManifest = JSON.parse(unpackedFiles.get('manifest.json').toString('utf8'));
    assert.ok(unpackedManifest.key, 'unpacked manifest should keep its stable key');
    assert.equal(cwsManifest.key, undefined, 'store manifest must not contain a key');

    delete unpackedManifest.key;
    assert.deepEqual(cwsManifest, unpackedManifest);
    assert.equal(cwsManifest.manifest_version, 3);
    assert.equal(cwsManifest.version, PACKAGE.version);
    assert.deepEqual(cwsManifest.permissions, ['storage']);
    assert.deepEqual(cwsManifest.host_permissions, ['*://*.youtube.com/*']);
    assert.equal(cwsManifest.content_scripts.length, 4);
});

test('published checksums match the packaged artifacts', async () => {
    const sums = (await readDistFile('SHA256SUMS.txt')).toString('utf8').trim().split(/\r?\n/);
    const expected = new Map(sums.map((line) => {
        const [hash, name] = line.trim().split(/\s+/);
        return [name, hash];
    }));

    for (const name of [XPI_NAME, ZIP_NAME, CWS_NAME, CRX_NAME, SOURCE_NAME]) {
        const data = await readDistFile(name);
        const actual = crypto.createHash('sha256').update(data).digest('hex');
        assert.equal(expected.get(name), actual, `checksum mismatch for ${name}`);
    }
    assert.equal(expected.size, 5);
});

test('source ZIP contains the complete corresponding source without secrets or build output', async () => {
    const files = readZip(await readDistFile(SOURCE_NAME));
    const required = [
        'LICENSE', 'README.md', 'CHANGELOG.md', 'SECURITY.md', 'package.json', 'package-lock.json',
        'tsconfig.json', '.gitignore', '.gitattributes',
        'src/core.js', 'src/storage.js', 'src/content.js', 'src/page.js', 'src/background.js',
        'src/popup.html', 'src/popup.css', 'src/popup.js',
        'src/options.html', 'src/options.css', 'src/options.js',
        'src/_locales/en/messages.json',
        'scripts/build.mjs', 'scripts/keys.mjs', 'scripts/crx.mjs', 'scripts/zip.mjs',
        'test/unit.test.mjs', 'test/packaging.test.mjs', 'test/e2e.test.mjs',
        'test/firefox-e2e.py', 'test/fixtures/watch.html', 'test/fixtures/home.html',
        '.github/workflows/ci.yml', '.github/workflows/release.yml',
        'docs/chrome-web-store/listing.md', 'docs/chrome-web-store/privacy-policy.md',
        'docs/chrome-web-store/submission-checklist.md'
    ];

    for (const relative of required) {
        assert.ok(files.has(`${SOURCE_PREFIX}/${relative}`), `source ZIP is missing ${relative}`);
    }

    assert.equal(
        files.get(`${SOURCE_PREFIX}/src/core.js`).toString('utf8'),
        await fs.readFile(path.join(ROOT, 'src', 'core.js'), 'utf8')
    );

    for (const name of files.keys()) {
        assert.ok(name.startsWith(`${SOURCE_PREFIX}/`), `unexpected source ZIP path ${name}`);
        const relative = name.slice(SOURCE_PREFIX.length + 1);
        assert.equal(/(^|\/)(?:node_modules|dist|\.keys|\.git|test-results|\.venv|__pycache__)(\/|$)/.test(relative), false,
            `source ZIP contains excluded path ${relative}`);
        assert.equal(/\.(?:pem|key|der|p12|pfx|log|tsbuildinfo)$/i.test(relative), false,
            `source ZIP contains excluded file ${relative}`);
    }
});

test('runtime code has no inline HTML sinks, eval, or remote code', async () => {
    const files = [];
    for (const browser of ['chromium', 'firefox']) {
        const entries = await fs.readdir(path.join(DIST, browser), { recursive: true, withFileTypes: true });
        for (const entry of entries) {
            if (entry.isFile() && /\.(?:js|html|css)$/.test(entry.name)) {
                const fullPath = path.join(entry.parentPath, entry.name);
                files.push({ name: `${browser}/${path.relative(path.join(DIST, browser), fullPath)}`, source: await fs.readFile(fullPath, 'utf8') });
            }
        }
    }

    const forbidden = [
        /\beval\s*\(/,
        /\bnew\s+Function\s*\(/,
        /\.innerHTML\b/,
        /\.outerHTML\b/,
        /insertAdjacentHTML\s*\(/,
        /document\.write\s*\(/,
        /https?:\/\//i
    ];

    for (const file of files) {
        for (const pattern of forbidden) {
            assert.equal(pattern.test(file.source), false, `${file.name} matches forbidden pattern ${pattern}`);
        }
    }

    for (const page of ['popup', 'options']) {
        const markup = (await readDistFile('chromium', `${page}.html`)).toString('utf8');
        const scriptTags = markup.match(/<script\b[^>]*>/gi) || [];
        assert.ok(scriptTags.length >= 2);
        for (const tag of scriptTags) {
            assert.match(tag, /\bsrc=/, `${page} must not contain inline scripts`);
        }
    }
});

test('no private key material is copied into either build', async () => {
    for (const browser of ['chromium', 'firefox']) {
        const entries = await fs.readdir(path.join(DIST, browser), { recursive: true, withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            assert.equal(/\.(?:pem|key|p12|jks)$/i.test(entry.name), false, `${browser}/${entry.name}`);
        }
    }
});

test('page and background bundles clear their temporary globals', async () => {
    for (const browser of ['chromium', 'firefox']) {
        const pageBundle = (await readDistFile(browser, 'page.bundle.js')).toString('utf8');
        assert.match(pageBundle, /delete globalThis\.YTMaxQualityCore/);

        const backgroundBundle = (await readDistFile(browser, 'background.bundle.js')).toString('utf8');
        assert.match(backgroundBundle, /commands\.onCommand\.addListener/);
        assert.match(backgroundBundle, /delete globalThis\.YTMaxQualityCore/);
        assert.match(backgroundBundle, /delete globalThis\.YTMaxQualityStorage/);
    }
});

test('workflows pin every action and tool to an immutable version', async () => {
    for (const workflow of ['ci.yml', 'release.yml']) {
        const source = await fs.readFile(path.join(ROOT, '.github', 'workflows', workflow), 'utf8');
        assert.match(source, /SPDX-License-Identifier: GPL-3\.0-only/, `${workflow} needs an SPDX header`);

        const usesLines = source.split(/\r?\n/).filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
        assert.ok(usesLines.length > 0, `${workflow} should use actions`);
        for (const line of usesLines) {
            assert.match(line, /uses:\s+[\w.-]+\/[\w.-]+@[0-9a-f]{40}\s+#\s+v\S+/, `${workflow}: ${line.trim()}`);
        }

        assert.match(source, /npm run typecheck/);
    }

    const ci = await fs.readFile(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.match(ci, /web-ext@10\.10\.0 lint/);
    assert.match(ci, /firefox-e2e:/);
    assert.match(ci, /browser-actions\/setup-firefox@0bc507ddf224827e3b1af68e014d5e42ab93e795/);
    assert.match(ci, /firefox-version: '\d+\.\d+(?:\.\d+)?'/);
    assert.doesNotMatch(ci, /firefox-version: '(?:latest|esr)'/);
    assert.match(ci, /node-version: '\d+\.\d+\.\d+'/);
    assert.match(ci, /python-version: '\d+\.\d+\.\d+'/);
    assert.match(ci, /selenium==4\.55\.0/);
    assert.match(ci, /python test\/firefox-e2e\.py/);
    assert.match(ci, /timeout-minutes:/);
    assert.match(ci, /concurrency:/);

    const release = await fs.readFile(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    assert.match(release, /sha256sum -c SHA256SUMS\.txt/);
    assert.match(release, /force-youtube-resolution-\*-source\.zip/);
    assert.match(release, /node-version: '\d+\.\d+\.\d+'/);
    assert.match(release, /timeout-minutes:/);
    assert.match(release, /concurrency:/);
});

test('popup and options translation keys resolve in the packaged English locale', async () => {
    const messages = JSON.parse(
        (await readDistFile('chromium', '_locales', 'en', 'messages.json')).toString('utf8')
    );
    const used = new Set();

    for (const page of ['popup', 'options']) {
        const source = (await readDistFile('chromium', `${page}.js`)).toString('utf8');
        const html = (await readDistFile('chromium', `${page}.html`)).toString('utf8');

        for (const match of source.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
            if (!match[1].endsWith('_')) used.add(match[1]);
        }
        for (const match of html.matchAll(/data-i18n(?:-aria-label)?="([A-Za-z0-9_]+)"/g)) {
            used.add(match[1]);
        }
    }
    for (const value of ['highest', '4320', '2880', '2160', '1440', '1080', '720', '480', '360', '240', '144']) {
        used.add('pref_' + value);
    }
    for (const id of ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny']) {
        used.add('quality_' + id);
    }

    assert.ok(used.size > 70, 'expected the popup and options page to reference locale keys');
    for (const key of used) {
        assert.ok(messages[key] && typeof messages[key].message === 'string' && messages[key].message.length > 0,
            `missing locale key: ${key}`);
    }
    for (const [key, entry] of Object.entries(messages)) {
        assert.ok(entry.message && entry.message.trim().length > 0, `empty locale message: ${key}`);
        assert.equal(typeof entry.description, 'string', `missing locale description: ${key}`);
    }
});
