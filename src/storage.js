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
/**
 * @param {{ YTMaxQualityCore?: CoreApiLike, YTMaxQualityStorage?: StorageHelperLike }} root
 * @param {(core: CoreApiLike) => StorageHelperLike} factory
 */
(function (root, factory) {
    'use strict';

    const isCommonJs = typeof module === 'object' && module.exports;
    /** @type {CoreApiLike | undefined} */
    const core = isCommonJs && typeof require === 'function'
        ? /** @type {CoreApiLike} */ (require('./core.js'))
        : root.YTMaxQualityCore;
    /** @type {StorageHelperLike | null} */
    const api = core ? factory(core) : null;

    if (isCommonJs && module) {
        module.exports = api;
    }
    if (root && api) {
        root.YTMaxQualityStorage = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, /** @param {CoreApiLike} core */ function (core) {
    'use strict';

    const SETTINGS_KEYS = Object.freeze([
        'enabled',
        'maxQuality',
        'strictCap',
        'disabledChannels',
        'disabledVideos'
    ]);

    /*
     * Internal bookkeeping stored only in storage.local. They are intentionally
     * not part of the user-facing settings object and are not mirrored to sync.
     *
     * SYNC_PENDING_KEY marks a local value that could not be mirrored to sync
     * yet; reads prefer it and retry the mirror instead of silently reverting to
     * an older synced value. SYNC_SEEDED_KEY marks that legacy local settings
     * were already copied into an empty sync area once, so intentionally
     * clearing sync later does not repopulate it from stale local data.
     */
    const SYNC_PENDING_KEY = 'syncPending';
    const SYNC_SEEDED_KEY = 'syncSeeded';
    const READ_KEYS = Object.freeze(SETTINGS_KEYS.concat([SYNC_PENDING_KEY, SYNC_SEEDED_KEY]));

    /** @param {unknown} raw */
    function hasAnySetting(raw) {
        if (!raw || typeof raw !== 'object') return false;
        for (let index = 0; index < SETTINGS_KEYS.length; index += 1) {
            if (Object.prototype.hasOwnProperty.call(raw, SETTINGS_KEYS[index])) return true;
        }
        return false;
    }

    /**
     * @param {unknown} rawSettings
     * @returns {Settings}
     */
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

    /*
     * Distinguish a failed read from a genuinely empty area. Treating a
     * transient get() failure as "sync is empty" used to seed sync with older
     * local settings and overwrite newer data from another device.
     */
    /**
     * @param {StorageAreaLike | null | undefined} area
     * @returns {Promise<AreaReadResult>}
     */
    async function readArea(area) {
        /** @type {AreaReadResult} */
        const failed = { ok: false, settings: null, pendingSync: false, syncSeeded: false };
        if (!area || typeof area.get !== 'function') return failed;
        try {
            const stored = await area.get(READ_KEYS);
            return {
                ok: true,
                settings: hasAnySetting(stored) ? core.sanitizeSettings(stored) : null,
                pendingSync: Boolean(stored && stored[SYNC_PENDING_KEY] === true),
                syncSeeded: Boolean(stored && stored[SYNC_SEEDED_KEY] === true)
            };
        } catch (_) {
            return failed;
        }
    }

    /**
     * @param {ExtensionApiLike | null | undefined} api
     * @returns {Promise<{ settings: Settings, source: string }>}
     */
    async function readSettings(api) {
        const storage = api && api.storage ? api.storage : null;
        const syncArea = storage && storage.sync && typeof storage.sync.get === 'function'
            ? storage.sync
            : null;
        const localArea = storage && storage.local && typeof storage.local.get === 'function'
            ? storage.local
            : null;
        /** @type {AreaReadResult} */
        const emptyLocal = { ok: false, settings: null, pendingSync: false, syncSeeded: false };
        const local = localArea
            ? await readArea(localArea)
            : emptyLocal;

        /*
         * A pending marker means local holds the newest write because the sync
         * mirror failed. Prefer it and heal sync instead of reading stale sync.
         */
        if (local.ok && local.pendingSync && local.settings) {
            if (syncArea && typeof syncArea.set === 'function') {
                try {
                    await syncArea.set(pickSettings(local.settings));
                    if (localArea && typeof localArea.set === 'function') {
                        await localArea.set({ [SYNC_PENDING_KEY]: false });
                    }
                } catch (_) { /* Keep the local settings working and retry next read. */ }
            }
            return { settings: local.settings, source: 'local' };
        }

        if (syncArea) {
            const synced = await readArea(syncArea);
            if (synced.ok && synced.settings) {
                return { settings: synced.settings, source: 'sync' };
            }

            if (local.ok && local.settings) {
                /*
                 * First run after upgrading from a local-only build: seed sync
                 * from existing local settings only when the sync read itself
                 * succeeded and returned an empty area, and only once. A failed
                 * sync read must never overwrite newer remote settings.
                 */
                if (synced.ok && !local.syncSeeded && typeof syncArea.set === 'function') {
                    try {
                        await syncArea.set(pickSettings(local.settings));
                        if (localArea && typeof localArea.set === 'function') {
                            await localArea.set({ [SYNC_SEEDED_KEY]: true });
                        }
                    } catch (_) { /* Keep the local settings working. */ }
                }
                return { settings: local.settings, source: 'local' };
            }
        } else if (local.ok && local.settings) {
            return { settings: local.settings, source: 'local' };
        }

        return { settings: core.sanitizeSettings(core.DEFAULT_SETTINGS), source: 'default' };
    }

    /**
     * @param {ExtensionApiLike | null | undefined} api
     * @param {unknown} rawSettings
     * @returns {Promise<{ settings: Settings, completed: { sync: boolean, local: boolean }, partial: boolean }>}
     */
    async function writeSettings(api, rawSettings) {
        const settings = core.sanitizeSettings(rawSettings);
        const payload = pickSettings(settings);
        const storage = api && api.storage ? api.storage : null;
        const syncArea = storage && storage.sync && typeof storage.sync.set === 'function'
            ? storage.sync
            : null;
        const localArea = storage && storage.local && typeof storage.local.set === 'function'
            ? storage.local
            : null;
        const completed = { sync: false, local: false };
        const attempted = { sync: false, local: false };
        /** @type {unknown} */
        let firstError = null;

        if (!syncArea && !localArea) {
            throw new Error('Extension storage is unavailable');
        }

        /*
         * Write sync first so the local mirror can record whether sync still
         * needs to be retried. When sync is unavailable the local write is the
         * only target and is not considered partial.
         */
        if (syncArea) {
            attempted.sync = true;
            try {
                await syncArea.set(payload);
                completed.sync = true;
            } catch (error) {
                firstError = error || firstError;
            }
        }

        if (localArea) {
            attempted.local = true;
            try {
                const localPayload = Object.assign({}, payload, {
                    [SYNC_PENDING_KEY]: Boolean(syncArea && !completed.sync)
                });
                await localArea.set(localPayload);
                completed.local = true;
            } catch (error) {
                if (!firstError) firstError = error;
            }
        }

        if (!completed.sync && !completed.local) {
            throw firstError || new Error('Could not save settings');
        }

        const partial = (attempted.sync && !completed.sync) ||
            (attempted.local && !completed.local);
        return { settings: settings, completed: completed, partial: partial };
    }

    /**
     * @param {unknown} current
     * @param {unknown} changes
     * @returns {Settings}
     */
    function settingsFromChanges(current, changes) {
        const base = core.sanitizeSettings(current);
        if (!changes || typeof changes !== 'object') return base;

        /** @type {Record<string, unknown>} */
        const merged = {
            enabled: base.enabled,
            maxQuality: base.maxQuality,
            strictCap: base.strictCap,
            disabledChannels: base.disabledChannels,
            disabledVideos: base.disabledVideos
        };
        const rawChanges = /** @type {Record<string, unknown>} */ (changes);

        SETTINGS_KEYS.forEach(function (key) {
            if (!Object.prototype.hasOwnProperty.call(rawChanges, key)) return;
            const change = rawChanges[key];
            if (change && typeof change === 'object' &&
                Object.prototype.hasOwnProperty.call(change, 'newValue')) {
                merged[key] = /** @type {Record<string, unknown>} */ (change).newValue;
            }
        });

        return core.sanitizeSettings(merged);
    }

    /**
     * @param {string} areaName
     * @param {ExtensionApiLike | null | undefined} api
     */
    function shouldAcceptArea(areaName, api) {
        if (areaName === 'local') return true;
        return areaName === 'sync' && Boolean(
            api && api.storage && api.storage.sync && typeof api.storage.sync.get === 'function'
        );
    }

    /**
     * @param {unknown} rawSettings
     * @returns {Settings}
     */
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
