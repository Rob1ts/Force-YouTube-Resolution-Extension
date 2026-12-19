/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - settings storage helper.
 *
 * Shared by the content script, popup, options page and background command
 * handler. Settings live in storage.sync when the browser provides it and are
 * mirrored to storage.local so older builds and browsers without sync still
 * have a working copy. Untrusted values are always passed through core.
 */
(function (root, factory) {
    'use strict';

    const isCommonJs = typeof module === 'object' && module.exports;
    const core = isCommonJs && typeof require === 'function'
        ? require('./core.js')
        : root.YTMaxQualityCore;
    const api = core ? factory(core) : null;

    if (isCommonJs) {
        module.exports = api;
    }
    if (root && api) {
        root.YTMaxQualityStorage = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
    'use strict';

    const SETTINGS_KEYS = Object.freeze([
        'enabled',
        'maxQuality',
        'strictCap',
        'disabledChannels',
        'disabledVideos'
    ]);

    function hasAnySetting(raw) {
        if (!raw || typeof raw !== 'object') return false;
        for (let index = 0; index < SETTINGS_KEYS.length; index += 1) {
            if (Object.prototype.hasOwnProperty.call(raw, SETTINGS_KEYS[index])) return true;
        }
        return false;
    }

    function pickSettings(rawSettings) {
        const settings = core.sanitizeSettings(rawSettings);
        return {
            enabled: settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: settings.disabledChannels.slice(),
            disabledVideos: settings.disabledVideos.slice()
        };
    }

    async function readArea(area) {
        if (!area || typeof area.get !== 'function') return null;
        try {
            const stored = await area.get(SETTINGS_KEYS);
            return hasAnySetting(stored) ? core.sanitizeSettings(stored) : null;
        } catch (_) {
            return null;
        }
    }

    async function readSettings(api) {
        const storage = api && api.storage ? api.storage : null;

        if (storage && storage.sync) {
            const synced = await readArea(storage.sync);
            if (synced) return { settings: synced, source: 'sync' };
        }

        if (storage && storage.local) {
            const local = await readArea(storage.local);
            if (local) {
                /*
                 * First run after upgrading from a local-only build: seed sync
                 * from the existing local settings without risking the read
                 * result if sync is temporarily unavailable.
                 */
                if (storage.sync && typeof storage.sync.set === 'function') {
                    try {
                        await storage.sync.set(pickSettings(local));
                    } catch (_) { /* Keep the local settings working. */ }
                }
                return { settings: local, source: 'local' };
            }
        }

        return { settings: core.sanitizeSettings(core.DEFAULT_SETTINGS), source: 'default' };
    }

    async function writeSettings(api, rawSettings) {
        const settings = core.sanitizeSettings(rawSettings);
        const payload = pickSettings(settings);
        const storage = api && api.storage ? api.storage : null;
        const targets = [];

        if (storage && storage.sync && typeof storage.sync.set === 'function') {
            targets.push({
                name: 'sync',
                promise: Promise.resolve().then(function () {
                    return storage.sync.set(payload);
                })
            });
        }
        if (storage && storage.local && typeof storage.local.set === 'function') {
            targets.push({
                name: 'local',
                promise: Promise.resolve().then(function () {
                    return storage.local.set(payload);
                })
            });
        }

        if (targets.length === 0) {
            throw new Error('Extension storage is unavailable');
        }

        const results = await Promise.allSettled(targets.map(function (target) {
            return target.promise;
        }));
        const completed = { sync: false, local: false };
        let firstError = null;

        results.forEach(function (result, index) {
            if (result.status === 'fulfilled') {
                completed[targets[index].name] = true;
            } else if (!firstError) {
                firstError = result.reason;
            }
        });

        if (!completed.sync && !completed.local) {
            throw firstError || new Error('Could not save settings');
        }

        return { settings: settings, completed: completed };
    }

    function settingsFromChanges(current, changes) {
        const base = core.sanitizeSettings(current);
        if (!changes || typeof changes !== 'object') return base;

        const merged = {
            enabled: base.enabled,
            maxQuality: base.maxQuality,
            strictCap: base.strictCap,
            disabledChannels: base.disabledChannels,
            disabledVideos: base.disabledVideos
        };

        SETTINGS_KEYS.forEach(function (key) {
            if (!Object.prototype.hasOwnProperty.call(changes, key)) return;
            const change = changes[key];
            if (change && typeof change === 'object' &&
                Object.prototype.hasOwnProperty.call(change, 'newValue')) {
                merged[key] = change.newValue;
            }
        });

        return core.sanitizeSettings(merged);
    }

    function shouldAcceptArea(areaName, api) {
        if (areaName === 'local') return true;
        return areaName === 'sync' && Boolean(
            api && api.storage && api.storage.sync && typeof api.storage.sync.get === 'function'
        );
    }

    function toggleEnabled(rawSettings) {
        const settings = core.sanitizeSettings(rawSettings);
        return core.sanitizeSettings({
            enabled: !settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: settings.disabledChannels,
            disabledVideos: settings.disabledVideos
        });
    }

    return Object.freeze({
        SETTINGS_KEYS: SETTINGS_KEYS,
        hasAnySetting: hasAnySetting,
        pickSettings: pickSettings,
        readSettings: readSettings,
        writeSettings: writeSettings,
        settingsFromChanges: settingsFromChanges,
        shouldAcceptArea: shouldAcceptArea,
        toggleEnabled: toggleEnabled
    });
});
