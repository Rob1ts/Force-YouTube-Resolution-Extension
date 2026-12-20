/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - shared core.
 *
 * This file is loaded by the popup, the content script and the main-world
 * player bridge. It deliberately has no DOM or browser API dependency so the
 * quality selection logic can be unit tested with plain Node.js.
 */
(function (root, factory) {
    'use strict';

    const api = factory();

    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.YTMaxQualityCore = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const PROTOCOL_VERSION = 1;
    const CHANNEL = 'youtube-max-quality';
    const PORT_NAME = 'ytmq-popup';
    const COMMAND_TOGGLE = 'toggle-force-quality';

    const MESSAGE = Object.freeze({
        CONFIG: 'YTMQ_CONFIG',
        PAGE_READY: 'YTMQ_PAGE_READY',
        STATUS: 'YTMQ_STATUS',
        REQUEST_STATUS: 'YTMQ_REQUEST_STATUS',
        GET_STATUS: 'YTMQ_GET_STATUS'
    });

    const DEFAULT_SETTINGS = Object.freeze({
        enabled: true,
        maxQuality: 'highest',
        strictCap: false,
        disabledChannels: Object.freeze([]),
        disabledVideos: Object.freeze([])
    });

    /*
     * YouTube's internal quality identifiers. The heights are the important
     * part: YouTube does not always report the list in a predictable order, so
     * selection always sorts by height instead of trusting the array order.
     */
    const QUALITY_LEVELS = Object.freeze([
        Object.freeze({ id: 'highres', height: 4320, label: '4320p', detail: '8K' }),
        Object.freeze({ id: 'hd2880', height: 2880, label: '2880p', detail: '5K' }),
        Object.freeze({ id: 'hd2160', height: 2160, label: '2160p', detail: '4K' }),
        Object.freeze({ id: 'hd1440', height: 1440, label: '1440p', detail: '2K' }),
        Object.freeze({ id: 'hd1080', height: 1080, label: '1080p', detail: 'Full HD' }),
        Object.freeze({ id: 'hd720', height: 720, label: '720p', detail: 'HD' }),
        Object.freeze({ id: 'large', height: 480, label: '480p', detail: '' }),
        Object.freeze({ id: 'medium', height: 360, label: '360p', detail: '' }),
        Object.freeze({ id: 'small', height: 240, label: '240p', detail: '' }),
        Object.freeze({ id: 'tiny', height: 144, label: '144p', detail: '' })
    ]);

    /** @type {Map<string, { id: string, height: number, label: string, detail: string }>} */
    const QUALITY_BY_ID = new Map(QUALITY_LEVELS.map(function (level) {
        return [level.id, level];
    }));

    /** @type {Map<number, { id: string, height: number, label: string, detail: string }>} */
    const QUALITY_BY_HEIGHT = new Map(QUALITY_LEVELS.map(function (level) {
        return [level.height, level];
    }));

    /** @type {Record<string, number>} */
    const PREFERENCE_HEIGHTS = Object.freeze({
        '4320': 4320,
        '2880': 2880,
        '2160': 2160,
        '1440': 1440,
        '1080': 1080,
        '720': 720,
        '480': 480,
        '360': 360,
        '240': 240,
        '144': 144
    });

    const PREFERENCES = Object.freeze([
        Object.freeze({ value: 'highest', label: 'Highest available', height: null }),
        ...Object.keys(PREFERENCE_HEIGHTS).map(function (value) {
            const level = QUALITY_BY_HEIGHT.get(PREFERENCE_HEIGHTS[value]);
            if (!level) throw new Error('Unknown preference height');
            return Object.freeze({
                value: value,
                label: level.detail ? level.label + ' (' + level.detail + ')' : level.label,
                height: level.height
            });
        })
    ]);

    const STATUS_STATES = Object.freeze([
        'disabled',
        'inactive',
        'excluded',
        'waiting',
        'active',
        'fallback',
        'error'
    ]);

    const STATUS_REASONS = Object.freeze([
        'not-video',
        'player-missing',
        'metadata-missing',
        'apply-failed',
        'preference-unavailable',
        'above-limit-fallback',
        'strict-cap-unmet',
        'video-excluded',
        'channel-excluded',
        'ad',
        'no-video'
    ]);

    /*
     * Retry pacing for a player that accepted a call but did not switch. The
     * delay grows geometrically so a stubborn player costs at most one call
     * every APPLY_BACKOFF.maxMs instead of one per watchdog tick, and it never
     * reaches a permanent stop: enforcement always keeps a slow retry alive.
     */
    const APPLY_BACKOFF = Object.freeze({
        baseMs: 500,
        maxMs: 30000,
        maxExponent: 6
    });

    /*
     * A mismatch that survives this long is reported in the popup as an error.
     * This is a display threshold only; the page script keeps retrying.
     */
    const APPLY_FAILURE_REPORT_MS = 20000;

    const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
    const CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{22}$/;
    const CHANNEL_HANDLE_PATTERN = /^@[A-Za-z0-9._-]{3,30}$/;
    const MAX_OVERRIDE_ENTRIES = 200;

    /**
     * @param {unknown} value
     * @returns {value is Record<string, unknown>}
     */
    function isPlainObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    /** @param {unknown} value */
    function isPreference(value) {
        return value === 'highest' ||
            (typeof value === 'string' && Object.prototype.hasOwnProperty.call(PREFERENCE_HEIGHTS, value));
    }

    /**
     * @param {unknown} value
     * @returns {string}
     */
    function normalizePreference(value) {
        return typeof value === 'string' && isPreference(value) ? value : DEFAULT_SETTINGS.maxQuality;
    }

    /**
     * @param {unknown} value
     * @returns {number | null}
     */
    function getPreferenceHeight(value) {
        const preference = normalizePreference(value);
        return preference === 'highest' ? null : PREFERENCE_HEIGHTS[preference];
    }

    /**
     * @param {unknown} value
     * @returns {string}
     */
    function getPreferenceLabel(value) {
        const preference = normalizePreference(value);
        for (let index = 0; index < PREFERENCES.length; index += 1) {
            if (PREFERENCES[index].value === preference) return PREFERENCES[index].label;
        }
        return PREFERENCES[0].label;
    }

    /**
     * @param {unknown} id
     * @returns {QualityLevel | null}
     */
    function getQuality(id) {
        if (typeof id !== 'string') return null;
        return QUALITY_BY_ID.get(id) || null;
    }

    /**
     * @param {unknown} height
     * @returns {QualityLevel | null}
     */
    function getQualityByHeight(height) {
        if (typeof height !== 'number' || !Number.isInteger(height)) return null;
        return QUALITY_BY_HEIGHT.get(height) || null;
    }

    /** @param {unknown} id */
    function formatQuality(id) {
        const level = getQuality(id);
        if (!level) return null;
        return level.detail ? level.label + ' (' + level.detail + ')' : level.label;
    }

    /** @param {unknown} id */
    function formatQualityShort(id) {
        const level = getQuality(id);
        return level ? level.label : null;
    }

    /*
     * Accept strings (YouTube ids), normalized level objects, or numeric
     * heights. The status payload uses heights, while the player APIs use ids,
     * so being strict about the input shape here would silently discard valid
     * data as it crosses a boundary.
     */
    /**
     * @param {unknown} value
     * @returns {QualityLevel | null}
     */
    function toQualityLevel(value) {
        if (typeof value === 'string') return getQuality(value);
        if (typeof value === 'number') return getQualityByHeight(value);
        if (isPlainObject(value)) {
            if (typeof value.id === 'string') return getQuality(value.id);
            if (typeof value.height === 'number') return getQualityByHeight(value.height);
        }
        return null;
    }

    /*
     * Keep only quality identifiers that YouTube actually uses. This is the
     * trust boundary for data coming from the page: unknown values are
     * discarded, never displayed or passed back into the player.
     */
    /**
     * @param {unknown} rawLevels
     * @returns {QualityLevel[]}
     */
    function normalizeAvailableLevels(rawLevels) {
        if (!Array.isArray(rawLevels)) return [];

        /** @type {Set<string>} */
        const seen = new Set();
        /** @type {QualityLevel[]} */
        const levels = [];

        for (let index = 0; index < rawLevels.length; index += 1) {
            const level = toQualityLevel(rawLevels[index]);
            if (!level || seen.has(level.id)) continue;
            seen.add(level.id);
            levels.push(level);
        }

        levels.sort(function (left, right) {
            return right.height - left.height;
        });

        return levels;
    }

    /*
     * Choose the highest available quality that does not exceed the user's
     * selected ceiling. If the ceiling itself is unavailable, use the next
     * lower quality; if every offered quality is above the ceiling, strict
     * mode refuses to pick anything whereas normal mode uses the lowest one
     * (better than not applying anything at all).
     */
    /**
     * @param {unknown} rawLevels
     * @param {unknown} preferenceValue
     * @param {unknown} strictCap
     * @returns {QualityChoice}
     */
    function chooseQuality(rawLevels, preferenceValue, strictCap) {
        const preference = normalizePreference(preferenceValue);
        const available = normalizeAvailableLevels(rawLevels);

        if (available.length === 0) {
            return {
                preference: preference,
                limitHeight: getPreferenceHeight(preference),
                level: null,
                available: available,
                exact: false,
                aboveLimit: false
            };
        }

        if (preference === 'highest') {
            return {
                preference: preference,
                limitHeight: null,
                level: available[0],
                available: available,
                exact: true,
                aboveLimit: false
            };
        }

        const limitHeight = PREFERENCE_HEIGHTS[preference];
        /** @type {QualityLevel | null} */
        let chosen = null;

        for (let index = 0; index < available.length; index += 1) {
            if (available[index].height <= limitHeight) {
                chosen = available[index];
                break;
            }
        }

        if (chosen) {
            return {
                preference: preference,
                limitHeight: limitHeight,
                level: chosen,
                available: available,
                exact: chosen.height === limitHeight,
                aboveLimit: false
            };
        }

        return {
            preference: preference,
            limitHeight: limitHeight,
            level: strictCap === true ? null : available[available.length - 1],
            available: available,
            exact: false,
            aboveLimit: true
        };
    }

    /*
     * Delay before the next attempt, given how many attempts have already
     * failed for the current target. Unknown or non-positive input is treated
     * as "first attempt" so a bad counter can never stall enforcement.
     */
    /**
     * @param {unknown} attempts
     * @returns {number}
     */
    function applyBackoffDelay(attempts) {
        const count = typeof attempts === 'number' && Number.isFinite(attempts) && attempts > 0
            ? Math.floor(attempts)
            : 0;
        const exponent = Math.min(Math.max(count - 1, 0), APPLY_BACKOFF.maxExponent);
        return Math.min(APPLY_BACKOFF.maxMs, APPLY_BACKOFF.baseMs * (2 ** exponent));
    }

    /**
     * @param {unknown} value
     * @returns {string | null}
     */
    function sanitizeChannelHandle(value) {
        return typeof value === 'string' && CHANNEL_HANDLE_PATTERN.test(value) ? value : null;
    }

    /**
     * @param {unknown} value
     * @returns {string | null}
     */
    function sanitizeChannelId(value) {
        if (typeof value !== 'string') return null;
        return CHANNEL_ID_PATTERN.test(value) || CHANNEL_HANDLE_PATTERN.test(value) ? value : null;
    }

    /**
     * @param {unknown} rawSettings
     * @returns {Settings}
     */
    function sanitizeSettings(rawSettings) {
        /** @type {Record<string, unknown>} */
        const source = isPlainObject(rawSettings) ? rawSettings : {};
        /** @type {string[]} */
        const disabledVideos = [];
        /** @type {string[]} */
        const disabledChannels = [];

        if (Array.isArray(source.disabledVideos)) {
            for (let index = 0; index < source.disabledVideos.length && disabledVideos.length < MAX_OVERRIDE_ENTRIES; index += 1) {
                const videoId = sanitizeVideoId(source.disabledVideos[index]);
                if (videoId && !disabledVideos.includes(videoId)) disabledVideos.push(videoId);
            }
        }

        if (Array.isArray(source.disabledChannels)) {
            for (let index = 0; index < source.disabledChannels.length && disabledChannels.length < MAX_OVERRIDE_ENTRIES; index += 1) {
                const channelId = sanitizeChannelId(source.disabledChannels[index]);
                if (channelId && !disabledChannels.includes(channelId)) disabledChannels.push(channelId);
            }
        }

        return {
            enabled: source.enabled !== false,
            maxQuality: normalizePreference(source.maxQuality),
            strictCap: source.strictCap === true,
            disabledChannels: disabledChannels,
            disabledVideos: disabledVideos
        };
    }

    /**
     * @param {unknown} value
     * @returns {string | null}
     */
    function sanitizeVideoId(value) {
        return typeof value === 'string' && VIDEO_ID_PATTERN.test(value) ? value : null;
    }

    /**
     * @param {unknown} channelId
     * @param {unknown} channelHandle
     * @returns {string[]}
     */
    function getChannelCandidates(channelId, channelHandle) {
        /** @type {string[]} */
        const candidates = [];
        const id = sanitizeChannelId(channelId);
        if (id) candidates.push(id);
        const handle = sanitizeChannelHandle(channelHandle);
        if (handle && !candidates.includes(handle)) candidates.push(handle);
        return candidates;
    }

    /*
     * A channel can be identified by its canonical UC… id or by its @handle
     * depending on which YouTube metadata is available on a page. Match an
     * override against either form so a skipped channel does not silently
     * resume when the page switches between them.
     */
    /**
     * @param {unknown} settings
     * @param {unknown} channelId
     * @param {unknown} channelHandle
     * @returns {string | null}
     */
    function findChannelOverride(settings, channelId, channelHandle) {
        /** @type {Record<string, unknown>} */
        const source = isPlainObject(settings) ? settings : {};
        if (!Array.isArray(source.disabledChannels)) return null;
        const candidates = getChannelCandidates(channelId, channelHandle);
        if (candidates.length === 0) return null;

        for (let index = 0; index < source.disabledChannels.length; index += 1) {
            const stored = sanitizeChannelId(source.disabledChannels[index]);
            if (stored && candidates.includes(stored)) return stored;
        }
        return null;
    }

    /**
     * @param {unknown} settings
     * @param {unknown} videoId
     * @param {unknown} channelId
     * @param {unknown} channelHandle
     * @returns {string | null}
     */
    function getExclusionReason(settings, videoId, channelId, channelHandle) {
        /** @type {Record<string, unknown>} */
        const source = isPlainObject(settings) ? settings : {};
        const video = sanitizeVideoId(videoId);
        const channel = sanitizeChannelId(channelId);

        if (video && Array.isArray(source.disabledVideos) && source.disabledVideos.includes(video)) {
            return 'video-excluded';
        }
        if ((channel || sanitizeChannelHandle(channelHandle)) &&
            findChannelOverride(source, channel, channelHandle)) {
            return 'channel-excluded';
        }
        return null;
    }

    /**
     * @param {unknown} left
     * @param {unknown} right
     */
    function settingsEqual(left, right) {
        const first = sanitizeSettings(left);
        const second = sanitizeSettings(right);
        return JSON.stringify(first) === JSON.stringify(second);
    }

    /**
     * @param {unknown} rawLevels
     * @returns {number[]}
     */
    function sanitizeAvailableHeights(rawLevels) {
        const levels = normalizeAvailableLevels(rawLevels);
        return levels.map(function (level) {
            return level.height;
        });
    }

    /*
     * The popup never trusts the page. Every status is rebuilt field by field,
     * with values constrained to known enums / formats.
     */
    /**
     * @param {unknown} rawStatus
     * @param {number} [now]
     * @returns {SanitizedStatus}
     */
    function sanitizeStatus(rawStatus, now) {
        /** @type {Record<string, unknown>} */
        const source = isPlainObject(rawStatus) ? rawStatus : {};
        const state = typeof source.state === 'string' && STATUS_STATES.indexOf(source.state) !== -1
            ? source.state
            : 'waiting';
        const target = getQuality(source.targetQuality);
        const current = source.currentQuality === 'auto' ? 'auto' : getQuality(source.currentQuality);
        const reason = typeof source.reason === 'string' && STATUS_REASONS.indexOf(source.reason) !== -1
            ? source.reason
            : null;
        const channelId = sanitizeChannelId(source.channelId);
        const channelHandle = sanitizeChannelHandle(source.channelHandle) || sanitizeChannelHandle(channelId);

        return {
            state: state,
            enabled: source.enabled === true,
            preference: normalizePreference(source.preference),
            targetQuality: target ? target.id : null,
            targetHeight: target ? target.height : null,
            currentQuality: current ? (current === 'auto' ? 'auto' : current.id) : null,
            currentHeight: current && current !== 'auto' ? current.height : null,
            availableHeights: sanitizeAvailableHeights(source.availableHeights),
            videoId: sanitizeVideoId(source.videoId),
            channelId: channelId,
            channelHandle: channelHandle,
            reason: reason,
            updatedAt: typeof now === 'number' ? now : Date.now()
        };
    }

    /** @param {unknown} value */
    function isBridgeMessage(value) {
        try {
            return isPlainObject(value) &&
                value.channel === CHANNEL &&
                value.v === PROTOCOL_VERSION &&
                typeof value.type === 'string';
        } catch (_) {
            return false;
        }
    }

    /**
     * @param {string} type
     * @param {unknown} payload
     * @returns {Record<string, unknown>}
     */
    function createBridgeMessage(type, payload) {
        /** @type {Record<string, unknown>} */
        const message = {
            channel: CHANNEL,
            v: PROTOCOL_VERSION,
            type: type
        };

        if (isPlainObject(payload)) {
            Object.keys(payload).forEach(function (key) {
                if (key !== 'channel' && key !== 'v' && key !== 'type' && key !== '__proto__') {
                    message[key] = payload[key];
                }
            });
        }

        return message;
    }

    return Object.freeze({
        PROTOCOL_VERSION: PROTOCOL_VERSION,
        CHANNEL: CHANNEL,
        PORT_NAME: PORT_NAME,
        COMMAND_TOGGLE: COMMAND_TOGGLE,
        MESSAGE: MESSAGE,
        DEFAULT_SETTINGS: DEFAULT_SETTINGS,
        QUALITY_LEVELS: QUALITY_LEVELS,
        PREFERENCES: PREFERENCES,
        STATUS_STATES: STATUS_STATES,
        STATUS_REASONS: STATUS_REASONS,
        APPLY_BACKOFF: APPLY_BACKOFF,
        APPLY_FAILURE_REPORT_MS: APPLY_FAILURE_REPORT_MS,
        applyBackoffDelay: applyBackoffDelay,
        isPreference: isPreference,
        normalizePreference: normalizePreference,
        getPreferenceHeight: getPreferenceHeight,
        getPreferenceLabel: getPreferenceLabel,
        getQuality: getQuality,
        getQualityByHeight: getQualityByHeight,
        formatQuality: formatQuality,
        formatQualityShort: formatQualityShort,
        normalizeAvailableLevels: normalizeAvailableLevels,
        chooseQuality: chooseQuality,
        sanitizeChannelId: sanitizeChannelId,
        sanitizeChannelHandle: sanitizeChannelHandle,
        sanitizeSettings: sanitizeSettings,
        sanitizeVideoId: sanitizeVideoId,
        findChannelOverride: findChannelOverride,
        getExclusionReason: getExclusionReason,
        settingsEqual: settingsEqual,
        sanitizeStatus: sanitizeStatus,
        isBridgeMessage: isBridgeMessage,
        createBridgeMessage: createBridgeMessage
    });
});
