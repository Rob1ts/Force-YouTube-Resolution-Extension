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

    const storage = root.YTMaxQualityStorage;
    const core = root.YTMaxQualityCore;
    const api = root.browser && root.browser.runtime ? root.browser : root.chrome;

    if (!core || !storage || !api || !api.commands || !api.commands.onCommand) return;

    async function handleCommand(command) {
        if (command !== core.COMMAND_TOGGLE) return;

        try {
            const loaded = await storage.readSettings(api);
            await storage.writeSettings(api, storage.toggleEnabled(loaded.settings));
        } catch (_) {
            /* The shortcut must never surface an unhandled rejection. */
        }
    }

    api.commands.onCommand.addListener(function (command) {
        handleCommand(command);
    });
})(typeof globalThis !== 'undefined' ? globalThis : this);
