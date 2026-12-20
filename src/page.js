/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - main-world player bridge.
 *
 * This content script runs in the page's main world (manifest content_scripts
 * world: "MAIN") so it can call the methods YouTube attaches to #movie_player.
 * It does not use extension APIs; all settings and status messages travel over
 * window.postMessage and are validated by the isolated content script.
 */
(function () {
    'use strict';

    const core = /** @type {CoreApiLike} */ (globalThis.YTMaxQualityCore);

    if (!core) return;

    const SCAN_INTERVAL_MS = 350;
    const VERIFY_DELAY_MS = 500;
    const SCAN_WINDOW_MS = 30000;
    const REASSERT_WINDOW_MS = 12000;
    const URL_CHECK_INTERVAL_MS = 5000;
    const QUALITY_WATCH_INTERVAL_MS = 1000;

    const MESSAGE = core.MESSAGE;

    /** @type {Settings} */
    let settings = core.sanitizeSettings(core.DEFAULT_SETTINGS);
    let hasConfig = false;

    /** @type {number | null} */
    let scanTimer = null;
    let scanDeadline = 0;
    let applyingQuality = false;
    let releasingQuality = false;
    let applyAttempts = 0;
    let nextApplyAt = 0;
    let mismatchSince = 0;
    let appliedForTarget = false;
    let extensionApplied = false;
    /** @type {string | null} */
    let targetQuality = null;
    /** @type {PlayerElement | null} */
    let player = null;
    /** @type {MutationObserver | null} */
    let playerClassObserver = null;
    let wasAdShowing = false;
    /** @type {string | null} */
    let activeExclusionReason = null;

    /** @type {string | null} */
    let currentVideoId = null;
    let lastPublishedSignature = '';
    /** @type {number | null} */
    let urlCheckTimer = null;
    /** @type {number | null} */
    let qualityWatchTimer = null;
    /** @type {number | null} */
    let readyRetryTimer = null;
    let readyAttempts = 0;

    /**
     * @param {string} type
     * @param {unknown} payload
     */
    function postToContent(type, payload) {
        try {
            window.postMessage(core.createBridgeMessage(type, payload), location.origin);
        } catch (_) {
            /* The page is in an unexpected state; nothing useful to do. */
        }
    }

    function announceReady() {
        if (hasConfig || readyAttempts >= 6) return;
        readyAttempts += 1;
        postToContent(MESSAGE.PAGE_READY, { url: location.href });
        readyRetryTimer = setTimeout(announceReady, Math.min(2000, 150 * readyAttempts));
    }

    /** @returns {string | null} */
    function getVideoId() {
        try {
            const url = new URL(location.href);
            const fromQuery = core.sanitizeVideoId(url.searchParams.get('v'));
            if (fromQuery) return fromQuery;

            const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{1,32})(?:\/|$)/);
            return match ? core.sanitizeVideoId(match[1]) : null;
        } catch (_) {
            return null;
        }
    }

    /*
     * Channel identity comes from YouTube's own player response when present,
     * with a conservative DOM fallback for owner links. Both the canonical
     * channel id and the handle are reported when available so overrides match
     * regardless of which metadata source a later page load exposes. Only
     * sanitized IDs or handles cross the bridge.
     */
    /** @returns {{ channelId: string | null, channelHandle: string | null }} */
    function getChannelIdentity() {
        /** @type {string | null} */
        let canonical = null;
        /** @type {string | null} */
        let handle = null;

        /** @param {unknown} value */
        function record(value) {
            const id = core.sanitizeChannelId(value);
            if (!id) return;
            if (core.sanitizeChannelHandle(id)) {
                if (!handle) handle = id;
            } else if (!canonical) {
                canonical = id;
            }
        }

        try {
            const initial = globalThis.ytInitialPlayerResponse;
            const details = initial && initial.videoDetails;
            record(details && details.channelId);
        } catch (_) { /* fall through to the DOM */ }

        try {
            const meta = document.querySelector('meta[itemprop="channelId"]');
            if (meta) record(meta.getAttribute('content'));
        } catch (_) { /* no channel metadata available */ }

        try {
            const links = document.querySelectorAll(
                'ytd-watch-metadata #owner a[href], #owner #channel-name a[href], ' +
                '#upload-info #channel-name a[href]'
            );
            for (let index = 0; index < links.length; index += 1) {
                const href = links[index].getAttribute('href') || '';
                const idMatch = href.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/);
                if (idMatch) record(idMatch[1]);
                const handleMatch = href.match(/^\/(@[A-Za-z0-9._-]{3,30})(?:\/|$)/);
                if (handleMatch) record(handleMatch[1]);
            }
        } catch (_) { /* no channel metadata available */ }

        return {
            channelId: canonical || handle,
            channelHandle: handle
        };
    }

    function currentExclusionReason() {
        const channel = getChannelIdentity();
        return core.getExclusionReason(settings, getVideoId(), channel.channelId, channel.channelHandle);
    }

    /**
     * @param {QualityChoice} choice
     * @returns {string | null}
     */
    function reasonForChoice(choice) {
        if (choice.exact) return null;
        if (choice.aboveLimit) return 'above-limit-fallback';
        return 'preference-unavailable';
    }

    function isYouTubeHost() {
        try {
            return /(^|\.)youtube\.com$/i.test(location.hostname);
        } catch (_) {
            return false;
        }
    }

    function isVideoPage() {
        if (!isYouTubeHost()) return false;

        try {
            const url = new URL(location.href);
            if (url.pathname === '/watch') return getVideoId() !== null;
            return /^\/(?:shorts|embed|live)\//.test(url.pathname) && getVideoId() !== null;
        } catch (_) {
            return false;
        }
    }

    /** @returns {PlayerElement | null} */
    function getPlayer() {
        try {
            const element = /** @type {PlayerElement | null} */ (document.getElementById('movie_player'));
            if (!element) return null;
            if (typeof element.getAvailableQualityLevels !== 'function') return null;
            if (typeof element.setPlaybackQuality !== 'function' &&
                typeof element.setPlaybackQualityRange !== 'function') {
                return null;
            }
            return element;
        } catch (_) {
            return null;
        }
    }

    /**
     * @param {PlayerElement} playerElement
     * @returns {QualityLevel[]}
     */
    function readAvailableLevels(playerElement) {
        try {
            const getAvailableLevels = playerElement.getAvailableQualityLevels;
            if (typeof getAvailableLevels !== 'function') return [];
            return core.normalizeAvailableLevels(getAvailableLevels.call(playerElement));
        } catch (_) {
            return [];
        }
    }

    /**
     * @param {PlayerElement} playerElement
     * @returns {string | null}
     */
    function readCurrentQuality(playerElement) {
        try {
            const getPlaybackQuality = playerElement.getPlaybackQuality;
            if (typeof getPlaybackQuality !== 'function') return null;
            const quality = getPlaybackQuality.call(playerElement);
            if (typeof quality !== 'string') return null;
            if (quality === 'auto') return 'auto';
            return core.getQuality(quality) ? quality : null;
        } catch (_) {
            return null;
        }
    }

    /** @param {PlayerElement | null} playerElement */
    function isAdShowing(playerElement) {
        try {
            return Boolean(playerElement && playerElement.classList &&
                playerElement.classList.contains('ad-showing'));
        } catch (_) {
            return false;
        }
    }

    /**
     * @param {string | null} currentQuality
     * @param {string | null} wantedQuality
     */
    function hasQualityMismatch(currentQuality, wantedQuality) {
        /*
         * "auto" is a mismatch too: YouTube can switch back to automatic
         * selection without changing the video, and the extension is expected
         * to enforce the target while it is enabled.
         */
        return Boolean(currentQuality && wantedQuality &&
            currentQuality !== wantedQuality);
    }

    /**
     * @param {PlayerElement} playerElement
     * @param {string} quality
     */
    function applyQuality(playerElement, quality) {
        if (applyingQuality) return false;
        applyingQuality = true;
        let applied = false;

        /*
         * setPlaybackQualityRange is the current API and is what keeps YouTube
         * from drifting back to "auto". setPlaybackQuality is kept as a legacy
         * fallback for older player builds. Each call is isolated so a failure
         * of one does not prevent the other from being attempted.
         *
         * A player may dispatch quality-change events synchronously from these
         * calls. The re-entrancy guard keeps those events from starting a
         * second scan while this call is still in flight.
         */
        try {
            if (typeof playerElement.setPlaybackQualityRange === 'function') {
                try {
                    playerElement.setPlaybackQualityRange(quality, quality);
                    applied = true;
                } catch (_) { /* try the legacy method */ }
            }

            if (typeof playerElement.setPlaybackQuality === 'function') {
                try {
                    playerElement.setPlaybackQuality(quality);
                    applied = true;
                } catch (_) { /* nothing else to try */ }
            }
        } finally {
            applyingQuality = false;
        }

        return applied;
    }

    /*
     * Hand the player back to YouTube when the user turns enforcement off.
     * Without this the player stays pinned at the last forced quality, which
     * makes the toggle look like it did nothing.
     */
    /** @param {PlayerElement | null} playerElement */
    function releaseQuality(playerElement) {
        if (!playerElement || releasingQuality) return;
        releasingQuality = true;

        try {
            try {
                if (typeof playerElement.setPlaybackQualityRange === 'function') {
                    playerElement.setPlaybackQualityRange('default', 'default');
                }
            } catch (_) { /* older player builds */ }

            try {
                if (typeof playerElement.setPlaybackQuality === 'function') {
                    playerElement.setPlaybackQuality('default');
                }
            } catch (_) { /* nothing else to try */ }
        } finally {
            releasingQuality = false;
        }
    }

    function resetApplyBackoff() {
        applyAttempts = 0;
        nextApplyAt = 0;
        mismatchSince = 0;
    }

    function disconnectPlayerObserver() {
        if (playerClassObserver) {
            playerClassObserver.disconnect();
            playerClassObserver = null;
        }
    }

    /** @param {PlayerElement | null} playerElement */
    function attachPlayer(playerElement) {
        if (player === playerElement) return;

        player = playerElement;
        appliedForTarget = false;
        resetApplyBackoff();
        wasAdShowing = isAdShowing(playerElement);
        disconnectPlayerObserver();

        if (!playerElement || typeof MutationObserver !== 'function') return;

        try {
            playerClassObserver = new MutationObserver(function () {
                const adShowing = isAdShowing(playerElement);
                if (wasAdShowing && !adShowing) {
                    resetApplyBackoff();
                    scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
                    scheduleScan(150);
                }
                wasAdShowing = adShowing;
            });
            playerClassObserver.observe(playerElement, {
                attributes: true,
                attributeFilter: ['class']
            });
        } catch (_) {
            playerClassObserver = null;
        }
    }

    function stopScanning() {
        if (scanTimer !== null) {
            clearTimeout(scanTimer);
            scanTimer = null;
        }
        scanDeadline = 0;
    }

    /** @param {number} delay */
    function scheduleScan(delay) {
        if (!settings.enabled || !isVideoPage()) return;
        if (scanTimer !== null) clearTimeout(scanTimer);
        scanTimer = setTimeout(scan, delay);
    }

    /**
     * @param {string} state
     * @param {string | null} reason
     */
    function buildStatus(state, reason) {
        const playerElement = getPlayer();
        const channel = getChannelIdentity();
        const available = playerElement && state !== 'disabled' && state !== 'inactive'
            ? readAvailableLevels(playerElement)
            : [];
        const currentQuality = playerElement && state !== 'disabled' && state !== 'inactive'
            ? readCurrentQuality(playerElement)
            : null;
        const usePlayerChoice = state !== 'disabled' && state !== 'inactive' && state !== 'excluded';
        const choice = usePlayerChoice
            ? core.chooseQuality(available, settings.maxQuality, settings.strictCap)
            : { level: null };
        const target = usePlayerChoice ? (choice.level ? choice.level.id : targetQuality) : null;

        return core.sanitizeStatus({
            state: state,
            enabled: settings.enabled,
            preference: settings.maxQuality,
            targetQuality: target,
            currentQuality: currentQuality,
            availableHeights: available,
            videoId: getVideoId(),
            channelId: channel.channelId,
            channelHandle: channel.channelHandle,
            reason: reason
        }, Date.now());
    }

    /**
     * @param {string} state
     * @param {string | null} reason
     * @param {boolean} force
     */
    function publishStatus(state, reason, force) {
        const status = buildStatus(state, reason);
        const signature = [
            status.state,
            status.enabled ? '1' : '0',
            status.preference,
            status.targetQuality || '',
            status.currentQuality || '',
            status.availableHeights.join(','),
            status.videoId || '',
            status.channelId || '',
            status.channelHandle || '',
            status.reason || ''
        ].join('|');

        if (!force && signature === lastPublishedSignature) return;
        lastPublishedSignature = signature;
        postToContent(MESSAGE.STATUS, { status: status });
    }

    /** @param {string} reason */
    function enterExcluded(reason) {
        if (activeExclusionReason !== reason) {
            activeExclusionReason = reason;
            extensionApplied = false;
            targetQuality = null;
            appliedForTarget = false;
            const playerElement = getPlayer();
            if (playerElement) releaseQuality(playerElement);
        }

        stopScanning();
        targetQuality = null;
        appliedForTarget = false;
        resetApplyBackoff();
        disconnectPlayerObserver();
        player = null;
        publishStatus('excluded', reason, true);
    }

    /** @param {boolean} force */
    function publishPlayerState(force) {
        if (!isVideoPage()) {
            publishInactive('not-video');
            return;
        }

        const exclusion = currentExclusionReason();
        if (exclusion) {
            enterExcluded(exclusion);
            return;
        }
        activeExclusionReason = null;

        const playerElement = getPlayer();

        if (!playerElement) {
            publishStatus('waiting', 'player-missing', force);
            return;
        }

        attachPlayer(playerElement);

        const choice = core.chooseQuality(
            readAvailableLevels(playerElement),
            settings.maxQuality,
            settings.strictCap
        );
        if (!choice.level) {
            if (choice.aboveLimit && settings.strictCap) {
                const hadApplied = extensionApplied || targetQuality !== null || appliedForTarget;
                targetQuality = null;
                appliedForTarget = false;
                extensionApplied = false;
                resetApplyBackoff();
                if (hadApplied) releaseQuality(playerElement);
                publishStatus('waiting', 'strict-cap-unmet', force);
            } else {
                targetQuality = null;
                appliedForTarget = false;
                resetApplyBackoff();
                publishStatus('waiting', 'metadata-missing', force);
            }
            return;
        }

        if (isAdShowing(playerElement)) {
            publishStatus('waiting', 'ad', force);
            return;
        }

        publishStatus(choice.exact ? 'active' : 'fallback', reasonForChoice(choice), force);
    }

    function publishDisabled() {
        stopScanning();
        targetQuality = null;
        appliedForTarget = false;
        extensionApplied = false;
        activeExclusionReason = null;
        resetApplyBackoff();
        disconnectPlayerObserver();
        player = null;
        publishStatus('disabled', null, true);
    }

    /** @param {string | null} [reason] */
    function publishInactive(reason) {
        stopScanning();
        targetQuality = null;
        appliedForTarget = false;
        extensionApplied = false;
        activeExclusionReason = null;
        resetApplyBackoff();
        disconnectPlayerObserver();
        player = null;
        publishStatus('inactive', reason || 'no-video', true);
    }

    function scan() {
        scanTimer = null;

        if (!settings.enabled) {
            publishDisabled();
            return;
        }

        if (!isVideoPage()) {
            publishInactive('no-video');
            return;
        }

        const exclusion = currentExclusionReason();
        if (exclusion) {
            enterExcluded(exclusion);
            return;
        }
        activeExclusionReason = null;

        const playerElement = getPlayer();
        if (!playerElement) {
            targetQuality = null;
            appliedForTarget = false;
            extensionApplied = false;
            resetApplyBackoff();
            publishStatus('waiting', 'player-missing', true);
            if (Date.now() < scanDeadline) scheduleScan(SCAN_INTERVAL_MS);
            return;
        }

        attachPlayer(playerElement);

        const available = readAvailableLevels(playerElement);
        const choice = core.chooseQuality(available, settings.maxQuality, settings.strictCap);

        if (!choice.level) {
            const hadTarget = targetQuality !== null || appliedForTarget;
            const hadApplied = extensionApplied || hadTarget;
            targetQuality = null;
            appliedForTarget = false;
            resetApplyBackoff();

            if (choice.aboveLimit && settings.strictCap) {
                extensionApplied = false;
                if (hadApplied) releaseQuality(playerElement);
                publishStatus('waiting', 'strict-cap-unmet', true);
                return;
            }

            publishStatus('waiting', 'metadata-missing', true);
            if (Date.now() < scanDeadline) scheduleScan(SCAN_INTERVAL_MS);
            return;
        }

        if (choice.level.id !== targetQuality) {
            targetQuality = choice.level.id;
            resetApplyBackoff();
            appliedForTarget = false;
            scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
        }

        if (isAdShowing(playerElement)) {
            wasAdShowing = true;
            resetApplyBackoff();
            publishStatus('waiting', 'ad', true);
            /* The class observer resumes work as soon as the ad ends. */
            return;
        }

        const now = Date.now();
        const currentQuality = readCurrentQuality(playerElement);
        const mismatch = hasQualityMismatch(currentQuality, targetQuality);

        /*
         * Track how long the player has disagreed with the target. The clock is
         * what decides when the popup shows an error, so a slow-but-successful
         * switch is never reported as a failure.
         */
        if (mismatch) {
            if (mismatchSince === 0) mismatchSince = now;
        } else {
            resetApplyBackoff();
        }

        let didApply = false;

        /*
         * Retries are paced by the backoff clock rather than a fixed attempt
         * budget: a player that keeps refusing costs at most one call every
         * APPLY_BACKOFF.maxMs and is still retried after a transient stall.
         */
        if ((mismatch || !appliedForTarget) && now >= nextApplyAt) {
            applyAttempts += 1;
            if (applyQuality(playerElement, targetQuality)) {
                appliedForTarget = true;
                extensionApplied = true;
                didApply = true;
            }
            nextApplyAt = now + core.applyBackoffDelay(applyAttempts);
            scanDeadline = Math.max(scanDeadline, now + REASSERT_WINDOW_MS);
        }

        const failing = mismatch && mismatchSince !== 0 &&
            (now - mismatchSince) >= core.APPLY_FAILURE_REPORT_MS;

        publishStatus(
            failing ? 'error' : (choice.exact ? 'active' : 'fallback'),
            failing ? 'apply-failed' : reasonForChoice(choice),
            failing
        );

        /*
         * Verify shortly after a call, then keep a slow retry alive for as long
         * as the player disagrees. Once the target is observed the watchdog
         * takes over instead of polling forever.
         */
        if (didApply || failing || ((mismatch || !appliedForTarget) && now < nextApplyAt)) {
            scheduleScan(didApply ? VERIFY_DELAY_MS : Math.max(SCAN_INTERVAL_MS, nextApplyAt - now));
        }
    }

    /*
     * Current YouTube builds do not reliably dispatch quality-change events
     * when the user picks a quality from the player menu, and the initial
     * scan window is intentionally finite. A lightweight watch keeps the
     * promise made by the UI ("force quality") without polling when the
     * target is already active.
     */
    function watchQuality() {
        if (!hasConfig || !settings.enabled || !isVideoPage()) return;

        /*
         * Hidden tabs cannot show a drifted quality, and the browser throttles
         * their timers anyway. Skipping the tick removes the per-tab cost of
         * every background YouTube tab; visibilitychange catches up on return.
         */
        if (document.hidden) return;

        const exclusion = currentExclusionReason();
        if (exclusion) {
            if (activeExclusionReason !== exclusion) enterExcluded(exclusion);
            return;
        }
        activeExclusionReason = null;

        const playerElement = getPlayer();
        if (!playerElement) return;

        if (isAdShowing(playerElement)) {
            wasAdShowing = true;
            return;
        }

        const choice = core.chooseQuality(
            readAvailableLevels(playerElement),
            settings.maxQuality,
            settings.strictCap
        );
        if (!choice.level) {
            if (choice.aboveLimit && settings.strictCap) {
                const hadApplied = extensionApplied || targetQuality !== null || appliedForTarget;
                targetQuality = null;
                appliedForTarget = false;
                extensionApplied = false;
                resetApplyBackoff();
                if (hadApplied) releaseQuality(playerElement);
                publishStatus('waiting', 'strict-cap-unmet', false);
            } else if (targetQuality !== null || appliedForTarget) {
                targetQuality = null;
                appliedForTarget = false;
                resetApplyBackoff();
                publishStatus('waiting', 'metadata-missing', false);
            }
            return;
        }

        const currentQuality = readCurrentQuality(playerElement);
        const targetChanged = choice.level.id !== targetQuality;
        const mismatch = hasQualityMismatch(currentQuality, choice.level.id);

        if (!targetChanged && currentQuality === choice.level.id) {
            /*
             * Keep the status honest even when the player took a while to
             * report the requested quality and the last scan timed out.
             * publishStatus de-duplicates identical signatures.
             */
            resetApplyBackoff();
            appliedForTarget = true;
            publishStatus(choice.exact ? 'active' : 'fallback',
                reasonForChoice(choice),
                false);
            return;
        }

        /* The backoff clock, not a hard limit, decides when we may call again. */
        if (!targetChanged && Date.now() < nextApplyAt) return;

        /* A pending scan already has fresh metadata and will handle this. */
        if (scanTimer === null) scan();
    }

    /** @param {boolean} forceReset */
    function beginForCurrentPage(forceReset) {
        const videoId = getVideoId();

        if (!forceReset && videoId === currentVideoId) {
            if (settings.enabled && isVideoPage()) {
                scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
                scheduleScan(100);
            }
            return;
        }

        currentVideoId = videoId;
        targetQuality = null;
        appliedForTarget = false;
        extensionApplied = false;
        activeExclusionReason = null;
        resetApplyBackoff();
        stopScanning();
        disconnectPlayerObserver();
        player = null;

        if (!settings.enabled) {
            publishDisabled();
            return;
        }

        if (!isVideoPage()) {
            publishInactive('not-video');
            return;
        }

        const exclusion = currentExclusionReason();
        if (exclusion) {
            enterExcluded(exclusion);
            return;
        }

        scanDeadline = Date.now() + SCAN_WINDOW_MS;
        publishStatus('waiting', 'player-missing', true);
        scheduleScan(0);
    }

    function onNavigation() {
        if (!hasConfig) return;
        beginForCurrentPage(false);
    }

    function onPlayerAttached() {
        if (!hasConfig) return;

        player = null;
        appliedForTarget = false;
        resetApplyBackoff();
        if (settings.enabled && isVideoPage()) {
            scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
            scheduleScan(100);
        }
    }

    function onQualityChanged() {
        if (!hasConfig || !settings.enabled || !isVideoPage()) return;

        const playerElement = getPlayer();
        if (!playerElement) {
            scheduleScan(200);
            return;
        }

        attachPlayer(playerElement);

        if (isAdShowing(playerElement)) {
            wasAdShowing = true;
            publishStatus('waiting', 'ad', true);
            return;
        }

        const currentQuality = readCurrentQuality(playerElement);
        if (hasQualityMismatch(currentQuality, targetQuality)) {
            resetApplyBackoff();
            scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
            if (scanTimer === null) scheduleScan(200);
            return;
        }

        publishPlayerState(false);
    }

    /*
     * A new media resource means a new video (playlist advance, embed reload,
     * quality switch that replaces the stream). It replaces the old one-second
     * URL poll as the primary "something changed" signal.
     */
    function onMediaLoaded() {
        if (!hasConfig) return;
        beginForCurrentPage(false);
        onPlaybackProgress();
    }

    /*
     * Playback events are proof that the player is healthy again, so they clear
     * the backoff instead of letting a transient stall keep the retry slow.
     */
    function onPlaybackProgress() {
        if (!hasConfig) return;

        if (!settings.enabled || !isVideoPage() || document.hidden) return;
        if (currentExclusionReason()) return;

        resetApplyBackoff();

        scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
        if (scanTimer === null) scheduleScan(200);
    }

    function onVisibilityChange() {
        if (document.hidden || !hasConfig) return;
        if (!settings.enabled || !isVideoPage()) return;

        scanDeadline = Math.max(scanDeadline, Date.now() + REASSERT_WINDOW_MS);
        if (scanTimer === null) scheduleScan(50);
    }

    /** @param {unknown} rawSettings */
    function applyConfig(rawSettings) {
        const nextSettings = core.sanitizeSettings(rawSettings);
        const wasEnabled = settings.enabled;
        const previousPreference = settings.maxQuality;
        const previousStrictCap = settings.strictCap;
        const previousExclusion = activeExclusionReason;
        const firstConfig = !hasConfig;

        hasConfig = true;
        settings = nextSettings;

        if (readyRetryTimer) {
            clearTimeout(readyRetryTimer);
            readyRetryTimer = null;
        }

        if (!settings.enabled) {
            activeExclusionReason = null;
            if (wasEnabled) {
                releaseQuality(getPlayer());
            }
            extensionApplied = false;
            publishDisabled();
            return;
        }

        if (!isVideoPage()) {
            activeExclusionReason = null;
            publishInactive('not-video');
            return;
        }

        const exclusion = currentExclusionReason();
        if (exclusion) {
            enterExcluded(exclusion);
            return;
        }
        activeExclusionReason = null;

        if (firstConfig || !wasEnabled || previousPreference !== settings.maxQuality ||
            previousStrictCap !== settings.strictCap || Boolean(previousExclusion)) {
            currentVideoId = getVideoId();
            targetQuality = null;
            appliedForTarget = false;
            resetApplyBackoff();
            scanDeadline = Date.now() + SCAN_WINDOW_MS;
            publishStatus('waiting', 'player-missing', true);
            scheduleScan(firstConfig ? 0 : 100);
            return;
        }

        scheduleScan(100);
    }

    /** @param {MessageEvent} event */
    function handleBridgeMessage(event) {
        if (event.source !== window || event.origin !== location.origin) return;
        if (!core.isBridgeMessage(event.data)) return;

        const data = event.data;

        if (data.type === MESSAGE.CONFIG) {
            applyConfig(data.settings);
            return;
        }

        if (data.type === MESSAGE.REQUEST_STATUS) {
            if (!hasConfig) {
                announceReady();
                return;
            }
            if (!settings.enabled) {
                publishDisabled();
            } else if (!isVideoPage()) {
                publishInactive('not-video');
            } else {
                publishPlayerState(true);
            }
        }
    }

    function startUrlWatcher() {
        if (urlCheckTimer !== null) return;
        /*
         * Cheap safety net only. Navigation is normally detected from YouTube's
         * own events and from loadedmetadata, so this can stay slow.
         */
        urlCheckTimer = setInterval(function () {
            if (!hasConfig) return;
            if (getVideoId() !== currentVideoId || (!isVideoPage() && currentVideoId !== null)) {
                beginForCurrentPage(true);
            }
        }, URL_CHECK_INTERVAL_MS);
    }

    function startQualityWatch() {
        if (qualityWatchTimer !== null) return;
        qualityWatchTimer = setInterval(watchQuality, QUALITY_WATCH_INTERVAL_MS);
    }

    window.addEventListener('message', handleBridgeMessage);

    document.addEventListener('yt-navigate-finish', onNavigation);
    document.addEventListener('yt-page-data-updated', onNavigation);
    document.addEventListener('yt-player-attached', onPlayerAttached);
    document.addEventListener('yt-player-quality-changed', onQualityChanged);
    document.addEventListener('loadedmetadata', onMediaLoaded, true);
    document.addEventListener('playing', onPlaybackProgress, true);
    document.addEventListener('seeked', onPlaybackProgress, true);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('popstate', onNavigation);
    window.addEventListener('hashchange', onNavigation);

    /*
     * YouTube occasionally changes the URL without dispatching a navigate
     * event (for example when a playlist auto-advances). A cheap URL check
     * covers those cases without touching the DOM.
     */
    startUrlWatcher();
    startQualityWatch();

    window.addEventListener('pagehide', function () {
        stopScanning();
        disconnectPlayerObserver();
        if (urlCheckTimer) {
            clearInterval(urlCheckTimer);
            urlCheckTimer = null;
        }
        if (qualityWatchTimer) {
            clearInterval(qualityWatchTimer);
            qualityWatchTimer = null;
        }
        if (readyRetryTimer) {
            clearTimeout(readyRetryTimer);
            readyRetryTimer = null;
        }
    });

    window.addEventListener('pageshow', function () {
        startUrlWatcher();
        startQualityWatch();
        announceReady();
    });

    announceReady();
})();
