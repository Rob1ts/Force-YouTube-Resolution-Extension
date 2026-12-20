/* SPDX-License-Identifier: GPL-3.0-only */
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { packCrx3, verifyCrx3 } from './crx.mjs';
import { getOrCreateChromiumKey } from './keys.mjs';
import { createZip, readZip, zipDirectory } from './zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const VERSION = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
const DISPLAY_NAME = 'Force YouTube Resolution';
const ARTIFACT_BASE = 'force-youtube-resolution';

const ICON_SIZES = [16, 32, 48, 128];
const CONTENT_MATCHES = ['*://*.youtube.com/*'];
const EMBED_MATCHES = ['*://*.youtube.com/embed/*'];
const DEFAULT_LOCALE = 'en';

function baseManifest() {
    const icons = {};
    for (const size of ICON_SIZES) {
        icons[String(size)] = `icons/icon${size}.png`;
    }

    return {
        manifest_version: 3,
        name: DISPLAY_NAME,
        version: VERSION,
        description: 'Keeps YouTube at your chosen maximum resolution, with a live status indicator.',
        default_locale: DEFAULT_LOCALE,
        permissions: ['storage'],
        host_permissions: CONTENT_MATCHES,
        action: {
            default_title: DISPLAY_NAME,
            default_popup: 'popup.html',
            default_icon: icons
        },
        options_ui: {
            page: 'options.html',
            open_in_tab: true
        },
        commands: {
            'toggle-force-quality': {
                suggested_key: {
                    default: 'Alt+Shift+Y',
                    mac: 'Alt+Shift+Y'
                },
                description: 'Toggle Force quality on or off'
            }
        },
        icons
    };
}

/*
 * Embedded players live in a child frame whose own URL is the embed page, so
 * the embed entry needs all_frames. Scoping that entry to /embed/ and
 * excluding the same pages from the main entry keeps every other YouTube page
 * at exactly one injected world per frame, while a top-level /embed/ page is
 * still handled once rather than twice.
 */
function contentScriptEntries() {
    return [
        {
            matches: CONTENT_MATCHES,
            exclude_matches: EMBED_MATCHES,
            js: ['core.js', 'storage.js', 'content.js'],
            run_at: 'document_start',
            all_frames: false
        },
        {
            matches: CONTENT_MATCHES,
            exclude_matches: EMBED_MATCHES,
            js: ['page.bundle.js'],
            run_at: 'document_start',
            all_frames: false,
            world: 'MAIN'
        },
        {
            matches: EMBED_MATCHES,
            js: ['core.js', 'storage.js', 'content.js'],
            run_at: 'document_start',
            all_frames: true
        },
        {
            matches: EMBED_MATCHES,
            js: ['page.bundle.js'],
            run_at: 'document_start',
            all_frames: true,
            world: 'MAIN'
        }
    ];
}

function chromiumManifest(publicKeyBase64) {
    return {
        ...baseManifest(),
        minimum_chrome_version: '111',
        key: publicKeyBase64,
        background: {
            service_worker: 'background.bundle.js'
        },
        content_scripts: contentScriptEntries()
    };
}

function firefoxManifest() {
    return {
        ...baseManifest(),
        browser_specific_settings: {
            gecko: {
                id: 'force-youtube-resolution@local',
                strict_min_version: '128.0',
                data_collection_permissions: {
                    required: ['none']
                }
            }
        },
        background: {
            scripts: ['background.bundle.js']
        },
        content_scripts: contentScriptEntries()
    };
}

async function copyDirectory(source, destination) {
    await fs.mkdir(destination, { recursive: true });
    const entries = await fs.readdir(source, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
        const from = path.join(source, entry.name);
        const to = path.join(destination, entry.name);
        if (entry.isDirectory()) {
            await copyDirectory(from, to);
        } else if (entry.isFile()) {
            await fs.copyFile(from, to);
        }
    }
}

async function copyRuntimeFiles(destination) {
    await fs.mkdir(destination, { recursive: true });

    for (const file of [
        'core.js', 'storage.js', 'content.js',
        'theme.css', 'popup.html', 'popup.css', 'popup.js',
        'options.html', 'options.css', 'options.js'
    ]) {
        await fs.copyFile(path.join(SRC, file), path.join(destination, file));
    }

    await fs.mkdir(path.join(destination, 'icons'), { recursive: true });
    for (const size of ICON_SIZES) {
        await fs.copyFile(
            path.join(SRC, 'icons', `icon${size}.png`),
            path.join(destination, 'icons', `icon${size}.png`)
        );
    }

    await copyDirectory(path.join(SRC, '_locales'), path.join(destination, '_locales'));

    const coreSource = await fs.readFile(path.join(SRC, 'core.js'), 'utf8');
    const storageSource = await fs.readFile(path.join(SRC, 'storage.js'), 'utf8');
    const pageSource = await fs.readFile(path.join(SRC, 'page.js'), 'utf8');
    const backgroundSource = await fs.readFile(path.join(SRC, 'background.js'), 'utf8');
    const bundle = [
        '/* Generated by scripts/build.mjs from core.js + page.js. Do not edit. */',
        coreSource,
        pageSource,
        /*
         * page.js captures the core API when it executes, so the global the
         * UMD wrapper creates has done its job by the end of the bundle.
         * Removing it keeps the page's namespace clean and leaves nothing on
         * window for page scripts to tamper with.
         */
        'try { delete globalThis.YTMaxQualityCore; } catch (_) { /* locked down */ }'
    ].join('\n\n');
    await fs.writeFile(path.join(destination, 'page.bundle.js'), bundle);

    const backgroundBundle = [
        '/* Generated by scripts/build.mjs from core.js + storage.js + background.js. Do not edit. */',
        coreSource,
        storageSource,
        backgroundSource,
        /*
         * The command handler captures the helpers when it loads. Clear the
         * temporary globals so the worker namespace only holds its listener.
         */
        'try { delete globalThis.YTMaxQualityCore; delete globalThis.YTMaxQualityStorage; } catch (_) { /* locked down */ }'
    ].join('\n\n');
    await fs.writeFile(path.join(destination, 'background.bundle.js'), backgroundBundle);
}

function validateManifest(manifest, browser) {
    if (manifest.manifest_version !== 3) throw new Error(`${browser}: manifest_version must be 3`);
    if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error(`${browser}: invalid version`);
    if (manifest.default_locale !== DEFAULT_LOCALE) throw new Error(`${browser}: missing default_locale`);
    if (!Array.isArray(manifest.permissions) || manifest.permissions.length !== 1 ||
        manifest.permissions[0] !== 'storage') {
        throw new Error(`${browser}: unexpected permissions`);
    }
    if (!Array.isArray(manifest.host_permissions) ||
        manifest.host_permissions.some((pattern) => pattern !== '*://*.youtube.com/*')) {
        throw new Error(`${browser}: unexpected host permissions`);
    }

    const scripts = manifest.content_scripts;
    if (!Array.isArray(scripts) || scripts.length !== 4) {
        throw new Error(`${browser}: expected four content script entries`);
    }

    const embedded = scripts.filter((entry) => entry.matches.includes(EMBED_MATCHES[0]));
    const general = scripts.filter((entry) => !entry.matches.includes(EMBED_MATCHES[0]));

    if (general.length !== 2 || embedded.length !== 2) {
        throw new Error(`${browser}: content scripts must pair general and embed entries`);
    }
    if (general.some((entry) => entry.all_frames !== false) ||
        embedded.some((entry) => entry.all_frames !== true)) {
        throw new Error(`${browser}: all_frames must be false in general and true for embeds`);
    }
    if (general.some((entry) => !Array.isArray(entry.exclude_matches) ||
        !entry.exclude_matches.includes(EMBED_MATCHES[0]))) {
        throw new Error(`${browser}: general entries must exclude embed pages`);
    }
    if (embedded.filter((entry) => entry.world === 'MAIN').length !== 1 ||
        general.filter((entry) => entry.world === 'MAIN').length !== 1) {
        throw new Error(`${browser}: each pair needs one MAIN-world entry`);
    }
    const isolated = scripts.filter((entry) => entry.world !== 'MAIN');
    if (isolated.some((entry) => !Array.isArray(entry.js) ||
        !entry.js.includes('core.js') || !entry.js.includes('storage.js') || !entry.js.includes('content.js'))) {
        throw new Error(`${browser}: isolated content scripts must load core, storage and content`);
    }
    if (scripts.some((entry) => entry.world === 'MAIN' &&
        (!Array.isArray(entry.js) || entry.js.length !== 1 || entry.js[0] !== 'page.bundle.js'))) {
        throw new Error(`${browser}: MAIN-world entries must only load page.bundle.js`);
    }
    if (!manifest.options_ui || manifest.options_ui.page !== 'options.html' ||
        manifest.options_ui.open_in_tab !== true) {
        throw new Error(`${browser}: missing options page`);
    }

    const toggleCommand = manifest.commands && manifest.commands['toggle-force-quality'];
    if (!toggleCommand || typeof toggleCommand.description !== 'string' ||
        !toggleCommand.suggested_key || typeof toggleCommand.suggested_key.default !== 'string') {
        throw new Error(`${browser}: missing toggle-force-quality command`);
    }

    if (browser === 'chromium') {
        if (!manifest.background || manifest.background.service_worker !== 'background.bundle.js') {
            throw new Error(`${browser}: missing background service worker`);
        }
    } else if (!manifest.background || !Array.isArray(manifest.background.scripts) ||
        manifest.background.scripts.length !== 1 ||
        manifest.background.scripts[0] !== 'background.bundle.js') {
        throw new Error(`${browser}: missing background scripts`);
    }
}

async function assertPackagedFiles(directory, manifest) {
    const required = [
        'manifest.json', 'core.js', 'storage.js', 'content.js', 'page.bundle.js',
        'background.bundle.js', 'theme.css', 'popup.html', 'popup.css', 'popup.js',
        'options.html', 'options.css', 'options.js',
        `_locales/${DEFAULT_LOCALE}/messages.json`
    ];
    for (const file of required) {
        await fs.access(path.join(directory, file));
    }
    for (const size of ICON_SIZES) {
        await fs.access(path.join(directory, 'icons', `icon${size}.png`));
    }
    const parsed = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
    if (parsed.version !== manifest.version) throw new Error('Manifest version mismatch');
}

function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

const SOURCE_EXCLUDED_DIRS = new Set([
    '.git', '.keys', 'dist', 'node_modules', 'test-results', '.venv', '__pycache__'
]);
const SOURCE_EXCLUDED_FILE = /(?:\.pem|\.key|\.der|\.p12|\.pfx|\.log|\.tsbuildinfo)$/i;

async function collectSourceFiles(directory, prefix, files = []) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (SOURCE_EXCLUDED_DIRS.has(entry.name)) continue;
            await collectSourceFiles(absolutePath, `${prefix}/${entry.name}`, files);
        } else if (entry.isFile()) {
            if (SOURCE_EXCLUDED_FILE.test(entry.name) || entry.name === '.DS_Store') continue;
            files.push({
                name: `${prefix}/${entry.name}`,
                data: await fs.readFile(absolutePath)
            });
        }
    }

    return files;
}

async function writeFileWithInfo(filePath, data) {
    await fs.writeFile(filePath, data);
    const stat = await fs.stat(filePath);
    console.log(`  ${path.relative(ROOT, filePath)}  (${formatBytes(stat.size)})`);
    return stat.size;
}

async function main() {
    console.log(`Building ${DISPLAY_NAME} v${VERSION}`);

    const key = await getOrCreateChromiumKey();
    if (key.created) {
        console.log(`  Generated a new Chromium signing key in .keys/ (keep it safe for updates).`);
    }

    await fs.rm(DIST, { recursive: true, force: true });
    const chromiumDir = path.join(DIST, 'chromium');
    const firefoxDir = path.join(DIST, 'firefox');

    await copyRuntimeFiles(chromiumDir);
    await copyRuntimeFiles(firefoxDir);

    const chromium = chromiumManifest(key.publicKeyBase64);
    const firefox = firefoxManifest();
    validateManifest(chromium, 'chromium');
    validateManifest(firefox, 'firefox');

    await fs.writeFile(path.join(chromiumDir, 'manifest.json'), JSON.stringify(chromium, null, 2) + '\n');
    await fs.writeFile(path.join(firefoxDir, 'manifest.json'), JSON.stringify(firefox, null, 2) + '\n');
    await assertPackagedFiles(chromiumDir, chromium);
    await assertPackagedFiles(firefoxDir, firefox);

    /*
     * The Chrome Web Store assigns its own extension ID and rejects upload
     * manifests that contain a "key". Keep the unpacked Chromium build keyed
     * for a stable local ID, and stage a key-free copy for store uploads.
     */
    const storeStage = path.join(DIST, '.store-stage');
    await copyDirectory(chromiumDir, storeStage);
    const cwsManifest = { ...chromium };
    delete cwsManifest.key;
    await fs.writeFile(path.join(storeStage, 'manifest.json'), JSON.stringify(cwsManifest, null, 2) + '\n');
    await assertPackagedFiles(storeStage, cwsManifest);

    console.log('\nPackaging:');
    const xpiName = `${ARTIFACT_BASE}-firefox-${VERSION}.xpi`;
    const chromiumZipName = `${ARTIFACT_BASE}-chromium-${VERSION}.zip`;
    const cwsZipName = `${ARTIFACT_BASE}-chromium-${VERSION}-cws.zip`;
    const crxName = `${ARTIFACT_BASE}-chromium-${VERSION}.crx`;
    const sourceZipName = `${ARTIFACT_BASE}-${VERSION}-source.zip`;
    const sourcePrefix = `${ARTIFACT_BASE}-${VERSION}`;

    const xpiBuffer = await zipDirectory(firefoxDir);
    await writeFileWithInfo(path.join(DIST, xpiName), xpiBuffer);

    const chromiumZip = await zipDirectory(chromiumDir);
    await writeFileWithInfo(path.join(DIST, chromiumZipName), chromiumZip);

    const cwsZip = await zipDirectory(storeStage);
    await writeFileWithInfo(path.join(DIST, cwsZipName), cwsZip);
    await fs.rm(storeStage, { recursive: true, force: true });

    const crxBuffer = packCrx3(chromiumZip, key.privateKey, key.publicKeyDer, key.crxId);
    const verification = verifyCrx3(crxBuffer);
    if (!verification.valid) throw new Error(`CRX verification failed: ${verification.error}`);
    await writeFileWithInfo(path.join(DIST, crxName), crxBuffer);

    const xpiEntries = readZip(xpiBuffer);
    if (!xpiEntries.has('manifest.json') || !xpiEntries.has('page.bundle.js')) {
        throw new Error('XPI archive is missing required files');
    }

    const sourceFiles = await collectSourceFiles(ROOT, sourcePrefix);
    const sourceZip = createZip(sourceFiles);
    await writeFileWithInfo(path.join(DIST, sourceZipName), sourceZip);

    const checksums = [
        `${crypto.createHash('sha256').update(xpiBuffer).digest('hex')}  ${xpiName}`,
        `${crypto.createHash('sha256').update(chromiumZip).digest('hex')}  ${chromiumZipName}`,
        `${crypto.createHash('sha256').update(cwsZip).digest('hex')}  ${cwsZipName}`,
        `${crypto.createHash('sha256').update(crxBuffer).digest('hex')}  ${crxName}`,
        `${crypto.createHash('sha256').update(sourceZip).digest('hex')}  ${sourceZipName}`,
        ''
    ].join('\n');
    await fs.writeFile(path.join(DIST, 'SHA256SUMS.txt'), checksums);

    console.log('\nDone.');
    console.log(`  Chromium extension ID: ${key.extensionId}`);
    console.log(`  Unpacked builds: dist/chromium, dist/firefox`);
    console.log(`  Firefox XPI is unsigned; see README.md for installation options.`);
}

main().catch((error) => {
    console.error(`Build failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
