/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - popup controller.
 *
 * All user-visible text is written with textContent. Values coming from the
 * content script are treated as untrusted and re-sanitized before display.
 * Static labels come from _locales/en/messages.json and every lookup carries an
 * English fallback, so a missing translation can never blank the popup.
 */
(function () {
    'use strict';

    const core = /** @type {CoreApiLike} */ (globalThis.YTMaxQualityCore);
    const storage = /** @type {StorageHelperLike} */ (globalThis.YTMaxQualityStorage);
    const api = /** @type {ExtensionApiLike} */ (globalThis.browser && globalThis.browser.runtime
        ? globalThis.browser
        : globalThis.chrome);

    if (!core || !storage || !api) return;

    const MESSAGE = core.MESSAGE;
    const CONNECT_TIMEOUT_MS = 1500;
    const STATUS_CLASSES = ['is-active', 'is-fallback', 'is-waiting', 'is-paused', 'is-error'];

    const elements = {
        version: /** @type {HTMLElement} */ (document.getElementById('version')),
        toggle: /** @type {HTMLElement} */ (document.getElementById('toggle')),
        toggleLabel: /** @type {HTMLElement} */ (document.getElementById('toggleLabel')),
        quality: /** @type {HTMLSelectElement} */ (document.getElementById('quality')),
        qualityHint: /** @type {HTMLElement} */ (document.getElementById('qualityHint')),
        strictHint: /** @type {HTMLElement} */ (document.getElementById('strictHint')),
        toggleVideoOverride: /** @type {HTMLButtonElement} */ (document.getElementById('toggleVideoOverride')),
        toggleChannelOverride: /** @type {HTMLButtonElement} */ (document.getElementById('toggleChannelOverride')),
        statusCard: /** @type {HTMLElement} */ (document.getElementById('statusCard')),
        statusTitle: /** @type {HTMLElement} */ (document.getElementById('statusTitle')),
        statusDetail: /** @type {HTMLElement} */ (document.getElementById('statusDetail')),
        statusChip: /** @type {HTMLElement} */ (document.getElementById('statusChip')),
        statusMeta: /** @type {HTMLElement} */ (document.getElementById('statusMeta')),
        footer: /** @type {HTMLElement} */ (document.querySelector('.footer')),
        footerText: /** @type {HTMLElement} */ (document.getElementById('footerText')),
        openOptions: /** @type {HTMLElement} */ (document.getElementById('openOptions')),
        copyDiagnostics: /** @type {HTMLElement} */ (document.getElementById('copyDiagnostics'))
    };

    /** @type {Settings} */
    let settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
    /** @type {TabLike | null} */
    let currentTab = null;
    /** @type {RuntimePortLike | null} */
    let currentPort = null;
    let connectSequence = 0;
    /** @type {SanitizedStatus | null} */
    let latestStatus = null;
    let manifestVersion = '';
    /** @type {number | null} */
    let footerResetTimer = null;
    /** @type {string | null} */
    let renderedState = null;
    /** @type {string | null} */
    let renderedMeta = null;

    /**
     * @param {string} key
     * @param {string | null} fallback
     * @param {Record<string, unknown>} [values]
     */
    function t(key, fallback, values) {
        let text = fallback || '';

        try {
            const message = api.i18n && typeof api.i18n.getMessage === 'function'
                ? api.i18n.getMessage(key)
                : '';
            if (message) text = message;
        } catch (_) {
            /* Keep the English fallback. */
        }

        if (!values) return text;

        return text.replace(/\{(\w+)\}/g, function (match, name) {
            return Object.prototype.hasOwnProperty.call(values, name)
                ? String(values[name])
                : match;
        });
    }

    function localizeDocument() {
        document.querySelectorAll('[data-i18n]').forEach(function (element) {
            const key = element.getAttribute('data-i18n');
            if (key) element.textContent = t(key, element.textContent);
        });

        document.querySelectorAll('[data-i18n-aria-label]').forEach(function (element) {
            const key = element.getAttribute('data-i18n-aria-label');
            if (key) element.setAttribute('aria-label', t(key, element.getAttribute('aria-label') || ''));
        });

        document.title = t('extName', document.title);
    }

    /**
     * @param {Element | null} element
     * @param {string} text
     */
    function setText(element, text) {
        /*
         * Only write when the text actually changes: the status card is an
         * aria-live region, and rewriting identical text makes screen readers
         * re-announce the same status.
         */
        if (element && element.textContent !== text) element.textContent = text;
    }

    /** @param {string} text */
    function setChip(text) {
        setText(elements.statusChip, text || '');
        elements.statusChip.hidden = !text;
    }

    /** @param {string} state */
    function setStatusClass(state) {
        if (renderedState === state) return;
        renderedState = state;

        /** @type {Record<string, string>} */
        const classByState = {
            active: 'is-active',
            fallback: 'is-fallback',
            waiting: 'is-waiting',
            inactive: 'is-paused',
            disabled: 'is-paused',
            excluded: 'is-paused',
            error: 'is-error'
        };

        elements.statusCard.classList.remove(...STATUS_CLASSES);
        elements.statusCard.classList.add(classByState[state] || 'is-waiting');
        elements.statusCard.dataset.state = state;
    }

    /**
     * @param {string} text
     * @param {unknown} isError
     */
    function setFooter(text, isError) {
        setText(elements.footerText, text);
        elements.footer.classList.toggle('is-error', Boolean(isError));

        if (footerResetTimer !== null) {
            clearTimeout(footerResetTimer);
            footerResetTimer = null;
        }

        if (isError) {
            footerResetTimer = setTimeout(function () {
                setFooter(t('footerSaved', 'Settings are saved automatically'), false);
            }, 4000);
        }
    }

    /** @param {MetaLine[]} lines */
    function setMeta(lines) {
        /*
         * The meta block lives inside the aria-live status card, so rebuilding
         * identical rows would re-announce the whole card on every update.
         */
        const signature = JSON.stringify(lines);
        if (signature === renderedMeta) return;
        renderedMeta = signature;

        elements.statusMeta.replaceChildren();
        elements.statusMeta.hidden = lines.length === 0;

        lines.forEach(function (line) {
            const row = document.createElement('div');
            const label = document.createElement('span');
            label.textContent = line.label + ' ';
            row.appendChild(label);

            if (line.values) {
                line.values.forEach(function (value, index) {
                    if (index > 0) {
                        const separator = document.createElement('span');
                        separator.textContent = ' · ';
                        row.appendChild(separator);
                    }
                    const item = document.createElement('strong');
                    item.textContent = value;
                    row.appendChild(item);
                });
            } else {
                const value = document.createElement('strong');
                value.textContent = line.value || '';
                row.appendChild(value);
            }

            elements.statusMeta.appendChild(row);
        });
    }

    /** @param {unknown} value */
    function preferenceLabel(value) {
        const fallback = core.getPreferenceLabel(value);
        return t('pref_' + String(value).replace(/[^A-Za-z0-9]/g, ''), fallback);
    }

    function populateQualityOptions() {
        core.PREFERENCES.forEach(function (preference) {
            const option = document.createElement('option');
            option.value = preference.value;
            option.textContent = preferenceLabel(preference.value);
            elements.quality.appendChild(option);
        });
    }

    /** @param {SanitizedStatus | null} status */
    function channelIdentity(status) {
        const channelId = status
            ? (status.channelId || status.channelHandle || null)
            : null;
        const channelHandle = status && status.channelHandle ? status.channelHandle : null;
        return { channelId: channelId, channelHandle: channelHandle };
    }

    function renderOverrideControls() {
        const videoId = latestStatus && latestStatus.videoId ? latestStatus.videoId : null;
        const channel = channelIdentity(latestStatus);
        const videoExcluded = Boolean(videoId && settings.disabledVideos.includes(videoId));
        const channelExcluded = Boolean(
            channel.channelId && core.findChannelOverride(settings, channel.channelId, channel.channelHandle)
        );

        elements.toggleVideoOverride.disabled = !videoId;
        elements.toggleVideoOverride.setAttribute('aria-pressed', videoExcluded ? 'true' : 'false');
        setText(
            elements.toggleVideoOverride,
            videoExcluded
                ? t('forceVideoAgain', 'Force this video')
                : t('skipVideo', 'Skip this video')
        );

        elements.toggleChannelOverride.disabled = !channel.channelId;
        elements.toggleChannelOverride.setAttribute('aria-pressed', channelExcluded ? 'true' : 'false');
        setText(
            elements.toggleChannelOverride,
            channelExcluded
                ? t('forceChannelAgain', 'Force this channel')
                : t('skipChannel', 'Skip this channel')
        );
    }

    function renderSettings() {
        elements.toggle.setAttribute('aria-checked', settings.enabled ? 'true' : 'false');
        elements.quality.disabled = !settings.enabled;
        elements.quality.value = settings.maxQuality;
        elements.toggleLabel.textContent = settings.enabled
            ? t('forceQualityOn', 'Force quality')
            : t('forceQualityOff', 'Force quality (off)');
        elements.strictHint.hidden = !(settings.strictCap && settings.enabled);

        if (!settings.enabled) {
            elements.qualityHint.textContent = t(
                'qualityHintOff',
                'Turn on Force quality to apply a resolution cap.'
            );
            renderOverrideControls();
            return;
        }

        if (settings.maxQuality === 'highest') {
            elements.qualityHint.textContent = t(
                'qualityHintHighest',
                'Uses the highest resolution the video offers.'
            );
            renderOverrideControls();
            return;
        }

        elements.qualityHint.textContent = t(
            'qualityHintCap',
            'Never goes above {quality}. Falls back to the next best available quality.',
            { quality: preferenceLabel(settings.maxQuality) }
        );
        renderOverrideControls();
    }

    /** @param {unknown} id */
    function qualityLabel(id) {
        const fallback = core.formatQuality(id);
        if (!fallback) return t('qualityUnknown', 'unknown quality');
        return t('quality_' + String(id), fallback);
    }

    /** @param {unknown} id */
    function qualityShort(id) {
        return core.formatQualityShort(id) || '';
    }

    /** @param {SanitizedStatus} status */
    function describeActive(status) {
        const target = status.targetQuality ? qualityLabel(status.targetQuality) : null;
        const current = status.currentQuality === 'auto'
            ? 'auto'
            : (status.currentQuality ? qualityLabel(status.currentQuality) : null);

        if (target && current && current !== 'auto' && status.currentQuality !== status.targetQuality) {
            return t('activeSwitching', 'Switching from {current} to {target}.', {
                current: current,
                target: target
            });
        }
        if (target && current === 'auto') {
            return t('activeAuto', 'YouTube is set to auto; enforcing {target}.', { target: target });
        }
        if (target) {
            return t('activePlaying', 'Playing at {target}.', { target: target });
        }
        return t('activeGeneric', 'Forcing your selected maximum resolution.');
    }

    /** @param {SanitizedStatus} status */
    function describeFallback(status) {
        const target = status.targetQuality ? qualityLabel(status.targetQuality) : null;
        const selectedHeight = core.getPreferenceHeight(status.preference);
        const selectedLabel = preferenceLabel(status.preference);

        if (!target) {
            return t('fallbackUnavailable', 'Your selected resolution is not available for this video.');
        }
        if (status.reason === 'above-limit-fallback') {
            return t('fallbackUsingLowest',
                '{selected} is not offered; using the lowest available quality, {target}.', {
                    selected: selectedLabel,
                    target: target
                });
        }
        if (selectedHeight !== null && status.targetHeight !== null && selectedHeight > status.targetHeight) {
            return t('fallbackUsingLower', '{selected} is not available for this video; using {target}.', {
                selected: selectedLabel,
                target: target
            });
        }
        return t('fallbackClosest', 'Using {target}, the closest available quality.', { target: target });
    }

    /** @param {unknown} rawStatus */
    function renderStatus(rawStatus) {
        const status = core.sanitizeStatus(rawStatus, Date.now());
        latestStatus = status;

        if (!settings.enabled || status.state === 'disabled') {
            setStatusClass('disabled');
            setText(elements.statusTitle, t('statePausedTitle', 'Extension paused'));
            setText(elements.statusDetail, t(
                'statePausedDetail',
                'Turn on Force quality to apply your selected resolution.'
            ));
            setChip(t('chipOff', 'OFF'));
            setMeta([]);
            renderOverrideControls();
            return;
        }

        setStatusClass(status.state);

        if (status.state === 'active') {
            setText(elements.statusTitle, t('stateActiveTitle', 'Active'));
            setText(elements.statusDetail, describeActive(status));
            setChip(status.currentQuality && status.currentQuality !== 'auto'
                ? qualityShort(status.currentQuality)
                : qualityShort(status.targetQuality));
        } else if (status.state === 'fallback') {
            setText(elements.statusTitle, t('stateFallbackTitle', 'Active · fallback'));
            setText(elements.statusDetail, describeFallback(status));
            setChip(qualityShort(status.targetQuality));
        } else if (status.state === 'excluded') {
            const channelExcluded = status.reason === 'channel-excluded';
            setText(elements.statusTitle, channelExcluded
                ? t('excludedChannelTitle', 'Channel skipped')
                : t('excludedVideoTitle', 'Video skipped'));
            setText(elements.statusDetail, channelExcluded
                ? t('excludedChannelDetail',
                    'YouTube controls quality on this channel. Use the button above to force it again.')
                : t('excludedVideoDetail',
                    'YouTube controls quality on this video. Use the button above to force it again.'));
            setChip('');
        } else if (status.state === 'waiting') {
            let title = t('waitingConnectingTitle', 'Connecting to YouTube…');
            let detail = t(
                'waitingConnectingDetail',
                'The extension is looking for the video player.'
            );

            if (status.reason === 'ad') {
                title = t('waitingAdTitle', 'Ad playing');
                detail = t(
                    'waitingAdDetail',
                    'Your resolution will be restored when the ad ends.'
                );
            } else if (status.reason === 'player-missing') {
                title = t('waitingPlayerTitle', 'Waiting for player');
                detail = t(
                    'waitingPlayerDetail',
                    'Start or resume the video; the extension will take over.'
                );
            } else if (status.reason === 'metadata-missing') {
                title = t('waitingMetadataTitle', 'Reading video quality…');
                detail = t(
                    'waitingMetadataDetail',
                    'The player is still loading its quality options.'
                );
            } else if (status.reason === 'strict-cap-unmet') {
                title = t('waitingStrictTitle', 'Strict cap not met');
                detail = t(
                    'waitingStrictDetail',
                    'This video offers nothing at or below {quality}. Nothing above the cap is used.',
                    { quality: preferenceLabel(status.preference) }
                );
            }

            setText(elements.statusTitle, title);
            setText(elements.statusDetail, detail);
            setChip(qualityShort(status.targetQuality));
        } else if (status.state === 'inactive') {
            setText(elements.statusTitle, t('inactiveTitle', 'No video detected'));
            setText(elements.statusDetail, t(
                'inactiveDetail',
                'Open a YouTube video to activate the extension.'
            ));
            setChip('');
        } else {
            setText(elements.statusTitle, t('errorTitle', "Couldn't change quality"));
            setText(elements.statusDetail, status.targetQuality
                ? t('errorWithTarget',
                    'YouTube refused {target}. Try a lower resolution or reload the video.', {
                        target: qualityLabel(status.targetQuality)
                    })
                : t('errorGeneric', 'Try a lower resolution or reload the video.'));
            setChip(qualityShort(status.targetQuality));
        }

        /** @type {MetaLine[]} */
        const metaLines = [];
        if (status.currentQuality) {
            metaLines.push({
                label: t('metaPlaying', 'Playing'),
                value: status.currentQuality === 'auto'
                    ? t('metaAuto', 'auto (not reported)')
                    : qualityLabel(status.currentQuality)
            });
        }
        if (status.availableHeights.length > 0) {
            metaLines.push({
                label: t('metaAvailable', 'Available'),
                values: status.availableHeights.map(function (height) {
                    const level = core.getQualityByHeight(height);
                    return level ? qualityLabel(level.id) : '';
                }).filter(Boolean)
            });
        }

        setMeta(metaLines);
        renderOverrideControls();
    }

    /** @param {unknown} url */
    function isYouTubeUrl(url) {
        if (typeof url !== 'string' || url.length === 0) return false;
        try {
            return /(^|\.)youtube\.com$/i.test(new URL(url).hostname);
        } catch (_) {
            return false;
        }
    }

    /** @param {TabLike | null} tab */
    function renderDisconnected(tab) {
        latestStatus = null;

        if (tab && isYouTubeUrl(tab.url)) {
            setStatusClass('error');
            setText(elements.statusTitle, t('disconnectedTitle', 'Reload this page'));
            setText(elements.statusDetail, t(
                'disconnectedDetail',
                'The extension was installed or updated. Reload YouTube to activate it.'
            ));
            setChip('');
        } else {
            setStatusClass('inactive');
            setText(elements.statusTitle, t('notYouTubeTitle', 'Open a YouTube video'));
            setText(elements.statusDetail, t(
                'notYouTubeDetail',
                'This extension only runs on youtube.com.'
            ));
            setChip('');
        }
        setMeta([]);
        renderOverrideControls();
    }

    function buildDiagnostics() {
        return {
            extension: 'force-youtube-resolution',
            version: manifestVersion,
            generatedAt: new Date().toISOString(),
            tab: currentTab ? (isYouTubeUrl(currentTab.url) ? 'youtube' : 'other') : 'none',
            settings: core.sanitizeSettings(settings),
            status: latestStatus
                ? core.sanitizeStatus(latestStatus, latestStatus.updatedAt)
                : null
        };
    }

    /** @param {string} text */
    function copyWithSelection(text) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();

        let copied = false;
        try {
            copied = typeof document.execCommand === 'function' && document.execCommand('copy');
        } finally {
            area.remove();
        }
        if (!copied) throw new Error('copy command refused');
    }

    async function copyDiagnostics() {
        const text = JSON.stringify(buildDiagnostics(), null, 2);

        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                try {
                    await navigator.clipboard.writeText(text);
                } catch (_) {
                    copyWithSelection(text);
                }
            } else {
                copyWithSelection(text);
            }
            setFooter(t('footerDiagnosticsCopied', 'Diagnostics copied to clipboard'), false);
        } catch (_) {
            setFooter(t('footerDiagnosticsError', "Couldn't copy diagnostics"), true);
        }
    }

    /*
     * A pinned popup page is the active tab of its window. Prefer that tab when
     * it is YouTube; otherwise fall back to another open YouTube tab so opening
     * the popup page directly (or before navigating to YouTube) still connects.
     */
    /** @returns {Promise<TabLike | null>} */
    async function getActiveTab() {
        /** @type {TabLike | null} */
        let active = null;

        try {
            const tabs = await api.tabs.query({ active: true, currentWindow: true });
            active = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
            if (active && isYouTubeUrl(active.url)) return active;
        } catch (_) {
            active = null;
        }

        try {
            const allTabs = await api.tabs.query({});
            const youtubeTabs = (Array.isArray(allTabs) ? allTabs : []).filter(function (tab) {
                return tab && typeof tab.id === 'number' && isYouTubeUrl(tab.url);
            });
            if (youtubeTabs.length > 0) {
                return youtubeTabs.find(function (tab) { return tab.active; }) || youtubeTabs[0] || null;
            }
        } catch (_) { /* fall back to the active tab */ }

        return active;
    }

    function closePort() {
        if (!currentPort) return;
        const oldPort = currentPort;
        currentPort = null;
        try {
            oldPort.disconnect();
        } catch (_) { /* already disconnected */ }
    }

    function connectToActiveTab() {
        const sequence = ++connectSequence;
        closePort();
        latestStatus = null;
        currentTab = null;
        renderOverrideControls();

        getActiveTab().then(function (tab) {
            if (sequence !== connectSequence) return;
            currentTab = tab;

            if (!tab || typeof tab.id !== 'number') {
                renderDisconnected(null);
                return;
            }

            /** @type {RuntimePortLike} */
            let nextPort;
            try {
                nextPort = api.tabs.connect(tab.id, { name: core.PORT_NAME });
            } catch (_) {
                renderDisconnected(tab);
                return;
            }

            if (sequence !== connectSequence) {
                try {
                    nextPort.disconnect();
                } catch (_) { /* already disconnected */ }
                return;
            }

            currentPort = nextPort;
            let settled = false;
            const timeout = setTimeout(function () {
                if (currentPort !== nextPort) return;
                settled = true;
                currentPort = null;
                try {
                    nextPort.disconnect();
                } catch (_) { /* already disconnected */ }
                renderDisconnected(tab);
            }, CONNECT_TIMEOUT_MS);

            function settle() {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
            }

            nextPort.onMessage.addListener(function (message) {
                if (currentPort !== nextPort) return;
                if (!message || typeof message !== 'object' ||
                    !('type' in message) || message.type !== MESSAGE.STATUS) {
                    return;
                }
                settle();
                renderStatus(/** @type {Record<string, unknown>} */ (message).status);
            });

            nextPort.onDisconnect.addListener(function () {
                settle();
                if (currentPort !== nextPort) return;
                currentPort = null;
                renderDisconnected(tab);
            });
        });
    }

    function requestStatus() {
        if (!currentPort) {
            connectToActiveTab();
            return;
        }
        try {
            currentPort.postMessage({ type: MESSAGE.GET_STATUS });
        } catch (_) {
            /* Port went away; reconnect instead of showing a frozen state. */
            closePort();
            connectToActiveTab();
        }
    }

    function refreshConnection() {
        if (document.hidden) return;
        if (!currentPort) connectToActiveTab();
        else requestStatus();
    }

    async function loadSettings() {
        try {
            const loaded = await storage.readSettings(api);
            settings = loaded.settings;
        } catch (_) {
            settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
            setFooter(t('footerLoadError', "Couldn't load saved settings"), true);
        }
        renderSettings();
    }

    async function persistSettings() {
        try {
            const result = await storage.writeSettings(api, settings);
            if (result && result.partial) {
                setFooter(t(
                    'footerPartialSave',
                    'Settings saved, but one storage copy failed.'
                ), true);
            } else {
                setFooter(t('footerSaved', 'Settings are saved automatically'), false);
            }
            requestStatus();
        } catch (_) {
            setFooter(t('footerSaveError', "Couldn't save settings"), true);
        }
    }

    function onToggleClick() {
        settings = core.sanitizeSettings({
            enabled: !settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: settings.disabledChannels,
            disabledVideos: settings.disabledVideos
        });
        renderSettings();
        persistSettings();
    }

    function onQualityChange() {
        settings = core.sanitizeSettings({
            enabled: settings.enabled,
            maxQuality: elements.quality.value,
            strictCap: settings.strictCap,
            disabledChannels: settings.disabledChannels,
            disabledVideos: settings.disabledVideos
        });
        renderSettings();
        persistSettings();
    }

    function onToggleVideoOverride() {
        const videoId = latestStatus && latestStatus.videoId;
        if (!videoId) return;

        const list = settings.disabledVideos.slice();
        const index = list.indexOf(videoId);
        if (index >= 0) list.splice(index, 1);
        else list.push(videoId);

        settings = core.sanitizeSettings({
            enabled: settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: settings.disabledChannels,
            disabledVideos: list
        });
        renderSettings();
        persistSettings();
    }

    function onToggleChannelOverride() {
        const channel = channelIdentity(latestStatus);
        if (!channel.channelId) return;

        const list = settings.disabledChannels.slice();
        const existing = core.findChannelOverride(settings, channel.channelId, channel.channelHandle);
        if (existing) {
            const identities = [channel.channelId];
            if (channel.channelHandle && !identities.includes(channel.channelHandle)) {
                identities.push(channel.channelHandle);
            }
            const next = list.filter(function (entry) {
                return !identities.includes(entry);
            });
            list.length = 0;
            list.push(...next);
        } else {
            /* Prefer the handle when known: it survives pages that omit the
             * canonical id, while canonical+handle pages match either form. */
            list.push(channel.channelHandle || channel.channelId);
        }

        settings = core.sanitizeSettings({
            enabled: settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: list,
            disabledVideos: settings.disabledVideos
        });
        renderSettings();
        persistSettings();
    }

    /**
     * @param {StorageChanges | null | undefined} changes
     * @param {string} areaName
     */
    function onStorageChanged(changes, areaName) {
        if (!storage.shouldAcceptArea(areaName, api)) return;
        const nextSettings = storage.settingsFromChanges(settings, changes);
        if (core.settingsEqual(nextSettings, settings)) return;

        settings = nextSettings;
        renderSettings();
        requestStatus();
    }

    function onOpenOptions() {
        try {
            const openOptionsPage = api.runtime.openOptionsPage;
            if (typeof openOptionsPage !== 'function') throw new Error('unavailable');
            const result = openOptionsPage.call(api.runtime);
            if (result && typeof result.catch === 'function') {
                result.catch(function () {
                    setFooter(t('footerOptionsError', "Couldn't open options"), true);
                });
            }
        } catch (_) {
            setFooter(t('footerOptionsError', "Couldn't open options"), true);
        }
    }

    function init() {
        localizeDocument();
        populateQualityOptions();

        try {
            manifestVersion = api.runtime.getManifest().version;
            setText(elements.version, 'v' + manifestVersion);
        } catch (_) {
            setText(elements.version, '');
        }

        elements.toggle.addEventListener('click', onToggleClick);
        elements.quality.addEventListener('change', onQualityChange);
        elements.toggleVideoOverride.addEventListener('click', onToggleVideoOverride);
        elements.toggleChannelOverride.addEventListener('click', onToggleChannelOverride);
        elements.openOptions.addEventListener('click', onOpenOptions);
        elements.copyDiagnostics.addEventListener('click', copyDiagnostics);

        if (api.storage.onChanged && typeof api.storage.onChanged.addListener === 'function') {
            api.storage.onChanged.addListener(onStorageChanged);
        }

        window.addEventListener('focus', refreshConnection);
        document.addEventListener('visibilitychange', refreshConnection);

        window.addEventListener('pagehide', function () {
            connectSequence += 1;
            closePort();
            if (footerResetTimer !== null) clearTimeout(footerResetTimer);
        });

        loadSettings().then(function () {
            connectToActiveTab();
            document.documentElement.dataset.ready = 'true';
        });
    }

    init();
})();
