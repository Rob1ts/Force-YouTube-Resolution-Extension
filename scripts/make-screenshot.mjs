/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * Render the real popup against a small mocked WebExtension API and save:
 *   - docs/screenshot-popup.png: the 2x README screenshot of the popup.
 *   - docs/chrome-web-store/screenshot-1280x800.png: a store-sized (1280x800)
 *     screenshot composed from the same live popup markup, CSS and controller.
 *
 * The popup markup, CSS and controller are loaded directly from src/, so the
 * images cannot drift from the shipped UI.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const OUTPUT = path.join(ROOT, 'docs', 'screenshot-popup.png');
const STORE_OUTPUT = path.join(ROOT, 'docs', 'chrome-web-store', 'screenshot-1280x800.png');
const POPUP_URL = pathToFileURL(path.join(SRC, 'popup.html')).href;
const PACKAGE = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));

const STORE_STYLE = `
    html, body {
        width: 100% !important;
        height: 100% !important;
        min-height: 100% !important;
        margin: 0;
    }
    body {
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 84px;
        padding: 40px 72px;
        background:
            radial-gradient(55% 85% at 16% 18%, rgba(255, 45, 85, 0.30) 0%, transparent 62%),
            radial-gradient(50% 70% at 86% 82%, rgba(64, 120, 255, 0.20) 0%, transparent 64%),
            #07070a !important;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    }
    .store-hero {
        width: 520px;
        color: #f6f6f8;
    }
    .store-kicker {
        margin: 0 0 14px;
        color: #ff5a78;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.16em;
        text-transform: uppercase;
    }
    .store-title {
        margin: 0 0 18px;
        font-size: 54px;
        line-height: 1.04;
        letter-spacing: -0.03em;
    }
    .store-lead {
        margin: 0 0 26px;
        color: #c9c9d3;
        font-size: 22px;
        line-height: 1.4;
    }
    .store-points {
        margin: 0;
        padding: 0;
        list-style: none;
        display: grid;
        gap: 12px;
        color: #f6f6f8;
        font-size: 17px;
    }
    .store-points li {
        position: relative;
        padding-left: 26px;
    }
    .store-points li::before {
        content: "";
        position: absolute;
        left: 0;
        top: 25%;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #35d07f;
        box-shadow: 0 0 18px rgba(53, 208, 127, 0.65);
    }
    .app {
        flex: none;
        width: 360px;
        box-sizing: border-box;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 20px;
        background:
            radial-gradient(120% 90% at 100% 0%, rgba(255, 45, 85, 0.16) 0%, transparent 55%),
            #0c0c0f;
        box-shadow: 0 32px 90px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(0, 0, 0, 0.4);
    }
`;

async function installMock(page) {
    await page.addInitScript(({ version }) => {
        const status = {
            state: 'active',
            enabled: true,
            preference: '1080',
            targetQuality: 'hd1080',
            currentQuality: 'hd1080',
            availableHeights: [2160, 1440, 1080, 720, 480],
            videoId: 'dQw4w9WgXcQ',
            channelId: 'UC1234567890123456789012',
            reason: null,
            updatedAt: Date.now()
        };
        const stored = {
            enabled: true,
            maxQuality: '1080',
            strictCap: false,
            disabledChannels: [],
            disabledVideos: []
        };
        const area = {
            async get(keys) {
                if (keys === null || keys === undefined) return { ...stored };
                if (typeof keys === 'string') return { [keys]: stored[keys] };
                if (Array.isArray(keys)) {
                    const result = {};
                    for (const key of keys) {
                        if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key];
                    }
                    return result;
                }
                const result = { ...keys };
                for (const key of Object.keys(keys || {})) {
                    if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key];
                }
                return result;
            },
            async set(values) {
                Object.assign(stored, values);
            }
        };

        globalThis.chrome = {
            runtime: {
                getManifest() {
                    return { version };
                },
                async openOptionsPage() {}
            },
            storage: {
                sync: area,
                local: area,
                onChanged: { addListener() {} }
            },
            tabs: {
                async query() {
                    return [{ id: 1, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', active: true }];
                },
                connect() {
                    const messageListeners = [];
                    const disconnectListeners = [];
                    return {
                        name: 'ytmq-popup',
                        postMessage() {},
                        disconnect() {
                            for (const listener of disconnectListeners) listener();
                        },
                        onMessage: {
                            addListener(listener) {
                                messageListeners.push(listener);
                                setTimeout(() => {
                                    const type = globalThis.YTMaxQualityCore
                                        ? globalThis.YTMaxQualityCore.MESSAGE.STATUS
                                        : 'YTMQ_STATUS';
                                    for (const item of messageListeners) item({ type, status });
                                }, 0);
                            }
                        },
                        onDisconnect: {
                            addListener(listener) {
                                disconnectListeners.push(listener);
                            }
                        }
                    };
                }
            }
        };
    }, { version: PACKAGE.version });
}

async function openPopup(context) {
    const page = await context.newPage();
    await installMock(page);
    await page.goto(POPUP_URL, { waitUntil: 'load' });
    await page.waitForFunction(() =>
        document.documentElement.dataset.ready === 'true' &&
        document.getElementById('statusCard').dataset.state === 'active' &&
        document.getElementById('version').textContent.length > 0);
    return page;
}

const browser = await chromium.launch({ channel: 'chromium', headless: true });

try {
    const readmeContext = await browser.newContext({
        viewport: { width: 360, height: 720 },
        deviceScaleFactor: 2,
        colorScheme: 'dark'
    });
    try {
        const page = await openPopup(readmeContext);
        await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
        await page.locator('.app').screenshot({ path: OUTPUT });
        console.log(`Wrote ${path.relative(ROOT, OUTPUT)}`);
    } finally {
        await readmeContext.close();
    }

    const storeContext = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        colorScheme: 'dark'
    });
    try {
        const page = await openPopup(storeContext);
        await page.addStyleTag({ content: STORE_STYLE });
        await page.evaluate(() => {
            const hero = document.createElement('section');
            hero.className = 'store-hero';

            const kicker = document.createElement('p');
            kicker.className = 'store-kicker';
            kicker.textContent = 'Browser extension for Firefox and Chromium';

            const title = document.createElement('h1');
            title.className = 'store-title';
            title.textContent = 'Force YouTube Resolution';

            const lead = document.createElement('p');
            lead.className = 'store-lead';
            lead.textContent = 'Keep YouTube at your chosen maximum resolution, even when YouTube changes it.';

            const points = document.createElement('ul');
            points.className = 'store-points';
            for (const text of [
                'Exact cap or the best lower quality, never higher',
                'Skip a single video or an entire channel',
                'Works on watch pages, Shorts, live streams and embeds',
                'Synced settings, keyboard shortcut and live status'
            ]) {
                const item = document.createElement('li');
                item.textContent = text;
                points.appendChild(item);
            }

            hero.append(kicker, title, lead, points);
            document.body.prepend(hero);
        });
        await fs.mkdir(path.dirname(STORE_OUTPUT), { recursive: true });
        await page.screenshot({ path: STORE_OUTPUT });
        console.log(`Wrote ${path.relative(ROOT, STORE_OUTPUT)}`);
    } finally {
        await storeContext.close();
    }
} finally {
    await browser.close();
}
