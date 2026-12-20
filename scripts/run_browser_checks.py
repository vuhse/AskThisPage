#!/usr/bin/env python3
"""Optional Chromium/Edge headless smoke test for the AskThisPage extension.

The harness starts a temporary browser profile with the unpacked extension,
waits for its MV3 service worker to appear in the DevTools target list, then
renders the options, popup and side-panel pages with --dump-dom and checks
that their scripts localized and populated the UI.

Usage:
    python scripts/run_browser_checks.py
    python scripts/run_browser_checks.py --browser "C:/path/to/chrome.exe"
    python scripts/run_browser_checks.py --require-browser
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
SERVICE_WORKER_SUFFIX = "/src/background/service-worker.js"
RENDER_ATTEMPTS = 3
VIRTUAL_TIME_BUDGET_MS = 6000

PAGE_CHECKS: dict[str, tuple[str, ...]] = {
    "src/options/options.html": (
        'id="apiKeyInput"',
        'id="confirmActions"',
        'id="saveBtn"',
    ),
    "src/popup/popup.html": (
        'id="app"',
        'id="askBtn"',
        'class="quick-btn"',
        'data-mode="where"',
        'data-mode="translate"',
    ),
    "src/panel/panel.html": (
        'id="app"',
        'id="messages"',
        'id="promptInput"',
        'class="quick-card"',
        'data-mode="where"',
        'data-mode="translate"',
    ),
}

COMMON_BROWSER_PATHS = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
)


def find_browser(explicit: str | None = None) -> str | None:
    if explicit:
        return explicit if Path(explicit).is_file() else None
    env_browser = os.environ.get("BROWSER")
    candidates: list[str] = [env_browser] if env_browser else []
    for name in ("msedge", "microsoft-edge", "google-chrome", "chrome", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    candidates.extend(COMMON_BROWSER_PATHS)
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def browser_args(browser: str, profile: Path) -> list[str]:
    args = [
        browser,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--metrics-recording-only",
        f"--user-data-dir={profile}",
        f"--load-extension={ROOT}",
        f"--disable-extensions-except={ROOT}",
    ]
    if sys.platform.startswith("linux"):
        # GitHub-hosted Ubuntu runners restrict user namespaces and /dev/shm.
        args.extend(["--no-sandbox", "--disable-dev-shm-usage"])
    return args


def terminate_process(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        process.terminate()
    try:
        process.wait(timeout=8)
    except subprocess.TimeoutExpired:
        process.kill()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


def discover_extension_id(browser: str, timeout: float) -> tuple[str | None, str]:
    """Load the extension in a temporary profile and read its extension ID."""
    with tempfile.TemporaryDirectory(prefix="atp-browser-") as temp_dir:
        profile = Path(temp_dir) / "profile"
        profile.mkdir()
        process = subprocess.Popen(
            browser_args(browser, profile)
            + ["--remote-debugging-port=0", "about:blank"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        try:
            port_file = profile / "DevToolsActivePort"
            deadline = time.monotonic() + timeout
            port: str | None = None
            while time.monotonic() < deadline:
                if port_file.exists():
                    lines = port_file.read_text(encoding="utf-8").splitlines()
                    if lines:
                        port = lines[0].strip()
                        break
                if process.poll() is not None:
                    break
                time.sleep(0.1)

            if not port:
                stderr = b""
                if process.poll() is not None and process.stderr:
                    stderr = process.stderr.read()
                return None, f"DevTools port was not published. {stderr.decode(errors='replace')[-600:]}"

            extension_id: str | None = None
            last_error = ""
            while time.monotonic() < deadline:
                try:
                    with urllib.request.urlopen(
                        f"http://127.0.0.1:{port}/json/list", timeout=1.5
                    ) as response:
                        targets = json.load(response)
                    for target in targets:
                        url = target.get("url", "")
                        # Chromium reports the MV3 worker as "service_worker" (older
                        # builds may expose it as "background_page"), so match by URL.
                        if url.endswith(SERVICE_WORKER_SUFFIX):
                            extension_id = urlsplit(url).netloc
                            break
                    if extension_id:
                        break
                except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
                    last_error = str(error)
                time.sleep(0.2)

            if not extension_id:
                return None, f"Extension service worker target was not found. {last_error}"
            return extension_id, ""
        finally:
            terminate_process(process)


def render_page(browser: str, extension_id: str, relative_path: str, timeout: float) -> str:
    with tempfile.TemporaryDirectory(prefix="atp-page-") as temp_dir:
        profile = Path(temp_dir) / "profile"
        command = browser_args(browser, profile) + [
            f"--virtual-time-budget={VIRTUAL_TIME_BUDGET_MS}",
            "--dump-dom",
            f"chrome-extension://{extension_id}/{relative_path}",
        ]
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        if completed.returncode != 0:
            raise RuntimeError(
                f"--dump-dom failed for {relative_path} (exit {completed.returncode}): "
                f"{completed.stderr[-400:]}"
            )
        return completed.stdout


def run_checks(browser: str, timeout: float) -> bool:
    print(f"Browser: {browser}")
    extension_id, error = discover_extension_id(browser, timeout)
    if not extension_id:
        print(f"FAIL: {error}", file=sys.stderr)
        return False
    print(f"PASS: extension loaded (id {extension_id})")

    results: dict[str, bool] = {}
    for relative_path, markers in PAGE_CHECKS.items():
        last_error = ""
        last_missing: list[str] = []
        passed = False
        for _attempt in range(RENDER_ATTEMPTS):
            try:
                dom = render_page(browser, extension_id, relative_path, timeout)
            except (subprocess.SubprocessError, RuntimeError, OSError) as error:
                last_error = str(error)
                last_missing = []
                continue
            last_error = ""
            missing = [marker for marker in markers if marker not in dom]
            if 'id="app"' in dom and "<title>" in dom:
                title = dom.split("<title>", 1)[1].split("</title>", 1)[0].strip()
                if not title or title.startswith("__MSG_"):
                    missing.append("localized <title>")
            if "<html" not in dom or "lang=" not in dom:
                missing.append("localized <html lang>")
            last_missing = missing
            if not missing:
                passed = True
                break
        if passed:
            print(f"PASS: {relative_path} rendered with localized UI")
            results[relative_path] = True
        elif last_error:
            print(f"FAIL: {relative_path}: {last_error}", file=sys.stderr)
            results[relative_path] = False
        else:
            print(f"FAIL: {relative_path}: missing {', '.join(last_missing)}", file=sys.stderr)
            results[relative_path] = False

    failed = [path for path, ok in results.items() if not ok]
    if failed:
        print(f"\nBrowser checks failed for: {', '.join(failed)}", file=sys.stderr)
        return False
    print(f"\nAll {len(results)} browser checks passed.")
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", help="Path to an Edge/Chromium/Chrome executable")
    parser.add_argument(
        "--require-browser",
        action="store_true",
        help="Fail instead of skipping when no supported browser is installed",
    )
    parser.add_argument("--timeout", type=float, default=20.0, help="Startup timeout in seconds")
    args = parser.parse_args(argv)

    browser = find_browser(args.browser)
    if not browser:
        message = "No Edge/Chromium/Chrome executable found."
        if args.require_browser or args.browser:
            print(f"FAIL: {message}", file=sys.stderr)
            return 1
        print(f"SKIP: {message} Install a browser or pass --browser to run the smoke test.")
        return 0
    return 0 if run_checks(browser, args.timeout) else 1


if __name__ == "__main__":
    raise SystemExit(main())
