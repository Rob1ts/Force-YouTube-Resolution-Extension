/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - isolated content script.
 *
 * Owns extension storage and validates every message that crosses between the
 * extension pages and the page. The main-world bridge never receives extension
 * APIs and the popup never receives raw page data. Status is pushed to open
 * popup ports as it changes instead of being polled once per second.
 */
(function () {
    'use strict';

    const core = /** @type {CoreApiLike} */ (globalThis.YTMaxQualityCore);
    const storage = /** @type {StorageHelperLike} */ (globalThis.YTMaxQualityStorage);

    if (!core || !storage) return;

    const api = /** @type {ExtensionApiLike} */ (globalThis.browser && globalThis.browser.runtime
        ? globalThis.browser
        : globalThis.chrome);

    if (!api || !api.runtime || !api.storage) return;

    const MESSAGE = core.MESSAGE;
    const STATUS_WAIT_MS = 400;
    /** @type {Set<RuntimePortLike>} */
    const openPorts = new Set();

    /** @type {Settings} */
    let settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
    let settingsLoaded = false;
    /** @type {Array<() => void> | null} */
    let pendingStatusWaiters = null;
    /** @type {SanitizedStatus} */
    let lastStatus = core.sanitizeStatus({
        state: settings.enabled ? 'waiting' : 'disabled',
        enabled: settings.enabled,
        preference: settings.maxQuality,
        targetQuality: null,
        currentQuality: null,
        availableHeights: [],
        videoId: null,
        channelId: null,
        reason: settings.enabled ? 'player-missing' : null
    }, Date.now());

    /**
     * @param {string} type
     * @param {unknown} payload
     */
    function postToPage(type, payload) {
        try {
            window.postMessage(core.createBridgeMessage(type, payload), location.origin);
        } catch (_) {
            /* Page is navigating or in an unsupported state. */
        }
    }

    function sendConfig() {
        postToPage(MESSAGE.CONFIG, { settings: settings });
    }

    /*
     * Resolving waiters only when the page's reply arrives keeps status reads
     * fresh. A short timeout means a silent page still produces an answer
     * instead of a hung response.
     */
    function flushStatusWaiters() {
        if (!pendingStatusWaiters) return;
        const waiters = pendingStatusWaiters;
        pendingStatusWaiters = null;
        waiters.forEach(function (resolve) {
            try {
                resolve();
            } catch (_) { /* waiter already gone */ }
        });
    }

    /** @returns {Promise<void>} */
    function requestFreshStatus() {
        return new Promise(function (resolve) {
            if (pendingStatusWaiters) {
                pendingStatusWaiters.push(resolve);
                return;
            }

            pendingStatusWaiters = [resolve];
            postToPage(MESSAGE.REQUEST_STATUS, {});
            setTimeout(flushStatusWaiters, STATUS_WAIT_MS);
        });
    }

    function publicStatus() {
        const status = Object.assign({}, lastStatus);
        status.enabled = settings.enabled;
        status.preference = settings.maxQuality;

        if (!settings.enabled) {
            status.state = 'disabled';
            status.reason = null;
            status.targetQuality = null;
            status.targetHeight = null;
        }

        return status;
    }

    /** @param {RuntimePortLike} port */
    function sendPortStatus(port) {
        try {
            port.postMessage({ type: MESSAGE.STATUS, status: publicStatus() });
        } catch (_) {
            openPorts.delete(port);
        }
    }

    function broadcastStatus() {
        openPorts.forEach(function (port) {
            sendPortStatus(port);
        });
    }

    /** @param {unknown} rawStatus */
    function applyPageStatus(rawStatus) {
        const status = core.sanitizeStatus(rawStatus, Date.now());
        status.enabled = settings.enabled;
        status.preference = settings.maxQuality;

        /*
         * If the user switched the extension off, never display a stale active
         * state even if a message from the page was already in flight.
         */
        if (!settings.enabled) {
            status.state = 'disabled';
            status.reason = null;
            status.targetQuality = null;
            status.targetHeight = null;
        }

        lastStatus = status;
        flushStatusWaiters();
        broadcastStatus();
    }

    /** @param {MessageEvent} event */
    function handlePageMessage(event) {
        if (event.source !== window || event.origin !== location.origin) return;
        if (!core.isBridgeMessage(event.data)) return;

        const data = /** @type {Record<string, unknown>} */ (event.data);

        if (data.type === MESSAGE.PAGE_READY) {
            if (settingsLoaded) {
                sendConfig();
                requestFreshStatus();
            }
            return;
        }

        if (data.type === MESSAGE.STATUS) {
            applyPageStatus(data.status);
        }
    }

    async function loadSettings() {
        try {
            const loaded = await storage.readSettings(api);
            settings = loaded.settings;
        } catch (_) {
            settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
        }

        lastStatus.enabled = settings.enabled;
        lastStatus.preference = settings.maxQuality;
        if (!settings.enabled) {
            lastStatus.state = 'disabled';
            lastStatus.reason = null;
            lastStatus.targetQuality = null;
            lastStatus.targetHeight = null;
        }

        settingsLoaded = true;
        sendConfig();
        broadcastStatus();
        requestFreshStatus();
    }

    /**
     * @param {StorageChanges | null | undefined} changes
     * @param {string} areaName
     */
    function handleStorageChange(changes, areaName) {
        if (!storage.shouldAcceptArea(areaName, api)) return;
        if (!changes || typeof changes !== 'object') return;

        const nextSettings = storage.settingsFromChanges(settings, changes);
        if (core.settingsEqual(nextSettings, settings)) return;

        const wasEnabled = settings.enabled;
        settings = nextSettings;

        if (!settings.enabled) {
            lastStatus.state = 'disabled';
            lastStatus.reason = null;
            lastStatus.targetQuality = null;
            lastStatus.targetHeight = null;
        } else if (!wasEnabled) {
            lastStatus.state = 'waiting';
            lastStatus.reason = 'player-missing';
            lastStatus.targetQuality = null;
            lastStatus.targetHeight = null;
        }

        lastStatus.enabled = settings.enabled;
        lastStatus.preference = settings.maxQuality;
        lastStatus.updatedAt = Date.now();

        sendConfig();
        broadcastStatus();
        requestFreshStatus();
    }

    /** @param {RuntimePortLike} port */
    function attachPort(port) {
        if (!port || port.name !== core.PORT_NAME) return;

        openPorts.add(port);

        if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
            port.onDisconnect.addListener(function () {
                openPorts.delete(port);
            });
        }

        if (port.onMessage && typeof port.onMessage.addListener === 'function') {
            port.onMessage.addListener(function (message) {
                if (!message || typeof message !== 'object' ||
                    !('type' in message) || message.type !== MESSAGE.GET_STATUS) {
                    return;
                }
                if (!settingsLoaded) return;
                sendConfig();
                requestFreshStatus();
            });
        }

        sendPortStatus(port);

        if (settingsLoaded) {
            sendConfig();
            requestFreshStatus();
        }
    }

    window.addEventListener('message', handlePageMessage);

    if (api.runtime.onConnect && typeof api.runtime.onConnect.addListener === 'function') {
        api.runtime.onConnect.addListener(attachPort);
    }

    api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
        try {
            if (!message || typeof message !== 'object' ||
                !('type' in message) || message.type !== MESSAGE.GET_STATUS) {
                return false;
            }

            /*
             * Kept as a request/response fallback for tooling and older popup
             * pages. The live popup uses the port above and receives pushes.
             */
            requestFreshStatus().then(function () {
                try {
                    sendResponse({ ok: true, status: publicStatus() });
                } catch (_) { /* channel already closed */ }
            });

            return true;
        } catch (_) {
            try {
                sendResponse({ ok: false });
            } catch (_) { /* channel already closed */ }
            return false;
        }
    });

    if (api.storage.onChanged && typeof api.storage.onChanged.addListener === 'function') {
        api.storage.onChanged.addListener(handleStorageChange);
    }

    loadSettings();
})();
