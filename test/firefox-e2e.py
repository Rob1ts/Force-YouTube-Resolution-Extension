#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""End-to-end test for the packaged Firefox extension.

The test serves the same mock YouTube player used by the Chromium Playwright
test at http://www.youtube.com:<port>/. Firefox is configured through
network.dns.localDomains so the page keeps the real youtube.com hostname (and
therefore exercises the production manifest matches, host checks, and
world: "MAIN" content script exactly as shipped).

Requirements:
  - Firefox 128 or newer
  - geckodriver 0.37 or newer on PATH, or let Selenium Manager download it
  - Selenium for Python (pip install selenium)

Usage:
  python test/firefox-e2e.py

Environment:
  FIREFOX_BINARY  Firefox executable (defaults to common install locations)
  GECKODRIVER     geckodriver executable (defaults to PATH/Selenium Manager)
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

try:
    from selenium import webdriver
    from selenium.common.exceptions import TimeoutException, WebDriverException
    from selenium.webdriver.firefox.options import Options
    from selenium.webdriver.firefox.service import Service
except ImportError:  # pragma: no cover - environment guidance
    print("Selenium for Python is required: pip install selenium", file=sys.stderr)
    raise SystemExit(2)

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "test" / "fixtures"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
XPI = ROOT / "dist" / f"force-youtube-resolution-firefox-{VERSION}.xpi"
ADDON_ID = "force-youtube-resolution@local"
CHANNEL_A = "UC1234567890123456789012"
CHANNEL_B = "UCabcdefghijklmnopqrstuv"
SETTING_KEYS = ("enabled", "maxQuality", "strictCap", "disabledChannels", "disabledVideos")


class FixtureServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class FixtureHandler(SimpleHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - BaseHTTPRequestHandler API
        path = urlparse(self.path).path
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return

        filename = "watch.html" if path == "/watch" else "home.html"
        body = (FIXTURES / filename).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        if os.environ.get("YTMQ_VERBOSE"):
            print("  fixture:", fmt % args)


def find_firefox() -> str:
    explicit = os.environ.get("FIREFOX_BINARY")
    candidates = [
        explicit,
        r"C:\Program Files\Mozilla Firefox\firefox.exe",
        r"C:\Program Files (x86)\Mozilla Firefox\firefox.exe",
        "/usr/bin/firefox",
        "/usr/local/bin/firefox",
        "/Applications/Firefox.app/Contents/MacOS/firefox",
    ]
    for candidate in candidates:
        if candidate and pathlib.Path(candidate).is_file():
            return candidate
    found = shutil.which("firefox")
    if found:
        return found
    raise RuntimeError("Firefox was not found; set FIREFOX_BINARY.")


def find_geckodriver() -> str | None:
    explicit = os.environ.get("GECKODRIVER")
    candidates = [
        explicit,
        ROOT / "test-results" / "geckodriver" / "geckodriver.exe",
        ROOT / "test-results" / "geckodriver" / "geckodriver",
    ]
    for candidate in candidates:
        if candidate and pathlib.Path(candidate).is_file():
            return str(candidate)
    found = shutil.which("geckodriver")
    if found:
        return found
    return None


def make_driver(firefox_binary: str, geckodriver: str | None):
    options = Options()
    options.binary_location = firefox_binary
    options.add_argument("-headless")
    options.set_preference("network.dns.localDomains", "www.youtube.com,youtube.com")
    options.set_preference("network.proxy.type", 0)
    options.set_preference("network.dns.disableIPv6", True)
    options.set_preference("browser.startup.page", 0)
    options.set_preference("browser.startup.homepage", "about:blank")

    # Firefox 138+ gates Marionette's chrome context (used only to discover the
    # temporary extension UUID) behind system access. geckodriver 0.37+ grants
    # it with its own --allow-system-access flag and rejects passing the old
    # Firefox --remote-allow-system-access argument as a capability.
    service_args = ["--allow-system-access"]
    service = (Service(executable_path=geckodriver, service_args=service_args)
               if geckodriver else Service(service_args=service_args))
    return webdriver.Firefox(service=service, options=options)


def wait_for(condition, timeout=20, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = condition()
            if value:
                return value
        except WebDriverException as error:
            last_error = error
        time.sleep(interval)
    detail = f" (last error: {last_error})" if last_error else ""
    raise AssertionError(f"Timed out waiting for {message}{detail}")


def get_status(driver):
    return driver.execute_script(
        "return (window.__ytmqStatuses && window.__ytmqLastStatus) "
        "? window.__ytmqLastStatus() : null;"
    )


def wait_for_status(driver, expected, timeout=20):
    def check():
        status = get_status(driver)
        if status and all(status.get(key) == value for key, value in expected.items()):
            return status
        return None

    return wait_for(check, timeout, message=f"status {expected}")


def get_calls(driver):
    return driver.execute_script("return window.__ytmqCalls ? window.__ytmqCalls.slice() : [];")


def player_call_count(driver):
    return len([call for call in get_calls(driver) if call.get("type") in ("range", "set")])


def range_calls(driver, quality):
    return [call for call in get_calls(driver)
            if call.get("type") == "range" and call.get("min") == quality and call.get("max") == quality]


def wait_for_range_call(driver, quality, timeout=20):
    return wait_for(lambda: range_calls(driver, quality), timeout,
                    message=f"setPlaybackQualityRange({quality}, {quality})")


def wait_for_quality(driver, quality, timeout=20):
    return wait_for(lambda: driver.execute_script("return window.__ytmqQuality;") == quality,
                    timeout, message=f"playback quality {quality}")


def read_storage(driver):
    return driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        Promise.all([
            browser.storage.local.get(null),
            browser.storage.sync ? browser.storage.sync.get(null) : Promise.resolve(null)
        ]).then(([local, sync]) => done({ local, sync }))
          .catch((error) => done({ error: String(error) }));
        """
    )


def wait_for_storage(driver, expected, timeout=10, areas=("local", "sync")):
    """Wait until every listed storage area holds the expected settings."""

    def check():
        stored = read_storage(driver)
        if stored.get("error"):
            return False
        for area in areas:
            values = stored.get(area)
            if values is None:
                return False
            for key, value in expected.items():
                if json.dumps(values.get(key), sort_keys=True) != json.dumps(value, sort_keys=True):
                    return False
        return True

    wait_for(check, timeout, message=f"stored settings {expected} in {areas}")


def storage_settings(area):
    """Return only user-facing settings from a storage area."""
    return {key: area.get(key) for key in SETTING_KEYS}


def write_storage(driver, values):
    """Write settings to both areas, as the extension storage helper does."""

    result = driver.execute_async_script(
        """
        const values = arguments[0];
        const done = arguments[arguments.length - 1];
        Promise.all([
            browser.storage.local.set(values),
            browser.storage.sync ? browser.storage.sync.set(values) : Promise.resolve()
        ]).then(() => done(true)).catch((error) => done(String(error)));
        """,
        values,
    )
    if result is not True:
        raise AssertionError(f"could not write storage: {result}")


def switch_to(driver, handle):
    driver.switch_to.window(handle)


def load_popup(driver, popup_handle, popup_url, max_quality, enabled=True):
    switch_to(driver, popup_handle)
    driver.get(popup_url)
    wait_for(lambda: driver.execute_script(
        """
        const select = document.getElementById('quality');
        const toggle = document.getElementById('toggle');
        if (document.documentElement.dataset.ready !== 'true' || !select || !toggle) return false;
        return select.value === arguments[0] &&
            (toggle.getAttribute('aria-checked') === 'true') === arguments[1];
        """, max_quality, enabled), message="popup settings loaded")
    return wait_for(lambda: driver.execute_script(
        "const card = document.getElementById('statusCard'); "
        "return card && card.dataset.state ? card.dataset.state : null;"
    ), message="popup status initialized")


def set_quality_in_popup(driver, quality):
    driver.execute_script(
        """
        const select = document.getElementById('quality');
        if (!select) throw new Error('quality select is missing');
        if (select.disabled) throw new Error('quality select is disabled');
        select.value = arguments[0];
        if (select.value !== arguments[0]) throw new Error('quality option is missing');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        """,
        quality,
    )
    wait_for_storage(driver, {"maxQuality": quality})


def set_enabled_in_popup(driver, enabled):
    checked = driver.execute_script(
        "return document.getElementById('toggle').getAttribute('aria-checked') === 'true';"
    )
    if checked != enabled:
        driver.find_element("id", "toggle").click()
    wait_for_storage(driver, {"enabled": enabled})


def wait_for_popup_active(driver, timeout=10):
    try:
        wait_for(lambda: driver.execute_script(
            """
            const card = document.getElementById('statusCard');
            const video = document.getElementById('toggleVideoOverride');
            const channel = document.getElementById('toggleChannelOverride');
            return Boolean(card && card.dataset.state === 'active' &&
                video && !video.disabled && channel && !channel.disabled);
            """
        ), timeout, message="popup connected to the YouTube tab")
    except AssertionError as error:
        dump = driver.execute_script(
            """
            const card = document.getElementById('statusCard');
            const title = document.getElementById('statusTitle');
            const detail = document.getElementById('statusDetail');
            return {
                state: card ? card.dataset.state : null,
                title: title ? title.textContent : null,
                detail: detail ? detail.textContent : null,
                videoDisabled: document.getElementById('toggleVideoOverride').disabled,
                channelDisabled: document.getElementById('toggleChannelOverride').disabled
            };
            """
        )
        raise AssertionError(f"{error}; popup state: {dump}") from None


def discover_extension_uuid(driver, timeout=15):
    def lookup():
        try:
            driver.set_context("chrome")
            result = driver.execute_script(
                """
                const policy = WebExtensionPolicy.getByID(arguments[0]);
                return policy ? { uuid: policy.mozExtensionHostname, active: policy.active } : null;
                """,
                ADDON_ID,
            )
            return result if result and result.get("uuid") and result.get("active") else None
        finally:
            driver.set_context("content")

    return wait_for(lookup, timeout, message="temporary extension UUID")


def run():
    if not XPI.is_file():
        raise SystemExit(f"Missing {XPI}; run npm run build first.")

    firefox_binary = find_firefox()
    geckodriver = find_geckodriver()
    server = FixtureServer(("127.0.0.1", 0), FixtureHandler)
    port = server.server_address[1]
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    print(f"Firefox: {firefox_binary}")
    print(f"geckodriver: {geckodriver or 'Selenium Manager'}")
    print(f"Mock YouTube: http://www.youtube.com:{port}/")

    driver = None
    try:
        driver = make_driver(firefox_binary, geckodriver)
        driver.set_script_timeout(10)
        driver.install_web_extension(str(XPI), permanent=False)
        extension = discover_extension_uuid(driver)
        print(f"Extension UUID: {extension['uuid']}")

        popup_url = f"moz-extension://{extension['uuid']}/popup.html"
        options_url = f"moz-extension://{extension['uuid']}/options.html"

        popup_handle = driver.current_window_handle
        driver.get(popup_url)
        wait_for(lambda: driver.execute_script(
            f"return document.getElementById('version').textContent === 'v{VERSION}';"
        ), message="popup to initialize")
        wait_for(lambda: driver.execute_script(
            "return document.getElementById('statusCard').dataset.state;"
        ) == "inactive", message="popup disconnected state")
        wait_for(lambda: driver.execute_script(
            "const select = document.getElementById('quality');"
            "const toggle = document.getElementById('toggle');"
            "return select.value === 'highest' && toggle.getAttribute('aria-checked') === 'true';"
        ), message="default popup settings")

        print("1. Popup settings persist to sync and are mirrored to local")
        set_quality_in_popup(driver, "1080")
        set_enabled_in_popup(driver, True)
        wait_for_storage(driver, {
            "enabled": True,
            "maxQuality": "1080",
            "strictCap": False,
            "disabledChannels": [],
            "disabledVideos": [],
        })
        stored = read_storage(driver)
        assert storage_settings(stored["local"]) == stored["sync"], f"storage mirror drifted: {stored}"
        assert stored["local"].get("syncPending") is False, f"unexpected pending sync marker: {stored}"

        print("2. Main-world script receives config and forces 1080p")
        driver.switch_to.new_window("tab")
        video_handle = driver.current_window_handle
        driver.get(f"http://www.youtube.com:{port}/watch?v=TESTVIDEO01")
        wait_for_range_call(driver, "hd1080")
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {
            "state": "active",
            "targetQuality": "hd1080",
            "preference": "1080",
            "videoId": "TESTVIDEO01",
            "channelId": CHANNEL_A,
        })

        print("3. Manual quality changes are overridden")
        before = len(get_calls(driver))
        driver.execute_script("window.__ytmqSetQuality('hd720');")
        wait_for_quality(driver, "hd1080")
        assert len(get_calls(driver)) > before

        # Real YouTube does not emit yt-player-quality-changed reliably. The
        # watchdog must recover after a silent change to automatic quality.
        before = len(get_calls(driver))
        driver.execute_script("window.__ytmqSetQuality('auto', false);")
        wait_for_quality(driver, "hd1080")
        assert len(get_calls(driver)) > before
        wait_for_status(driver, {"state": "active", "targetQuality": "hd1080"})

        print("4. Ads are left alone and quality is restored afterwards")
        driver.execute_script(
            "window.__ytmqSetAd(true); window.__ytmqSetQuality('large');"
        )
        time.sleep(1.0)
        assert driver.execute_script("return window.__ytmqQuality;") == "large"
        wait_for_status(driver, {"state": "waiting", "reason": "ad"})
        driver.execute_script("window.__ytmqSetAd(false);")
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {"state": "active", "targetQuality": "hd1080"})

        print("5. An unavailable cap reports fallback instead of failing")
        driver.execute_script(
            "window.__ytmqSetAvailable(['hd1080', 'hd720', 'large', 'medium']);"
        )
        load_popup(driver, popup_handle, popup_url, "1080")
        set_quality_in_popup(driver, "1440")
        wait_for_storage(driver, {"maxQuality": "1440"}, areas=("sync", "local"))
        switch_to(driver, video_handle)
        wait_for_range_call(driver, "hd1080")
        wait_for_status(driver, {
            "state": "fallback",
            "targetQuality": "hd1080",
            "preference": "1440",
            "reason": "preference-unavailable",
        })

        print("6. Strict maximum resolution refuses every quality above the cap")
        driver.switch_to.new_window("tab")
        options_handle = driver.current_window_handle
        driver.get(options_url)
        wait_for(lambda: driver.execute_script(
            "const strict = document.getElementById('strictCap');"
            "const videos = document.getElementById('videoOverrides');"
            "const channels = document.getElementById('channelOverrides');"
            "return document.documentElement.dataset.ready === 'true' && "
            "Boolean(strict && videos && channels) && "
            "strict.getAttribute('aria-checked') === 'false' && "
            "videos.textContent.includes('No skipped videos.') && "
            "channels.textContent.includes('No skipped channels.');"
        ), message="options page defaults")

        driver.find_element("id", "strictCap").click()
        wait_for_storage(driver, {"strictCap": True})
        wait_for(lambda: driver.execute_script(
            "return document.getElementById('strictCap').getAttribute('aria-checked') === 'true';"
        ), message="strict cap switch on")

        load_popup(driver, popup_handle, popup_url, "1440")
        set_quality_in_popup(driver, "144")
        switch_to(driver, video_handle)
        wait_for_quality(driver, "default")
        wait_for_status(driver, {
            "state": "waiting",
            "reason": "strict-cap-unmet",
            "targetQuality": None,
            "preference": "144",
        })
        strict_calls = player_call_count(driver)
        time.sleep(1.3)
        assert player_call_count(driver) == strict_calls, "strict cap must not call the player"
        assert driver.execute_script("return window.__ytmqQuality;") == "default"

        print("7. Turning strict cap off falls back to the lowest offered level")
        switch_to(driver, options_handle)
        driver.get(options_url)
        wait_for(lambda: driver.execute_script(
            "return document.documentElement.dataset.ready === 'true' && "
            "document.getElementById('strictCap').getAttribute('aria-checked') === 'true';"
        ), message="strict cap persisted on options page")
        driver.find_element("id", "strictCap").click()
        wait_for_storage(driver, {"strictCap": False})
        switch_to(driver, video_handle)
        wait_for_quality(driver, "medium")
        wait_for_status(driver, {
            "state": "fallback",
            "targetQuality": "medium",
            "preference": "144",
            "reason": "above-limit-fallback",
        })

        driver.execute_script("""
            window.__ytmqSetAvailable([
                'auto', 'highres', 'hd2160', 'hd1440', 'hd1080', 'hd720',
                'large', 'medium', 'small', 'tiny'
            ]);
        """)
        load_popup(driver, popup_handle, popup_url, "144")
        set_quality_in_popup(driver, "1080")
        switch_to(driver, video_handle)
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {"state": "active", "targetQuality": "hd1080", "reason": None})

        print("8. Per-video override pauses forcing and can be removed")
        load_popup(driver, popup_handle, popup_url, "1080")
        wait_for_popup_active(driver)
        driver.find_element("id", "toggleVideoOverride").click()
        wait_for_storage(driver, {"disabledVideos": ["TESTVIDEO01"]})
        wait_for(lambda: driver.execute_script(
            "const card = document.getElementById('statusCard');"
            "const button = document.getElementById('toggleVideoOverride');"
            "if (!card || !button) return false;"
            "return card.dataset.state === 'excluded' && "
            "button.getAttribute('aria-pressed') === 'true' && "
            "document.getElementById('statusTitle').textContent === 'Video skipped';"
        ), message="popup shows the skipped video")
        switch_to(driver, video_handle)
        wait_for_status(driver, {
            "state": "excluded",
            "reason": "video-excluded",
            "videoId": "TESTVIDEO01",
            "channelId": CHANNEL_A,
        })
        wait_for_quality(driver, "default")

        excluded_calls = player_call_count(driver)
        driver.execute_script("window.__ytmqSetQuality('hd720');")
        time.sleep(1.2)
        assert driver.execute_script("return window.__ytmqQuality;") == "hd720"
        assert player_call_count(driver) == excluded_calls, "skipped video must not call the player"

        load_popup(driver, popup_handle, popup_url, "1080")
        wait_for(lambda: driver.execute_script(
            """
            const card = document.getElementById('statusCard');
            const video = document.getElementById('toggleVideoOverride');
            const channel = document.getElementById('toggleChannelOverride');
            return Boolean(card && card.dataset.state === 'excluded' &&
                video && !video.disabled && video.getAttribute('aria-pressed') === 'true' &&
                channel && !channel.disabled);
            """
        ), message="popup reconnected with the skipped video")
        driver.find_element("id", "toggleVideoOverride").click()
        wait_for_storage(driver, {"disabledVideos": []})
        switch_to(driver, video_handle)
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {
            "state": "active",
            "targetQuality": "hd1080",
            "videoId": "TESTVIDEO01",
            "reason": None,
        })

        print("9. Per-channel override follows the channel and ignores other channels")
        load_popup(driver, popup_handle, popup_url, "1080")
        wait_for_popup_active(driver)
        driver.find_element("id", "toggleChannelOverride").click()
        wait_for_storage(driver, {"disabledChannels": [CHANNEL_A]})
        wait_for(lambda: driver.execute_script(
            "const card = document.getElementById('statusCard');"
            "const button = document.getElementById('toggleChannelOverride');"
            "if (!card || !button) return false;"
            "return card.dataset.state === 'excluded' && "
            "button.getAttribute('aria-pressed') === 'true' && "
            "document.getElementById('statusTitle').textContent === 'Channel skipped';"
        ), message="popup shows the skipped channel")
        switch_to(driver, video_handle)
        wait_for_status(driver, {
            "state": "excluded",
            "reason": "channel-excluded",
            "videoId": "TESTVIDEO01",
            "channelId": CHANNEL_A,
        })
        wait_for_quality(driver, "default")

        driver.execute_script("window.__ytmqNavigate('/watch?v=SECONDVIDEO');")
        wait_for_status(driver, {
            "state": "excluded",
            "reason": "channel-excluded",
            "videoId": "SECONDVIDEO",
            "channelId": CHANNEL_A,
        })
        wait_for_quality(driver, "default")

        driver.execute_script("window.__ytmqSetChannel(arguments[0]);", CHANNEL_B)
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {
            "state": "active",
            "targetQuality": "hd1080",
            "videoId": "SECONDVIDEO",
            "channelId": CHANNEL_B,
        })

        print("10. Options page lists and removes stored overrides")
        switch_to(driver, options_handle)
        driver.get(options_url)
        wait_for(lambda: driver.execute_script(
            "return document.documentElement.dataset.ready === 'true' && "
            "document.getElementById('channelOverrides').textContent.includes(arguments[0]);",
            CHANNEL_A,
        ), message="channel override listed on options page")
        driver.find_element("css selector", "#channelOverrides .remove-button").click()
        wait_for_storage(driver, {"disabledChannels": []})
        wait_for(lambda: driver.execute_script(
            "return document.getElementById('channelOverrides').textContent.trim() === 'No skipped channels.';"
        ), message="channel override removed from options page")
        switch_to(driver, video_handle)
        driver.execute_script("window.__ytmqSetChannel(arguments[0]);", CHANNEL_A)
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {
            "state": "active",
            "targetQuality": "hd1080",
            "videoId": "SECONDVIDEO",
            "channelId": CHANNEL_A,
        })

        print("11. Disabling stops all forcing and re-enabling restores it")
        load_popup(driver, popup_handle, popup_url, "1080")
        wait_for_popup_active(driver)
        set_enabled_in_popup(driver, False)
        switch_to(driver, video_handle)
        wait_for_status(driver, {"state": "disabled", "enabled": False})
        wait_for_quality(driver, "default")
        before = player_call_count(driver)
        driver.execute_script("window.__ytmqSetQuality('hd720');")
        time.sleep(1.2)
        assert driver.execute_script("return window.__ytmqQuality;") == "hd720"
        assert player_call_count(driver) == before, "disabled extension must not call the player"

        load_popup(driver, popup_handle, popup_url, "1080", enabled=False)
        set_enabled_in_popup(driver, True)
        switch_to(driver, video_handle)
        wait_for_quality(driver, "hd1080")
        wait_for_status(driver, {
            "state": "active", "enabled": True, "targetQuality": "hd1080"
        })

        print("12. SPA navigation is detected and the new video is forced")
        driver.execute_script("window.__ytmqNavigate('/watch?v=THIRDVIDEO1');")
        wait_for_status(driver, {"videoId": "THIRDVIDEO1"})
        wait_for_quality(driver, "hd1080")

        print("13. Leaving the video page pauses forcing")
        driver.execute_script("window.__ytmqNavigate('/');")
        wait_for_status(driver, {"state": "inactive", "reason": "not-video"})

        print("14. Invalid storage values in both areas are sanitized back to defaults")
        driver.execute_script("window.__ytmqNavigate('/watch?v=FOURTHVIDEO1');")
        wait_for_quality(driver, "hd1080")
        load_popup(driver, popup_handle, popup_url, "1080")
        wait_for_popup_active(driver)
        wait_for_storage(driver, {"maxQuality": "1080", "strictCap": False})
        stored = read_storage(driver)
        assert storage_settings(stored["local"]) == stored["sync"], "storage mirror drifted before invalid write"
        invalid = '\"><img src=x onerror=alert(1)>'
        write_storage(driver, {"maxQuality": invalid})
        wait_for_storage(driver, {"maxQuality": invalid})
        stored = read_storage(driver)
        assert stored["local"]["maxQuality"] == invalid
        assert stored["sync"]["maxQuality"] == invalid
        switch_to(driver, video_handle)
        wait_for_range_call(driver, "highres")
        wait_for_quality(driver, "highres")
        wait_for_status(driver, {
            "state": "active",
            "targetQuality": "highres",
            "preference": "highest",
        })

        renderer_errors = driver.execute_script(
            "return Array.isArray(window.__ytmqErrors) ? window.__ytmqErrors : [];"
        )
        assert renderer_errors == [], f"page errors: {renderer_errors}"

        print("\nFirefox E2E passed: synced storage, popup port, strict cap, per-video "
              "and per-channel overrides, options page, toggle, navigation and sanitization.")
    finally:
        if driver is not None:
            try:
                driver.quit()
            except Exception as error:
                print(f"Warning: WebDriver did not quit cleanly: {error}", file=sys.stderr)
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    try:
        run()
    except (AssertionError, TimeoutException, RuntimeError) as error:
        print(f"\nFirefox E2E failed: {error}", file=sys.stderr)
        raise SystemExit(1)
