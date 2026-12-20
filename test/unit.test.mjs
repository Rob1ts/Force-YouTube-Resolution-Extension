/* SPDX-License-Identifier: GPL-3.0-only */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const core = require('../src/core.js');

test('quality levels are ordered by height and cover YouTube identifiers', () => {
    assert.equal(core.QUALITY_LEVELS[0].id, 'highres');
    assert.equal(core.QUALITY_LEVELS.at(-1).id, 'tiny');
    assert.ok(core.QUALITY_LEVELS.some((level) => level.id === 'hd2880'));
    assert.deepEqual(
        core.QUALITY_LEVELS.map((level) => level.height),
        [...core.QUALITY_LEVELS.map((level) => level.height)].sort((a, b) => b - a)
    );
});

test('normalizeAvailableLevels filters auto, unknown ids, duplicates and sorts by height', () => {
    const levels = core.normalizeAvailableLevels([
        'auto',
        'hd720',
        'bogus',
        'hd2160',
        'hd720',
        null,
        'hd1080',
        'hd1440'
    ]);

    assert.deepEqual(levels.map((level) => level.id), ['hd2160', 'hd1440', 'hd1080', 'hd720']);
});

test('normalizeAvailableLevels accepts normalized objects and numeric heights at boundaries', () => {
    const levels = core.normalizeAvailableLevels([
        { id: 'hd2160', height: 2160 },
        'hd1440',
        1080,
        { height: 720 },
        { id: 'auto' },
        { nope: true },
        NaN
    ]);

    assert.deepEqual(levels.map((level) => level.id), ['hd2160', 'hd1440', 'hd1080', 'hd720']);
    assert.deepEqual(levels.map((level) => level.height), [2160, 1440, 1080, 720]);
});

test('sanitizeStatus can round-trip its own availableHeights output', () => {
    const first = core.sanitizeStatus({
        state: 'active',
        enabled: true,
        preference: '1080',
        targetQuality: 'hd1080',
        currentQuality: 'hd1080',
        availableHeights: ['hd2160', 'hd1440', 'hd1080'],
        videoId: 'dQw4w9WgXcQ'
    });
    const second = core.sanitizeStatus(first);

    assert.deepEqual(second.availableHeights, [2160, 1440, 1080]);
    assert.equal(second.targetQuality, 'hd1080');
});

test('highest preference selects the highest real quality regardless of array order', () => {
    const choice = core.chooseQuality(['medium', 'hd1080', 'highres', 'auto', 'hd2160'], 'highest');
    assert.equal(choice.level.id, 'highres');
    assert.equal(choice.level.height, 4320);
    assert.equal(choice.exact, true);
    assert.equal(choice.limitHeight, null);
});

test('a specific ceiling picks the exact quality when available', () => {
    const choice = core.chooseQuality(['hd2160', 'hd1440', 'hd1080', 'hd720', 'large'], '1080');
    assert.equal(choice.level.id, 'hd1080');
    assert.equal(choice.exact, true);
    assert.equal(choice.aboveLimit, false);
});

test('a missing ceiling falls back to the highest quality below it', () => {
    const choice = core.chooseQuality(['hd2160', 'hd1080', 'hd720', 'large'], '1440');
    assert.equal(choice.level.id, 'hd1080');
    assert.equal(choice.exact, false);
    assert.equal(choice.aboveLimit, false);
    assert.equal(choice.limitHeight, 1440);
});

test('a ceiling below every offered quality chooses the lowest available', () => {
    const choice = core.chooseQuality(['hd1080', 'hd720', 'large', 'medium'], '144');
    assert.equal(choice.level.id, 'medium');
    assert.equal(choice.level.height, 360);
    assert.equal(choice.exact, false);
    assert.equal(choice.aboveLimit, true);
});

test('a high ceiling above every offered quality chooses the best available', () => {
    const choice = core.chooseQuality(['hd1080', 'hd720'], '4320');
    assert.equal(choice.level.id, 'hd1080');
    assert.equal(choice.exact, false);
    assert.equal(choice.aboveLimit, false);
});

test('empty or invalid quality lists produce no target', () => {
    for (const input of [null, undefined, [], ['auto'], ['unknown'], 'hd1080', 42]) {
        const choice = core.chooseQuality(input, 'highest');
        assert.equal(choice.level, null);
    }
});

test('sanitizeSettings validates untrusted storage values', () => {
    assert.deepEqual(core.sanitizeSettings({ enabled: false, maxQuality: '720' }), {
        enabled: false,
        maxQuality: '720',
        strictCap: false,
        disabledChannels: [],
        disabledVideos: []
    });
    assert.deepEqual(core.sanitizeSettings({ enabled: 'false', maxQuality: '4k', strictCap: 'yes' }), {
        enabled: true,
        maxQuality: 'highest',
        strictCap: false,
        disabledChannels: [],
        disabledVideos: []
    });
    assert.deepEqual(core.sanitizeSettings(null), {
        enabled: true,
        maxQuality: 'highest',
        strictCap: false,
        disabledChannels: [],
        disabledVideos: []
    });
});

test('sanitizeSettings keeps only valid deduplicated video and channel overrides', () => {
    const settings = core.sanitizeSettings({
        enabled: true,
        maxQuality: '1080',
        strictCap: true,
        disabledVideos: [
            'dQw4w9WgXcQ', 'dQw4w9WgXcQ', '<script>', 'abc', '', null, 42,
            'a'.repeat(33), 'short_1'
        ],
        disabledChannels: [
            'UC1234567890123456789012',
            'UC1234567890123456789012',
            '@ValidHandle',
            '@ab',
            'not-a-channel',
            '/channel/UC1234567890123456789012',
            null
        ]
    });

    assert.equal(settings.strictCap, true);
    assert.deepEqual(settings.disabledVideos, ['dQw4w9WgXcQ', 'abc', 'short_1']);
    assert.deepEqual(settings.disabledChannels, ['UC1234567890123456789012', '@ValidHandle']);
});

test('sanitizeSettings caps override list length', () => {
    const disabledVideos = Array.from({ length: 260 }, (_, index) => `video_${index}`);
    const disabledChannels = Array.from({ length: 260 }, (_, index) =>
        `UC${String(index).padStart(22, '0')}`);
    const settings = core.sanitizeSettings({ disabledVideos, disabledChannels });

    assert.equal(settings.disabledVideos.length, 200);
    assert.equal(settings.disabledChannels.length, 200);
    assert.equal(settings.disabledVideos[0], 'video_0');
    assert.equal(settings.disabledVideos[199], 'video_199');
});

test('channel identifiers accept only canonical IDs or handles', () => {
    assert.equal(core.sanitizeChannelId('UC1234567890123456789012'), 'UC1234567890123456789012');
    assert.equal(core.sanitizeChannelId('UC123456789012345678901'), null);
    assert.equal(core.sanitizeChannelId('UC12345678901234567890123'), null);
    assert.equal(core.sanitizeChannelId('@ValidHandle'), '@ValidHandle');
    assert.equal(core.sanitizeChannelId('@ab'), null);
    assert.equal(core.sanitizeChannelId('@handle"><img>'), null);
    assert.equal(core.sanitizeChannelId(null), null);
});

test('channel exclusions match both canonical IDs and handles', () => {
    const canonical = 'UC1234567890123456789012';
    const handle = '@ValidHandle';
    const handleSettings = { disabledChannels: [handle] };
    const canonicalSettings = { disabledChannels: [canonical] };

    // A channel skipped while only its @handle was available still matches
    // once the page exposes the canonical id, and vice versa.
    assert.equal(core.getExclusionReason(handleSettings, 'video', canonical, handle), 'channel-excluded');
    assert.equal(core.getExclusionReason(canonicalSettings, 'video', canonical, handle), 'channel-excluded');
    assert.equal(core.getExclusionReason(handleSettings, 'video', canonical, null), null);
    assert.equal(core.findChannelOverride(handleSettings, canonical, handle), handle);
    assert.equal(core.findChannelOverride(canonicalSettings, canonical, handle), canonical);
    assert.equal(core.findChannelOverride(handleSettings, canonical, null), null);
    assert.equal(core.getExclusionReason({ disabledChannels: ['@ab'] }, 'video', '@ab', '@ab'), null);
});

test('exclusions prefer an explicit video override and ignore malformed IDs', () => {
    const settings = {
        disabledVideos: ['dQw4w9WgXcQ'],
        disabledChannels: ['UC1234567890123456789012']
    };

    assert.equal(core.getExclusionReason(settings, 'dQw4w9WgXcQ', 'UC1234567890123456789012'), 'video-excluded');
    assert.equal(core.getExclusionReason(settings, 'otherVideo', 'UC1234567890123456789012'), 'channel-excluded');
    assert.equal(core.getExclusionReason(settings, 'otherVideo', 'UC0000000000000000000000'), null);
    assert.equal(core.getExclusionReason(settings, '<bad>', '<bad>'), null);
    assert.equal(core.getExclusionReason(null, 'dQw4w9WgXcQ', 'UC1234567890123456789012'), null);
});

test('settingsEqual compares normalized settings', () => {
    assert.equal(core.settingsEqual(
        { enabled: true, maxQuality: '1080' },
        { enabled: true, maxQuality: '1080', strictCap: false, disabledVideos: [], disabledChannels: [] }
    ), true);
    assert.equal(core.settingsEqual(
        { disabledVideos: ['dQw4w9WgXcQ', 'dQw4w9WgXcQ'] },
        { disabledVideos: ['dQw4w9WgXcQ'] }
    ), true);
    assert.equal(core.settingsEqual(
        { disabledVideos: ['dQw4w9WgXcQ'] },
        { disabledVideos: ['dQw4w9WgXcQ', 'abc'] }
    ), false);
    assert.equal(core.settingsEqual({ strictCap: false }, { strictCap: true }), false);
});

test('strict cap refuses every quality above the selected ceiling', () => {
    const strict = core.chooseQuality(['hd1080', 'hd720', 'large', 'medium'], '144', true);
    assert.equal(strict.level, null);
    assert.equal(strict.exact, false);
    assert.equal(strict.aboveLimit, true);
    assert.equal(strict.limitHeight, 144);

    const relaxed = core.chooseQuality(['hd1080', 'hd720', 'large', 'medium'], '144', false);
    assert.equal(relaxed.level.id, 'medium');
    assert.equal(relaxed.exact, false);
    assert.equal(relaxed.aboveLimit, true);

    const strictHighest = core.chooseQuality(['hd1080'], 'highest', true);
    assert.equal(strictHighest.level.id, 'hd1080');
    assert.equal(strictHighest.exact, true);
    assert.equal(strictHighest.aboveLimit, false);
});

test('sanitizeStatus rebuilds every field and rejects injected markup', () => {
    const status = core.sanitizeStatus({
        state: 'active"><img src=x onerror=alert(1)>',
        enabled: true,
        preference: '9000',
        targetQuality: 'hd1080',
        currentQuality: '<script>alert(1)</script>',
        availableHeights: ['hd2160', 'hd1440', 'bogus', 99999999],
        videoId: '"><svg onload=alert(1)>',
        reason: 'evil',
        updatedAt: 'now'
    }, 1234567890);

    assert.deepEqual(status, {
        state: 'waiting',
        enabled: true,
        preference: 'highest',
        targetQuality: 'hd1080',
        targetHeight: 1080,
        currentQuality: null,
        currentHeight: null,
        availableHeights: [2160, 1440],
        videoId: null,
        channelId: null,
        channelHandle: null,
        reason: null,
        updatedAt: 1234567890
    });
});

test('sanitizeStatus accepts auto and clamps video ids', () => {
    const status = core.sanitizeStatus({
        state: 'excluded',
        enabled: true,
        preference: '1080',
        targetQuality: 'hd1080',
        currentQuality: 'auto',
        availableHeights: ['hd1080'],
        videoId: 'dQw4w9WgXcQ',
        channelId: 'UC1234567890123456789012',
        reason: 'channel-excluded'
    });

    assert.equal(status.state, 'excluded');
    assert.equal(status.currentQuality, 'auto');
    assert.equal(status.currentHeight, null);
    assert.equal(status.videoId, 'dQw4w9WgXcQ');
    assert.equal(status.channelId, 'UC1234567890123456789012');
    assert.equal(status.channelHandle, null);
    assert.equal(status.reason, 'channel-excluded');
    assert.equal(status.targetHeight, 1080);
    assert.ok(core.sanitizeVideoId('a'.repeat(33)) === null);

    const handleStatus = core.sanitizeStatus({
        state: 'active',
        channelId: '@ValidHandle'
    });
    assert.equal(handleStatus.channelId, '@ValidHandle');
    assert.equal(handleStatus.channelHandle, '@ValidHandle');

    const aliasStatus = core.sanitizeStatus({
        state: 'active',
        channelId: 'UC1234567890123456789012',
        channelHandle: '@ValidHandle'
    });
    assert.equal(aliasStatus.channelId, 'UC1234567890123456789012');
    assert.equal(aliasStatus.channelHandle, '@ValidHandle');
});

test('strict-cap and exclusion status reasons round-trip', () => {
    for (const state of ['excluded', 'waiting']) {
        for (const reason of ['strict-cap-unmet', 'video-excluded', 'channel-excluded', 'above-limit-fallback']) {
            const status = core.sanitizeStatus({ state, reason });
            assert.equal(status.state, state);
            assert.equal(status.reason, reason);
        }
    }
    assert.equal(core.sanitizeStatus({ reason: 'video-excluded', state: 'excluded' }).channelId, null);
});

test('bridge messages have a fixed envelope and do not permit prototype pollution', () => {
    const payload = JSON.parse('{"__proto__":{"polluted":true},"x":1,"settings":{"enabled":false}}');
    const message = core.createBridgeMessage(core.MESSAGE.CONFIG, payload);

    assert.equal(message.channel, core.CHANNEL);
    assert.equal(message.v, core.PROTOCOL_VERSION);
    assert.equal(message.type, core.MESSAGE.CONFIG);
    assert.equal(message.x, 1);
    assert.equal(message.settings.enabled, false);
    assert.equal({}.polluted, undefined);
    assert.equal(core.isBridgeMessage(message), true);
    assert.equal(core.isBridgeMessage({ channel: core.CHANNEL, v: 99, type: 'x' }), false);
    assert.equal(core.isBridgeMessage(null), false);
});

test('preferences expose labels and heights for the popup', () => {
    assert.equal(core.PREFERENCES[0].value, 'highest');
    assert.equal(core.PREFERENCES[0].label, 'Highest available');
    assert.equal(core.getPreferenceHeight('1080'), 1080);
    assert.equal(core.getPreferenceHeight('highest'), null);
    assert.equal(core.getPreferenceLabel('2160'), '2160p (4K)');
    assert.equal(core.formatQuality('hd2160'), '2160p (4K)');
    assert.equal(core.formatQualityShort('tiny'), '144p');
});

test('apply backoff grows geometrically, caps, and never stalls enforcement', () => {
    assert.equal(core.applyBackoffDelay(0), core.APPLY_BACKOFF.baseMs);
    assert.equal(core.applyBackoffDelay(1), 500);
    assert.equal(core.applyBackoffDelay(2), 1000);
    assert.equal(core.applyBackoffDelay(3), 2000);
    assert.equal(core.applyBackoffDelay(4), 4000);
    assert.equal(core.applyBackoffDelay(5), 8000);
    assert.equal(core.applyBackoffDelay(6), 16000);
    assert.equal(core.applyBackoffDelay(7), core.APPLY_BACKOFF.maxMs);
    assert.equal(core.applyBackoffDelay(50), core.APPLY_BACKOFF.maxMs);

    for (const invalid of [-3, 0.5, NaN, Infinity, 'four', null, undefined]) {
        const delay = core.applyBackoffDelay(invalid);
        assert.ok(Number.isFinite(delay) && delay >= core.APPLY_BACKOFF.baseMs && delay <= core.APPLY_BACKOFF.maxMs);
    }

    assert.ok(core.APPLY_FAILURE_REPORT_MS > 0);
    assert.ok(core.APPLY_BACKOFF.baseMs > 0);
    assert.ok(core.APPLY_BACKOFF.maxMs >= core.APPLY_BACKOFF.baseMs);
});

const storage = require('../src/storage.js');

function createStorageArea(initial, failures) {
    const data = { ...(initial || {}) };
    return {
        data,
        async get(keys) {
            if (failures && failures.get) throw new Error('get failed');
            const wanted = Array.isArray(keys) ? keys : Object.keys(keys || {});
            const result = {};
            for (const key of wanted) {
                if (Object.prototype.hasOwnProperty.call(data, key)) result[key] = data[key];
            }
            return result;
        },
        async set(payload) {
            if (failures && failures.set) throw new Error('set failed');
            Object.assign(data, payload);
        }
    };
}

test('storage reads sync first and falls back to local', async () => {
    const sync = createStorageArea({ enabled: false, maxQuality: '720' });
    const local = createStorageArea({ enabled: true, maxQuality: '1080' });
    const loaded = await storage.readSettings({ storage: { sync, local } });
    assert.equal(loaded.source, 'sync');
    assert.equal(loaded.settings.enabled, false);
    assert.equal(loaded.settings.maxQuality, '720');
    assert.equal(loaded.settings.strictCap, false);

    const emptySync = createStorageArea({});
    const populatedLocal = createStorageArea({
        enabled: true,
        maxQuality: '1440',
        disabledVideos: ['dQw4w9WgXcQ', 'bad id!']
    });
    const migrated = await storage.readSettings({ storage: { sync: emptySync, local: populatedLocal } });
    assert.equal(migrated.source, 'local');
    assert.equal(migrated.settings.maxQuality, '1440');
    assert.deepEqual(migrated.settings.disabledVideos, ['dQw4w9WgXcQ']);
    assert.equal(emptySync.data.maxQuality, '1440');
    assert.deepEqual(emptySync.data.disabledVideos, ['dQw4w9WgXcQ']);

    const defaults = await storage.readSettings({ storage: { sync: createStorageArea({}), local: createStorageArea({}) } });
    assert.equal(defaults.source, 'default');
    assert.deepEqual(defaults.settings, core.sanitizeSettings(core.DEFAULT_SETTINGS));
    assert.equal((await storage.readSettings(null)).source, 'default');
});

test('a failed sync read does not overwrite newer synced settings with local data', async () => {
    const sync = createStorageArea({ maxQuality: '2160' }, { get: true });
    const local = createStorageArea({ maxQuality: '720' });

    const loaded = await storage.readSettings({ storage: { sync, local } });
    assert.equal(loaded.source, 'local');
    assert.equal(loaded.settings.maxQuality, '720');
    assert.equal(sync.data.maxQuality, '2160', 'sync must not be seeded after a failed read');
});

test('one-time migration marker prevents re-seeding sync after it is cleared', async () => {
    const sync = createStorageArea({});
    const local = createStorageArea({ maxQuality: '1440' });

    const first = await storage.readSettings({ storage: { sync, local } });
    assert.equal(first.source, 'local');
    assert.equal(sync.data.maxQuality, '1440');
    assert.equal(local.data.syncSeeded, true);

    for (const key of Object.keys(sync.data)) delete sync.data[key];
    const second = await storage.readSettings({ storage: { sync, local } });
    assert.equal(second.source, 'local');
    assert.equal(sync.data.maxQuality, undefined, 'cleared sync must stay cleared');
});

test('storage writes sanitized settings to sync and local and survives one failed mirror', async () => {
    const sync = createStorageArea({});
    const local = createStorageArea({});
    const result = await storage.writeSettings({ storage: { sync, local } }, {
        enabled: true,
        maxQuality: '1080',
        strictCap: true,
        disabledVideos: ['dQw4w9WgXcQ', 'bad id!'],
        disabledChannels: ['@Handle', '<bad>']
    });

    assert.deepEqual(result.completed, { sync: true, local: true });
    assert.equal(result.partial, false);
    for (const area of [sync, local]) {
        assert.equal(area.data.maxQuality, '1080');
        assert.equal(area.data.strictCap, true);
        assert.deepEqual(area.data.disabledVideos, ['dQw4w9WgXcQ']);
        assert.deepEqual(area.data.disabledChannels, ['@Handle']);
    }

    const failingSync = createStorageArea({}, { set: true });
    const workingLocal = createStorageArea({});
    const degraded = await storage.writeSettings({ storage: { sync: failingSync, local: workingLocal } }, { maxQuality: '720' });
    assert.deepEqual(degraded.completed, { sync: false, local: true });
    assert.equal(degraded.partial, true);
    assert.equal(workingLocal.data.maxQuality, '720');
    assert.equal(workingLocal.data.syncPending, true);

    await assert.rejects(() => storage.writeSettings({ storage: {} }, {}), /storage is unavailable/i);
    await assert.rejects(() => storage.writeSettings({ storage: {
        sync: createStorageArea({}, { set: true }),
        local: createStorageArea({}, { set: true })
    } }, {}), /set failed/);
});

test('a pending local write is preferred over stale sync and healed on the next read', async () => {
    const syncFailures = { set: true };
    const sync = createStorageArea({ maxQuality: '1080' }, syncFailures);
    const local = createStorageArea({ maxQuality: '1080' });

    const result = await storage.writeSettings({ storage: { sync, local } }, { maxQuality: '720' });
    assert.deepEqual(result.completed, { sync: false, local: true });
    assert.equal(local.data.syncPending, true);

    const duringOutage = await storage.readSettings({ storage: { sync, local } });
    assert.equal(duringOutage.source, 'local');
    assert.equal(duringOutage.settings.maxQuality, '720');
    assert.equal(sync.data.maxQuality, '1080');

    syncFailures.set = false;
    const healed = await storage.readSettings({ storage: { sync, local } });
    assert.equal(healed.source, 'local');
    assert.equal(healed.settings.maxQuality, '720');
    assert.equal(sync.data.maxQuality, '720');
    assert.equal(local.data.syncPending, false);

    const next = await storage.readSettings({ storage: { sync, local } });
    assert.equal(next.source, 'sync');
    assert.equal(next.settings.maxQuality, '720');
});

test('storage merges storage change events and accepts local or available sync areas', () => {
    const current = core.sanitizeSettings({ enabled: true, maxQuality: '1080' });
    const changed = storage.settingsFromChanges(current, {
        maxQuality: { oldValue: '1080', newValue: '1440' },
        disabledVideos: { oldValue: [], newValue: ['dQw4w9WgXcQ', 'bad id!'] },
        unrelated: { newValue: 'ignored' }
    });
    assert.equal(changed.maxQuality, '1440');
    assert.deepEqual(changed.disabledVideos, ['dQw4w9WgXcQ']);
    assert.equal(changed.enabled, true);

    const api = { storage: { sync: createStorageArea({}), local: createStorageArea({}) } };
    assert.equal(storage.shouldAcceptArea('local', api), true);
    assert.equal(storage.shouldAcceptArea('sync', api), true);
    assert.equal(storage.shouldAcceptArea('sync', { storage: { local: createStorageArea({}) } }), false);
    assert.equal(storage.shouldAcceptArea('managed', api), false);

    const toggled = storage.toggleEnabled({ enabled: true, maxQuality: '720', strictCap: true });
    assert.equal(toggled.enabled, false);
    assert.equal(toggled.maxQuality, '720');
    assert.equal(toggled.strictCap, true);
    assert.equal(storage.toggleEnabled(toggled).enabled, true);
});

test('settingsFromChanges ignores prototype keys and change objects without newValue', () => {
    const current = core.sanitizeSettings({ enabled: true, strictCap: true });
    const fromProto = JSON.parse('{"__proto__":{"newValue":{"polluted":true}},"enabled":{"oldValue":true}}');
    const next = storage.settingsFromChanges(current, fromProto);
    assert.equal(next.enabled, true);
    assert.equal(next.strictCap, true);
    assert.equal({}.polluted, undefined);
});

test('background command toggles the stored setting and ignores other commands', async () => {
    const areaData = { enabled: true, maxQuality: '1080', strictCap: true };
    const sync = createStorageArea(areaData);
    const local = createStorageArea(areaData);
    let registered = null;
    const previousChrome = globalThis.chrome;
    const previousBrowser = globalThis.browser;
    const backgroundPath = require.resolve('../src/background.js');

    try {
        globalThis.browser = undefined;
        globalThis.chrome = {
            runtime: { id: 'test-extension' },
            storage: { sync, local },
            commands: {
                onCommand: {
                    addListener(listener) {
                        registered = listener;
                    }
                }
            }
        };
        delete require.cache[backgroundPath];
        require(backgroundPath);

        assert.equal(typeof registered, 'function');
        registered('some-other-command');
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sync.data.enabled, true);

        registered(core.COMMAND_TOGGLE);
        for (let attempt = 0; attempt < 20 && sync.data.enabled !== false; attempt += 1) {
            await new Promise((resolve) => setImmediate(resolve));
        }
        assert.equal(sync.data.enabled, false);
        assert.equal(local.data.enabled, false);
        assert.equal(sync.data.maxQuality, '1080');
        assert.equal(sync.data.strictCap, true);

        registered(core.COMMAND_TOGGLE);
        for (let attempt = 0; attempt < 20 && sync.data.enabled !== true; attempt += 1) {
            await new Promise((resolve) => setImmediate(resolve));
        }
        assert.equal(sync.data.enabled, true);
        assert.equal(local.data.enabled, true);
    } finally {
        delete require.cache[backgroundPath];
        globalThis.chrome = previousChrome;
        globalThis.browser = previousBrowser;
    }
});
