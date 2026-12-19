/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * Minimal ambient API declarations for type-checking the dependency-free
 * runtime scripts. Only the WebExtension surface the extension actually uses
 * is described here; the browser's real implementations are wider.
 */

type StorageRecord = Record<string, unknown>;
type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

interface StorageAreaLike {
    get(keys?: string | string[] | StorageRecord | null): Promise<StorageRecord>;
    set(items: StorageRecord): Promise<void>;
}

interface StorageChangeEventLike {
    addListener(listener: (changes: StorageChanges, areaName: string) => void): void;
}

interface StorageApiLike {
    sync?: StorageAreaLike;
    local?: StorageAreaLike;
    onChanged: StorageChangeEventLike;
}

interface RuntimePortLike {
    name: string;
    postMessage(message: unknown): void;
    disconnect(): void;
    onMessage: {
        addListener(listener: (message: unknown, port: RuntimePortLike) => void): void;
    };
    onDisconnect: {
        addListener(listener: (port: RuntimePortLike) => void): void;
    };
}

interface TabLike {
    id?: number;
    url?: string;
    active?: boolean;
}

interface RuntimeApiLike {
    onConnect: {
        addListener(listener: (port: RuntimePortLike) => void): void;
    };
    onMessage: {
        addListener(listener: (
            message: unknown,
            sender: unknown,
            sendResponse: (response?: unknown) => void
        ) => boolean | void): void;
    };
    getManifest(): { version: string };
    openOptionsPage?(): Promise<void> | void;
}

interface TabsApiLike {
    query(queryInfo: Record<string, unknown>): Promise<TabLike[]>;
    connect(tabId: number, connectInfo?: { name?: string }): RuntimePortLike;
}

interface CommandsApiLike {
    onCommand: {
        addListener(listener: (command: string) => void): void;
    };
}

interface ExtensionApiLike {
    runtime: RuntimeApiLike;
    storage: StorageApiLike;
    tabs: TabsApiLike;
    i18n?: {
        getMessage(messageName: string): string;
    };
    commands?: CommandsApiLike;
}

interface PlayerElement extends HTMLElement {
    getAvailableQualityLevels?: () => unknown;
    getPlaybackQuality?: () => unknown;
    setPlaybackQuality?: (quality: string) => void;
    setPlaybackQualityRange?: (minimum: string, maximum: string) => void;
}

interface CoreApiLike {
    readonly PROTOCOL_VERSION: number;
    readonly CHANNEL: string;
    readonly PORT_NAME: string;
    readonly COMMAND_TOGGLE: string;
    readonly MESSAGE: Readonly<Record<string, string>>;
    readonly DEFAULT_SETTINGS: Readonly<{
        enabled: boolean;
        maxQuality: string;
        strictCap: boolean;
        disabledChannels: readonly string[];
        disabledVideos: readonly string[];
    }>;
    readonly QUALITY_LEVELS: readonly Readonly<{ id: string; height: number; label: string; detail: string }>[];
    readonly PREFERENCES: readonly Readonly<{ value: string; label: string; height: number | null }>[];
    readonly STATUS_STATES: readonly string[];
    readonly STATUS_REASONS: readonly string[];
    readonly APPLY_BACKOFF: Readonly<{ baseMs: number; maxMs: number; maxExponent: number }>;
    readonly APPLY_FAILURE_REPORT_MS: number;
    applyBackoffDelay(attempts: unknown): number;
    isPreference(value: unknown): boolean;
    normalizePreference(value: unknown): string;
    getPreferenceHeight(value: unknown): number | null;
    getPreferenceLabel(value: unknown): string;
    getQuality(id: unknown): Readonly<{ id: string; height: number; label: string; detail: string }> | null;
    getQualityByHeight(height: unknown): Readonly<{ id: string; height: number; label: string; detail: string }> | null;
    formatQuality(id: unknown): string | null;
    formatQualityShort(id: unknown): string | null;
    normalizeAvailableLevels(rawLevels: unknown): Readonly<{ id: string; height: number; label: string; detail: string }>[];
    chooseQuality(rawLevels: unknown, preferenceValue: unknown, strictCap?: unknown): {
        preference: string;
        limitHeight: number | null;
        level: Readonly<{ id: string; height: number; label: string; detail: string }> | null;
        available: Readonly<{ id: string; height: number; label: string; detail: string }>[];
        exact: boolean;
        aboveLimit: boolean;
    };
    sanitizeChannelId(value: unknown): string | null;
    sanitizeSettings(rawSettings: unknown): {
        enabled: boolean;
        maxQuality: string;
        strictCap: boolean;
        disabledChannels: string[];
        disabledVideos: string[];
    };
    sanitizeVideoId(value: unknown): string | null;
    getExclusionReason(settings: unknown, videoId: unknown, channelId: unknown): string | null;
    settingsEqual(left: unknown, right: unknown): boolean;
    sanitizeStatus(rawStatus: unknown, now?: number): {
        state: string;
        enabled: boolean;
        preference: string;
        targetQuality: string | null;
        targetHeight: number | null;
        currentQuality: string | null;
        currentHeight: number | null;
        availableHeights: number[];
        videoId: string | null;
        channelId: string | null;
        reason: string | null;
        updatedAt: number;
    };
    isBridgeMessage(value: unknown): boolean;
    createBridgeMessage(type: string, payload: unknown): Record<string, unknown>;
}

interface StorageHelperLike {
    readonly SETTINGS_KEYS: readonly string[];
    hasAnySetting(raw: unknown): boolean;
    pickSettings(rawSettings: unknown): {
        enabled: boolean;
        maxQuality: string;
        strictCap: boolean;
        disabledChannels: string[];
        disabledVideos: string[];
    };
    readSettings(api: ExtensionApiLike | null | undefined): Promise<{
        settings: {
            enabled: boolean;
            maxQuality: string;
            strictCap: boolean;
            disabledChannels: string[];
            disabledVideos: string[];
        };
        source: string;
    }>;
    writeSettings(api: ExtensionApiLike | null | undefined, rawSettings: unknown): Promise<{
        settings: {
            enabled: boolean;
            maxQuality: string;
            strictCap: boolean;
            disabledChannels: string[];
            disabledVideos: string[];
        };
        completed: { sync: boolean; local: boolean };
    }>;
    settingsFromChanges(current: unknown, changes: unknown): {
        enabled: boolean;
        maxQuality: string;
        strictCap: boolean;
        disabledChannels: string[];
        disabledVideos: string[];
    };
    shouldAcceptArea(areaName: string, api: ExtensionApiLike | null | undefined): boolean;
    toggleEnabled(rawSettings: unknown): {
        enabled: boolean;
        maxQuality: string;
        strictCap: boolean;
        disabledChannels: string[];
        disabledVideos: string[];
    };
}

declare var browser: ExtensionApiLike | undefined;
declare var chrome: ExtensionApiLike | undefined;
declare var YTMaxQualityCore: CoreApiLike | undefined;
declare var YTMaxQualityStorage: StorageHelperLike | undefined;

declare function require(id: string): unknown;
declare var module: { exports: unknown } | undefined;
