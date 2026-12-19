"""Tests for the local check runner and optional browser smoke harness."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import run_browser_checks, run_checks  # noqa: E402


def test_check_runner_discovers_tests_and_handles_missing_node(monkeypatch) -> None:
    assert run_checks.JS_TESTS
    assert all(path.name.endswith(".test.mjs") for path in run_checks.JS_TESTS)
    assert run_checks.find_node() is not None

    monkeypatch.setattr(run_checks, "find_node", lambda: None)
    assert run_checks.main(["--js-only"]) == 1


def test_check_runner_rejects_conflicting_flags() -> None:
    with pytest.raises(SystemExit) as error:
        run_checks.main(["--js-only", "--python-only"])
    assert error.value.code == 2


def test_check_runner_dispatches_js_and_python_steps(monkeypatch) -> None:
    calls: list[tuple[str, list[str]]] = []

    def fake_run_step(title: str, command: list[str]) -> bool:
        calls.append((title, command))
        return True

    monkeypatch.setattr(run_checks, "find_node", lambda: "node")
    monkeypatch.setattr(run_checks, "run_step", fake_run_step)
    assert run_checks.main([]) == 0
    assert [title for title, _ in calls] == ["JavaScript tests", "Python tests"]
    js_command = calls[0][1]
    assert js_command[:2] == ["node", "--test"]
    assert all(command.endswith(".test.mjs") for command in js_command[2:])
    assert calls[1][1] == [sys.executable, "-m", "pytest"]

    calls.clear()
    assert run_checks.main(["--python-only"]) == 0
    assert [title for title, _ in calls] == ["Python tests"]

    calls.clear()
    assert run_checks.main(["--js-only"]) == 0
    assert [title for title, _ in calls] == ["JavaScript tests"]


def test_run_step_reports_start_failures(monkeypatch) -> None:
    def fail(*args, **kwargs):
        raise OSError("cannot execute")

    monkeypatch.setattr(run_checks.subprocess, "run", fail)
    assert run_checks.run_step("Broken step", ["does-not-exist"]) is False


def test_browser_harness_lists_expected_pages_and_arguments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert set(run_browser_checks.PAGE_CHECKS) == {
        "src/options/options.html",
        "src/popup/popup.html",
        "src/panel/panel.html",
    }
    profile = tmp_path / "profile"
    args = run_browser_checks.browser_args("browser.exe", profile)
    assert args[0] == "browser.exe"
    assert "--headless=new" in args
    assert f"--user-data-dir={profile}" in args
    assert f"--load-extension={ROOT}" in args
    assert f"--disable-extensions-except={ROOT}" in args

    monkeypatch.setattr(run_browser_checks.sys, "platform", "linux")
    linux_args = run_browser_checks.browser_args("browser.exe", profile)
    assert "--no-sandbox" in linux_args
    assert "--disable-dev-shm-usage" in linux_args


def test_browser_harness_missing_browser_skips_or_fails(monkeypatch, capsys) -> None:
    monkeypatch.setattr(run_browser_checks, "find_browser", lambda explicit=None: None)
    assert run_browser_checks.main([]) == 0
    assert "SKIP" in capsys.readouterr().out

    assert run_browser_checks.main(["--require-browser"]) == 1
    assert "FAIL" in capsys.readouterr().err

    assert run_browser_checks.main(["--browser", str(Path("missing-browser.exe"))]) == 1


def test_browser_harness_reports_discovery_and_render_failures(monkeypatch, capsys) -> None:
    monkeypatch.setattr(run_browser_checks, "find_browser", lambda explicit=None: "browser")
    monkeypatch.setattr(
        run_browser_checks,
        "discover_extension_id",
        lambda browser, timeout: (None, "service worker missing"),
    )
    assert run_browser_checks.run_checks("browser", 1.0) is False
    assert "service worker missing" in capsys.readouterr().err

    monkeypatch.setattr(
        run_browser_checks,
        "discover_extension_id",
        lambda browser, timeout: ("abcdefghijklmnopabcdefghijklmnop", ""),
    )
    monkeypatch.setattr(
        run_browser_checks,
        "render_page",
        lambda browser, extension_id, relative_path, timeout: (
            '<html lang="en"><head><title>AskThisPage</title></head>'
            f'<body id="app">missing markers</body></html>'
        ),
    )
    assert run_browser_checks.run_checks("browser", 1.0) is False
    error = capsys.readouterr().err
    assert "src/panel/panel.html" in error
    assert "missing" in error

    render_map = {
        "src/options/options.html": (
            '<html lang="ru"><title>Настройки AskThisPage</title>'
            '<input id="apiKeyInput"><input id="confirmActions"><button id="saveBtn">'
        ),
        "src/popup/popup.html": (
            '<html lang="ru"><title>AskThisPage</title><div id="app">'
            '<button id="askBtn"></button><button class="quick-btn" data-mode="where"></button>'
            '<button class="quick-btn" data-mode="translate"></button></div>'
        ),
        "src/panel/panel.html": (
            '<html lang="ru"><title>AskThisPage</title><div id="app">'
            '<div id="messages"></div><textarea id="promptInput"></textarea>'
            '<button class="quick-card" data-mode="where"></button>'
            '<button class="quick-card" data-mode="translate"></button></div>'
        ),
    }
    monkeypatch.setattr(
        run_browser_checks,
        "render_page",
        lambda browser, extension_id, relative_path, timeout: render_map[relative_path],
    )
    assert run_browser_checks.run_checks("browser", 1.0) is True
    assert "All 3 browser checks passed." in capsys.readouterr().out


def test_browser_harness_retries_flaky_page_render(monkeypatch, capsys) -> None:
    monkeypatch.setattr(run_browser_checks, "find_browser", lambda explicit=None: "browser")
    monkeypatch.setattr(
        run_browser_checks,
        "discover_extension_id",
        lambda browser, timeout: ("abcdefghijklmnopabcdefghijklmnop", ""),
    )
    calls: dict[str, int] = {}
    good_dom = {
        "src/options/options.html": (
            '<html lang="ru"><title>Настройки AskThisPage</title>'
            '<input id="apiKeyInput"><input id="confirmActions"><button id="saveBtn">'
        ),
        "src/popup/popup.html": (
            '<html lang="ru"><title>AskThisPage</title><div id="app">'
            '<button id="askBtn"></button><button class="quick-btn" data-mode="where"></button>'
            '<button class="quick-btn" data-mode="translate"></button></div>'
        ),
        "src/panel/panel.html": (
            '<html lang="ru"><title>AskThisPage</title><div id="app">'
            '<div id="messages"></div><textarea id="promptInput"></textarea>'
            '<button class="quick-card" data-mode="where"></button>'
            '<button class="quick-card" data-mode="translate"></button></div>'
        ),
    }

    def flaky_render(browser: str, extension_id: str, relative_path: str, timeout: float) -> str:
        calls[relative_path] = calls.get(relative_path, 0) + 1
        if relative_path == "src/popup/popup.html" and calls[relative_path] == 1:
            return '<html lang="ru"><title>AskThisPage</title><div id="app"></div>'
        return good_dom[relative_path]

    monkeypatch.setattr(run_browser_checks, "render_page", flaky_render)
    assert run_browser_checks.run_checks("browser", 1.0) is True
    assert calls["src/popup/popup.html"] == 2
    assert "All 3 browser checks passed." in capsys.readouterr().out


def test_browser_harness_find_browser_uses_explicit_path(tmp_path: Path) -> None:
    fake = tmp_path / "browser.exe"
    fake.write_bytes(b"")
    assert run_browser_checks.find_browser(str(fake)) == str(fake)
    assert run_browser_checks.find_browser(str(tmp_path / "missing.exe")) is None
