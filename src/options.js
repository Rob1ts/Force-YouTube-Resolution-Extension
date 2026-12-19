/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - options page controller.
 *
 * Manages the strict-cap preference and lets users remove per-video and
 * per-channel overrides. Every displayed value comes from sanitized settings
 * and is written with textContent.
 */
(function () {
    'use strict';

    const core = globalThis.YTMaxQualityCore;
    const storage = globalThis.YTMaxQualityStorage;
    const api = globalThis.browser && globalThis.browser.runtime
        ? globalThis.browser
        : globalThis.chrome;

    if (!core || !storage || !api) return;

    const elements = {
        strictCap: document.getElementById('strictCap'),
        videoOverrides: document.getElementById('videoOverrides'),
        channelOverrides: document.getElementById('channelOverrides'),
        footer: document.querySelector('.options-footer'),
        footerText: document.getElementById('footerText')
    };

    let settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
    let footerResetTimer = null;

    function t(key, fallback, values) {
        let text = fallback;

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

        document.title = t('optionsDocumentTitle', document.title);
    }

    function setFooter(text, isError) {
        if (elements.footerText.textContent !== text) {
            elements.footerText.textContent = text;
        }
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

    function renderList(container, values, emptyKey, emptyFallback, listKey) {
        container.replaceChildren();

        if (values.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'empty';
            empty.textContent = t(emptyKey, emptyFallback);
            container.appendChild(empty);
            return;
        }

        values.forEach(function (value) {
            const item = document.createElement('li');
            const code = document.createElement('code');
            code.textContent = value;
            item.appendChild(code);

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'remove-button';
            remove.textContent = t('removeOverride', 'Remove');
            remove.setAttribute('aria-label', t('removeOverrideLabel', 'Remove {item}', {
                item: value
            }));
            remove.addEventListener('click', function () {
                removeEntry(listKey, value);
            });
            item.appendChild(remove);

            container.appendChild(item);
        });
    }

    function render() {
        elements.strictCap.setAttribute('aria-checked', settings.strictCap ? 'true' : 'false');
        renderList(
            elements.videoOverrides,
            settings.disabledVideos,
            'overridesNoVideos',
            'No skipped videos.',
            'disabledVideos'
        );
        renderList(
            elements.channelOverrides,
            settings.disabledChannels,
            'overridesNoChannels',
            'No skipped channels.',
            'disabledChannels'
        );
    }

    async function persistSettings() {
        try {
            await storage.writeSettings(api, settings);
            setFooter(t('footerSaved', 'Settings are saved automatically'), false);
        } catch (_) {
            setFooter(t('footerSaveError', "Couldn't save settings"), true);
        }
    }

    function removeEntry(listKey, value) {
        const list = settings[listKey].slice();
        const index = list.indexOf(value);
        if (index >= 0) list.splice(index, 1);

        settings = core.sanitizeSettings({
            enabled: settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: settings.strictCap,
            disabledChannels: listKey === 'disabledChannels' ? list : settings.disabledChannels,
            disabledVideos: listKey === 'disabledVideos' ? list : settings.disabledVideos
        });
        render();
        persistSettings();
    }

    function onStrictCapClick() {
        settings = core.sanitizeSettings({
            enabled: settings.enabled,
            maxQuality: settings.maxQuality,
            strictCap: !settings.strictCap,
            disabledChannels: settings.disabledChannels,
            disabledVideos: settings.disabledVideos
        });
        render();
        persistSettings();
    }

    function onStorageChanged(changes, areaName) {
        if (!storage.shouldAcceptArea(areaName, api)) return;
        const nextSettings = storage.settingsFromChanges(settings, changes);
        if (core.settingsEqual(nextSettings, settings)) return;
        settings = nextSettings;
        render();
    }

    async function loadSettings() {
        try {
            const loaded = await storage.readSettings(api);
            settings = loaded.settings;
        } catch (_) {
            settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
            setFooter(t('footerLoadError', "Couldn't load saved settings"), true);
        }
        render();
        document.documentElement.dataset.ready = 'true';
    }

    function init() {
        localizeDocument();

        elements.strictCap.addEventListener('click', onStrictCapClick);

        if (api.storage.onChanged && typeof api.storage.onChanged.addListener === 'function') {
            api.storage.onChanged.addListener(onStorageChanged);
        }

        window.addEventListener('pagehide', function () {
            if (footerResetTimer !== null) clearTimeout(footerResetTimer);
        });

        loadSettings();
    }

    init();
})();
