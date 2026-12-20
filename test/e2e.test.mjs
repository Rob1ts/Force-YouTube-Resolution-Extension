/* SPDX-License-Identifier: GPL-3.0-only */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_DIR = path.join(ROOT, 'dist', 'chromium');
const PROFILE_DIR = path.join(ROOT, 'test-results', 'e2e-profile');
const CHANNEL_A = 'UC1234567890123456789012';
const CHANNEL_B = 'UCabcdefghijklmnopqrstuv';

function extensionIdFromKey(keyBase64) {
    const digest = crypto.createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest();
    const alphabet = 'abcdefghijklmnop';
    let id = '';
    for (const byte of digest.subarray(0, 16)) id += alphabet[byte >> 4] + alphabet[byte & 0x0f];
    return id;
}

async function readFixture(name) {
    return fs.readFile(path.join(ROOT, 'test', 'fixtures', name), 'utf8');
}

async function waitForStatus(page, expected, timeout = 15000) {
    await page.waitForFunction((wanted) => {
        const status = window.__ytmqLastStatus && window.__ytmqLastStatus();
        if (!status) return false;
        return Object.entries(wanted).every(([key, value]) => status[key] === value);
    }, expected, { timeout });
}

async function waitForQuality(page, quality, timeout = 15000) {
    await page.waitForFunction((wanted) => window.__ytmqQuality === wanted, quality, { timeout });
}

async function setStorage(popupPage, values) {
    await popupPage.evaluate(async (settings) => {
        await chrome.storage.local.set(settings);
        if (chrome.storage.sync) await chrome.storage.sync.set(settings);
    }, values);
}

async function readStoredSettings(extensionPage) {
    return extensionPage.evaluate(async () => {
        const local = await chrome.storage.local.get(null);
        const sync = chrome.storage.sync ? await chrome.storage.sync.get(null) : {};
        return { local, sync };
    });
}

async function waitForPopupState(popupPage, state, timeout = 10000) {
    await popupPage.waitForFunction((wanted) => {
        const card = document.getElementById('statusCard');
        return Boolean(card && card.dataset.state === wanted);
    }, state, { timeout });
}

async function playerCallCount(page) {
    return page.evaluate(() => window.__ytmqCalls.filter((call) => call.type === 'range' || call.type === 'set').length);
}

test('Chromium extension: settings, forcing, overrides, options, shortcut storage and popup diagnostics', { timeout: 240000 }, async () => {
    await fs.rm(PROFILE_DIR, { recursive: true, force: true });

    const manifest = JSON.parse(await fs.readFile(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'));
    const extensionId = extensionIdFromKey(manifest.key);
    const extensionOrigin = `chrome-extension://${extensionId}`;
    const popupUrl = `${extensionOrigin}/popup.html`;
    const optionsUrl = `${extensionOrigin}/options.html`;
    const watchHtml = await readFixture('watch.html');
    const homeHtml = await readFixture('home.html');
    const pageErrors = [];

    const context = await chromium.launchPersistentContext(PROFILE_DIR, {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1280, height: 800 },
        args: [
            `--disable-extensions-except=${EXTENSION_DIR}`,
            `--load-extension=${EXTENSION_DIR}`
        ]
    });

    try {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);

        await context.route('https://www.youtube.com/**', async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname === '/favicon.ico') {
                await route.fulfill({ status: 204, body: '' });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: url.pathname === '/watch' || url.pathname.startsWith('/embed/')
                    ? watchHtml
                    : homeHtml
            });
        });

        const popupPage = await context.newPage();
        await popupPage.goto(popupUrl, { waitUntil: 'load' });
        await setStorage(popupPage, {
            enabled: true,
            maxQuality: 'highest',
            strictCap: false,
            disabledChannels: [],
            disabledVideos: []
        });

        const page = await context.newPage();
        page.on('pageerror', (error) => pageErrors.push(String(error)));
        page.on('console', (message) => {
            if (message.type() === 'error') pageErrors.push(message.text());
        });

        await page.goto('https://www.youtube.com/watch?v=TESTVIDEO01', { waitUntil: 'domcontentloaded' });

        // The extension should force the best available quality.
        await page.waitForFunction(() => window.__ytmqRangeCalls && window.__ytmqRangeCalls('highres').length > 0, null, { timeout: 15000 });
        await waitForQuality(page, 'highres');
        await waitForStatus(page, {
            state: 'active',
            targetQuality: 'highres',
            preference: 'highest',
            videoId: 'TESTVIDEO01',
            channelId: CHANNEL_A
        });

        // A specific cap must be honored and persisted through both storage areas.
        await setStorage(popupPage, { maxQuality: '1080' });
        await page.waitForFunction(() => window.__ytmqRangeCalls('hd1080').length > 0, null, { timeout: 15000 });
        await waitForQuality(page, 'hd1080');
        await waitForStatus(page, { state: 'active', targetQuality: 'hd1080', preference: '1080' });
        const storedEntries = await readStoredSettings(popupPage);
        assert.equal(storedEntries.sync.maxQuality, '1080');
        assert.equal(storedEntries.local.maxQuality, '1080');

        // A manual quality change must be overridden while the extension is on.
        const beforeManual = await playerCallCount(page);
        await page.evaluate(() => window.__ytmqSetQuality('hd720'));
        await waitForQuality(page, 'hd1080');
        const afterManual = await playerCallCount(page);
        assert.ok(afterManual > beforeManual, 'manual quality change should trigger a new player call');

        // YouTube does not always emit a quality-change event. The watchdog
        // must still restore the target after a silent manual change to auto.
        await page.evaluate(() => window.__ytmqSetQuality('auto', false));
        await waitForQuality(page, 'hd1080');
        await waitForStatus(page, { state: 'active', targetQuality: 'hd1080' });

        // Ads are not fought; quality is restored when the ad ends.
        await page.evaluate(() => {
            window.__ytmqSetAd(true);
            window.__ytmqSetQuality('large');
        });
        await page.waitForTimeout(900);
        assert.equal(await page.evaluate(() => window.__ytmqQuality), 'large');
        await waitForStatus(page, { state: 'waiting', reason: 'ad' });
        await page.evaluate(() => window.__ytmqSetAd(false));
        await waitForQuality(page, 'hd1080', 15000);
        await waitForStatus(page, { state: 'active', targetQuality: 'hd1080' });

        // A selected quality that the video does not offer falls back cleanly.
        await page.evaluate(() => window.__ytmqSetAvailable(['hd1080', 'hd720', 'large', 'medium']));
        await setStorage(popupPage, { maxQuality: '1440' });
        await page.waitForFunction(() => window.__ytmqRangeCalls('hd1080').length > 0, null, { timeout: 15000 });
        await waitForStatus(page, {
            state: 'fallback',
            targetQuality: 'hd1080',
            preference: '1440',
            reason: 'preference-unavailable'
        });

        // Strict maximum resolution refuses to go above the cap when every
        // offered quality is higher, and leaves playback alone.
        await setStorage(popupPage, { maxQuality: '144', strictCap: true });
        await waitForQuality(page, 'default');
        await waitForStatus(page, {
            state: 'waiting',
            reason: 'strict-cap-unmet',
            targetQuality: null,
            preference: '144'
        });
        const strictCalls = await playerCallCount(page);
        await page.waitForTimeout(1400);
        assert.equal(await playerCallCount(page), strictCalls, 'strict cap must not call the player');
        assert.equal(await page.evaluate(() => window.__ytmqQuality), 'default');

        // With strict mode off, the lowest offered quality is used instead and
        // the popup can explain that every level was above the cap.
        await setStorage(popupPage, { strictCap: false });
        await waitForQuality(page, 'medium');
        await waitForStatus(page, {
            state: 'fallback',
            targetQuality: 'medium',
            preference: '144',
            reason: 'above-limit-fallback'
        });

        // Restore a normal list and cap.
        await setStorage(popupPage, { maxQuality: '1080' });
        await page.evaluate(() => window.__ytmqSetAvailable([
            'auto', 'highres', 'hd2160', 'hd1440', 'hd1080', 'hd720',
            'large', 'medium', 'small', 'tiny'
        ]));
        await waitForQuality(page, 'hd1080');
        await waitForStatus(page, { state: 'active', targetQuality: 'hd1080', reason: null });

        // Opening the popup page selects the YouTube tab and receives status
        // over the live port (not by polling).
        await popupPage.bringToFront();
        await waitForPopupState(popupPage, 'active');
        const popupUi = await popupPage.evaluate(() => ({
            state: document.getElementById('statusCard').dataset.state,
            title: document.getElementById('statusTitle').textContent,
            chip: document.getElementById('statusChip').textContent,
            detail: document.getElementById('statusDetail').textContent,
            strictHintHidden: document.getElementById('strictHint').hidden,
            skipVideo: document.getElementById('toggleVideoOverride').textContent,
            skipChannel: document.getElementById('toggleChannelOverride').textContent,
            skipVideoDisabled: document.getElementById('toggleVideoOverride').disabled,
            skipChannelDisabled: document.getElementById('toggleChannelOverride').disabled
        }));
        assert.equal(popupUi.state, 'active');
        assert.equal(popupUi.title, 'Active');
        assert.equal(popupUi.chip, '1080p');
        assert.match(popupUi.detail, /Playing at 1080p/);
        assert.equal(popupUi.strictHintHidden, true);
        assert.equal(popupUi.skipVideo, 'Skip this video');
        assert.equal(popupUi.skipChannel, 'Skip this channel');
        assert.equal(popupUi.skipVideoDisabled, false);
        assert.equal(popupUi.skipChannelDisabled, false);

        // Per-video override: pause forcing, release quality, and persist the ID.
        await popupPage.locator('#toggleVideoOverride').click();
        await waitForStatus(page, {
            state: 'excluded',
            reason: 'video-excluded',
            videoId: 'TESTVIDEO01',
            channelId: CHANNEL_A
        });
        await waitForQuality(page, 'default');
        const videoStored = await readStoredSettings(popupPage);
        assert.deepEqual(videoStored.sync.disabledVideos, ['TESTVIDEO01']);
        assert.deepEqual(videoStored.local.disabledVideos, ['TESTVIDEO01']);
        await popupPage.waitForFunction(() => {
            const button = document.getElementById('toggleVideoOverride');
            return button.getAttribute('aria-pressed') === 'true' &&
                button.textContent === 'Force this video' &&
                document.getElementById('statusCard').dataset.state === 'excluded' &&
                document.getElementById('statusTitle').textContent === 'Video skipped';
        });

        const excludedCalls = await playerCallCount(page);
        await page.evaluate(() => window.__ytmqSetQuality('hd720'));
        await page.waitForTimeout(1200);
        assert.equal(await page.evaluate(() => window.__ytmqQuality), 'hd720');
        assert.equal(await playerCallCount(page), excludedCalls, 'skipped video must not call the player');

        // Removing the override immediately restores forcing.
        await popupPage.locator('#toggleVideoOverride').click();
        await waitForQuality(page, 'hd1080');
        await waitForStatus(page, { state: 'active', targetQuality: 'hd1080', videoId: 'TESTVIDEO01' });
        const videoCleared = await readStoredSettings(popupPage);
        assert.deepEqual(videoCleared.sync.disabledVideos, []);
        assert.deepEqual(videoCleared.local.disabledVideos, []);
        await popupPage.waitForFunction(() => {
            const button = document.getElementById('toggleVideoOverride');
            return button.getAttribute('aria-pressed') === 'false' &&
                button.textContent === 'Skip this video';
        });

        // Per-channel override follows the channel across SPA navigation and
        // stops applying as soon as a different channel is playing.
        await popupPage.locator('#toggleChannelOverride').click();
        await waitForStatus(page, {
            state: 'excluded',
            reason: 'channel-excluded',
            videoId: 'TESTVIDEO01',
            channelId: CHANNEL_A
        });
        await waitForQuality(page, 'default');
        const channelStored = await readStoredSettings(popupPage);
        assert.deepEqual(channelStored.sync.disabledChannels, [CHANNEL_A]);
        assert.deepEqual(channelStored.local.disabledChannels, [CHANNEL_A]);
        await popupPage.waitForFunction(() => {
            const button = document.getElementById('toggleChannelOverride');
            return button.getAttribute('aria-pressed') === 'true' &&
                button.textContent === 'Force this channel' &&
                document.getElementById('statusCard').dataset.state === 'excluded' &&
                document.getElementById('statusTitle').textContent === 'Channel skipped';
        });

        await page.evaluate(() => window.__ytmqNavigate('/watch?v=SECONDVIDEO'));
        await waitForStatus(page, {
            state: 'excluded',
            reason: 'channel-excluded',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_A
        });
        await waitForQuality(page, 'default');

        await page.evaluate((channelId) => window.__ytmqSetChannel(channelId), CHANNEL_B);
        await waitForQuality(page, 'hd1080');
        await waitForStatus(page, {
            state: 'active',
            targetQuality: 'hd1080',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_B
        });

        // The options page manages strict cap and stored exclusions.
        const optionsPage = await context.newPage();
        await optionsPage.goto(optionsUrl, { waitUntil: 'load' });
        await optionsPage.waitForFunction((channelId) =>
            document.getElementById('channelOverrides').textContent.includes(channelId), CHANNEL_A);
        const optionsInitial = await optionsPage.evaluate(() => ({
            strict: document.getElementById('strictCap').getAttribute('aria-checked'),
            videos: document.getElementById('videoOverrides').textContent.trim(),
            channels: document.getElementById('channelOverrides').textContent.trim()
        }));
        assert.equal(optionsInitial.strict, 'false');
        assert.equal(optionsInitial.videos, 'No skipped videos.');
        assert.match(optionsInitial.channels, new RegExp(CHANNEL_A));

        await optionsPage.locator('#strictCap').click();
        await optionsPage.waitForFunction(() =>
            document.getElementById('strictCap').getAttribute('aria-checked') === 'true');
        const strictOn = await readStoredSettings(optionsPage);
        assert.equal(strictOn.sync.strictCap, true);
        assert.equal(strictOn.local.strictCap, true);

        await optionsPage.locator('#strictCap').click();
        await optionsPage.waitForFunction(() =>
            document.getElementById('strictCap').getAttribute('aria-checked') === 'false');
        const strictOff = await readStoredSettings(optionsPage);
        assert.equal(strictOff.sync.strictCap, false);
        assert.equal(strictOff.local.strictCap, false);

        await optionsPage.locator('#channelOverrides .remove-button').click();
        await optionsPage.waitForFunction(() =>
            document.getElementById('channelOverrides').textContent.trim() === 'No skipped channels.');
        const removedStored = await readStoredSettings(optionsPage);
        assert.deepEqual(removedStored.sync.disabledChannels, []);
        assert.deepEqual(removedStored.local.disabledChannels, []);
        await optionsPage.close();

        // Back on the original channel, forcing resumes now that its override
        // was removed.
        await page.bringToFront();
        await page.evaluate((channelId) => window.__ytmqSetChannel(channelId), CHANNEL_A);
        await waitForStatus(page, {
            state: 'active',
            targetQuality: 'hd1080',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_A
        });

        // A channel skipped when both identities were known is stored by its
        // handle and still matches a later page that only exposes the handle.
        await page.evaluate(() => window.__ytmqSetChannelHandle('@TestHandle'));
        await waitForStatus(page, {
            state: 'active',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_A,
            channelHandle: '@TestHandle'
        });
        await popupPage.bringToFront();
        await waitForPopupState(popupPage, 'active');
        await popupPage.locator('#toggleChannelOverride').click();
        await waitForStatus(page, {
            state: 'excluded',
            reason: 'channel-excluded',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_A
        });
        const handleStored = await readStoredSettings(popupPage);
        assert.deepEqual(handleStored.sync.disabledChannels, ['@TestHandle']);
        assert.deepEqual(handleStored.local.disabledChannels, ['@TestHandle']);

        await page.bringToFront();
        await page.evaluate(() => {
            window.__ytmqSetChannelHandle('');
            window.__ytmqSetChannel('@TestHandle');
        });
        await waitForStatus(page, {
            state: 'excluded',
            reason: 'channel-excluded',
            videoId: 'SECONDVIDEO',
            channelId: '@TestHandle'
        });

        await popupPage.bringToFront();
        await popupPage.waitForFunction(() =>
            document.getElementById('toggleChannelOverride').getAttribute('aria-pressed') === 'true');
        await popupPage.locator('#toggleChannelOverride').click();
        await page.bringToFront();
        await page.evaluate((channelId) => window.__ytmqSetChannel(channelId), CHANNEL_A);
        await waitForStatus(page, {
            state: 'active',
            targetQuality: 'hd1080',
            videoId: 'SECONDVIDEO',
            channelId: CHANNEL_A
        });

        // Diagnostics copy a sanitized JSON snapshot to the clipboard.
        await popupPage.bringToFront();
        await waitForPopupState(popupPage, 'active');
        await popupPage.locator('#copyDiagnostics').click();
        await popupPage.waitForFunction(() =>
            document.getElementById('footerText').textContent === 'Diagnostics copied to clipboard');
        const diagnostics = await popupPage.evaluate(async () => JSON.parse(await navigator.clipboard.readText()));
        assert.equal(diagnostics.extension, 'force-youtube-resolution');
        assert.equal(diagnostics.version, manifest.version);
        assert.equal(diagnostics.tab, 'youtube');
        assert.deepEqual(diagnostics.settings, {
            enabled: true,
            maxQuality: '1080',
            strictCap: false,
            disabledChannels: [],
            disabledVideos: []
        });
        assert.equal(diagnostics.status.state, 'active');
        assert.equal(diagnostics.status.videoId, 'SECONDVIDEO');
        assert.equal(diagnostics.status.channelId, CHANNEL_A);

        // The UI toggle turns forcing off and on and is mirrored to storage.
        await popupPage.locator('#toggle').click();
        await popupPage.waitForFunction(async () => {
            const synced = await chrome.storage.sync.get('enabled');
            const local = await chrome.storage.local.get('enabled');
            return synced.enabled === false && local.enabled === false;
        });
        await waitForStatus(page, { state: 'disabled', enabled: false });
        await waitForQuality(page, 'default');

        const beforeDisabledChange = await playerCallCount(page);
        await page.evaluate(() => window.__ytmqSetQuality('hd720'));
        await page.waitForTimeout(1200);
        assert.equal(await page.evaluate(() => window.__ytmqQuality), 'hd720');
        assert.equal(await playerCallCount(page), beforeDisabledChange, 'disabled extension must not call the player');

        await popupPage.locator('#toggle').click();
        await popupPage.waitForFunction(async () => {
            const synced = await chrome.storage.sync.get('enabled');
            const local = await chrome.storage.local.get('enabled');
            return synced.enabled === true && local.enabled === true;
        });
        await waitForQuality(page, 'hd1080', 15000);
        await waitForStatus(page, { state: 'active', enabled: true, targetQuality: 'hd1080' });

        // SPA navigation is picked up and the new video is forced again.
        await page.evaluate(() => window.__ytmqNavigate('/watch?v=THIRDVIDEO1'));
        await waitForStatus(page, { videoId: 'THIRDVIDEO1' });
        await waitForQuality(page, 'hd1080', 15000);

        // Leaving a video page deactivates the extension without touching the player.
        await page.evaluate(() => window.__ytmqNavigate('/'));
        await waitForStatus(page, { state: 'inactive', reason: 'not-video' });

        // A strict cap on a freshly opened video must not touch a player the
        // extension never controlled, even after applying quality earlier.
        await page.evaluate(() => window.__ytmqSetAvailable(['hd1080', 'hd720', 'large', 'medium']));
        await setStorage(popupPage, { maxQuality: '144', strictCap: true });
        await page.waitForTimeout(250);
        const beforeStrictNav = await playerCallCount(page);
        await page.evaluate(() => window.__ytmqNavigate('/watch?v=STRICTVIDEO1'));
        await waitForStatus(page, {
            state: 'waiting',
            reason: 'strict-cap-unmet',
            videoId: 'STRICTVIDEO1'
        });
        await page.waitForTimeout(700);
        assert.equal(await playerCallCount(page), beforeStrictNav,
            'strict cap on a new video must not call the player');
        await page.evaluate(() => window.__ytmqSetAvailable([
            'auto', 'highres', 'hd2160', 'hd1440', 'hd1080', 'hd720',
            'large', 'medium', 'small', 'tiny'
        ]));
        await setStorage(popupPage, { maxQuality: '1080', strictCap: false });
        await waitForStatus(page, {
            state: 'active',
            targetQuality: 'hd1080',
            videoId: 'STRICTVIDEO1'
        });

        // Invalid stored values are normalized on both sides.
        await page.evaluate(() => window.__ytmqNavigate('/watch?v=FOURTHVIDEO1'));
        await waitForQuality(page, 'hd1080', 15000);
        await setStorage(popupPage, { maxQuality: '"><img src=x onerror=alert(1)>' });
        await page.waitForFunction(() => window.__ytmqRangeCalls('highres').length > 0, null, { timeout: 15000 });
        await waitForQuality(page, 'highres');
        await waitForStatus(page, { state: 'active', targetQuality: 'highres', preference: 'highest' });
        const sanitizedStored = await readStoredSettings(popupPage);
        assert.equal(sanitizedStored.sync.maxQuality, '"><img src=x onerror=alert(1)>');
        assert.equal(sanitizedStored.local.maxQuality, '"><img src=x onerror=alert(1)>');

        // Embedded players on third-party pages must be enforced inside the iframe.
        await setStorage(popupPage, { maxQuality: '1080' });

        const embedHostHtml = '<!DOCTYPE html><html><head><title>Host page</title></head>' +
            '<body><iframe id="yt" style="width:640px;height:360px" ' +
            'src="https://www.youtube.com/embed/EMBEDVIDEO77" allowfullscreen></iframe></body></html>';
        await context.route('https://embed-host.test/**', async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: embedHostHtml
            });
        });

        const host = await context.newPage();
        const hostErrors = [];
        host.on('pageerror', (error) => hostErrors.push(String(error)));
        await host.goto('https://embed-host.test/watch', { waitUntil: 'domcontentloaded' });

        const embedHandle = await host.waitForSelector('iframe#yt');
        const embedFrame = await embedHandle.contentFrame();
        assert.ok(embedFrame, 'embed player frame should be loaded');
        await embedFrame.waitForFunction(() => window.__ytmqQuality === 'hd1080', null, { timeout: 15000 });
        await embedFrame.waitForFunction(() => {
            const status = window.__ytmqLastStatus && window.__ytmqLastStatus();
            return Boolean(status && status.state === 'active' && status.videoId === 'EMBEDVIDEO77' &&
                status.targetQuality === 'hd1080' && status.channelId === 'UC1234567890123456789012');
        }, null, { timeout: 15000 });

        // Channel overrides also apply to embedded players.
        await setStorage(popupPage, { disabledChannels: [CHANNEL_A] });
        await embedFrame.waitForFunction(() => {
            const status = window.__ytmqLastStatus && window.__ytmqLastStatus();
            return Boolean(status && status.state === 'excluded' && status.reason === 'channel-excluded' &&
                status.channelId === 'UC1234567890123456789012');
        }, null, { timeout: 15000 });
        await setStorage(popupPage, { disabledChannels: [] });
        await embedFrame.waitForFunction(() => {
            const status = window.__ytmqLastStatus && window.__ytmqLastStatus();
            return Boolean(status && status.state === 'active' && status.videoId === 'EMBEDVIDEO77' &&
                status.targetQuality === 'hd1080');
        }, null, { timeout: 15000 });

        assert.deepEqual(hostErrors.filter((entry) => !/favicon/i.test(entry)), []);
        await host.close();

        // A forged page status must be treated as untrusted data, never markup.
        await page.bringToFront();
        await page.evaluate(() => {
            window.postMessage({
                channel: 'youtube-max-quality',
                v: 1,
                type: 'YTMQ_STATUS',
                status: {
                    state: 'active',
                    enabled: true,
                    preference: '1080',
                    targetQuality: 'hd1080',
                    currentQuality: '<img src=x onerror=alert(1)>',
                    availableHeights: ['hd1080'],
                    videoId: '<svg onload=alert(1)>',
                    channelId: '<img src=x onerror=alert(1)>'
                }
            }, location.origin);
        });
        await popupPage.bringToFront();
        await popupPage.waitForTimeout(400);
        const injectionCheck = await popupPage.evaluate(() => ({
            images: document.querySelectorAll('img[src="x"]').length,
            svgs: document.querySelectorAll('svg').length,
            bodyText: document.body.textContent,
            state: document.getElementById('statusCard').dataset.state
        }));
        assert.equal(injectionCheck.images, 0);
        assert.equal(injectionCheck.svgs, 0);
        assert.equal(injectionCheck.bodyText.includes('onerror'), false);
        assert.equal(injectionCheck.bodyText.includes('alert'), false);
        assert.notEqual(injectionCheck.state, undefined);

        const rendererErrors = await page.evaluate(() => window.__ytmqErrors);
        assert.deepEqual(rendererErrors, []);
        assert.deepEqual(pageErrors.filter((entry) => !/favicon|ERR_FAILED/i.test(entry)), []);
    } finally {
        await context.close();
    }
});
