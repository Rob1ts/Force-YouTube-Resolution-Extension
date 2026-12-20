/* SPDX-License-Identifier: GPL-3.0-only */
// @ts-check
/*
 * Force YouTube Resolution - background command handler.
 *
 * The keyboard shortcut toggles the global Force quality setting. It writes
 * through the same storage helper as the popup so every open YouTube tab gets
 * the change through storage.onChanged.
 */
(function (root) {
    'use strict';

    const storage = /** @type {StorageHelperLike} */ (root.YTMaxQualityStorage);
    const core = /** @type {CoreApiLike} */ (root.YTMaxQualityCore);
    const api = /** @type {ExtensionApiLike} */ (
        root.browser && root.browser.runtime ? root.browser : root.chrome
    );

    if (!core || !storage || !api || !api.commands || !api.commands.onCommand) return;

    /** @param {string} command */
    async function handleCommand(command) {
        if (command !== core.COMMAND_TOGGLE) return;

        try {
            const loaded = await storage.readSettings(api);
            /* A partial write marks local pending, so the next read retries sync. */
            await storage.writeSettings(api, storage.toggleEnabled(loaded.settings));
        } catch (_) {
            /* The shortcut must never surface an unhandled rejection. */
        }
    }

    api.commands.onCommand.addListener(function (command) {
        handleCommand(command);
    });
})(typeof globalThis !== 'undefined' ? globalThis : this);
