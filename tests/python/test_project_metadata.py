"""Structural checks for the MV3 manifest, locales and repository layout."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CONTENT_FILES = [
    "src/content/dom-utils.js",
    "src/content/extractor.js",
    "src/content/actions.js",
    "src/content/content.js",
]


def load_json(relative: str) -> dict:
    return json.loads((ROOT / relative).read_text(encoding="utf-8"))


def test_manifest_matches_package_version_and_declares_mv3() -> None:
    manifest = load_json("manifest.json")
    package = load_json("package.json")
    assert manifest["manifest_version"] == 3
    assert manifest["version"] == package["version"] == "0.1.0"
    assert manifest["default_locale"] == "ru"
    assert manifest["background"]["type"] == "module"
    assert manifest["options_ui"]["open_in_tab"] is True
    assert manifest["omnibox"]["keyword"] == "ask"
    assert manifest["action"]["default_popup"] == "src/popup/popup.html"
    assert manifest["side_panel"]["default_path"] == "src/panel/panel.html"
    assert manifest["options_ui"]["page"] == "src/options/options.html"


def test_manifest_permissions_and_content_scripts() -> None:
    manifest = load_json("manifest.json")
    assert set(manifest["permissions"]) == {
        "activeTab",
        "contextMenus",
        "omnibox",
        "scripting",
        "sidePanel",
        "storage",
        "tabs",
    }
    assert manifest["host_permissions"] == ["<all_urls>"]
    assert len(manifest["content_scripts"]) == 1
    content_script = manifest["content_scripts"][0]
    assert content_script["matches"] == ["<all_urls>"]
    assert content_script["js"] == CONTENT_FILES
    assert content_script["run_at"] == "document_idle"
    assert content_script["all_frames"] is False


def test_manifest_csp_disallows_inline_and_remote_scripts() -> None:
    manifest = load_json("manifest.json")
    csp = manifest["content_security_policy"]["extension_pages"]
    assert "script-src 'self'" in csp
    assert "object-src 'self'" in csp
    assert "unsafe-inline" not in csp
    assert "unsafe-eval" not in csp
    assert "http:" not in csp and "https:" not in csp


def test_all_manifest_referenced_files_exist() -> None:
    manifest = load_json("manifest.json")
    referenced = [
        manifest["background"]["service_worker"],
        manifest["action"]["default_popup"],
        manifest["side_panel"]["default_path"],
        manifest["options_ui"]["page"],
        *manifest["icons"].values(),
        *manifest["action"]["default_icon"].values(),
        *CONTENT_FILES,
    ]
    for relative in referenced:
        assert (ROOT / relative).is_file(), f"manifest references missing file: {relative}"
    assert (ROOT / "icons" / "icon.svg").is_file()


def test_manifest_command_descriptions_use_locale_placeholders() -> None:
    manifest = load_json("manifest.json")
    assert set(manifest["commands"]) == {"open-panel", "translate-selection"}
    locales = {
        name: load_json(f"_locales/{name}/messages.json") for name in ("ru", "en")
    }
    assert set(locales["ru"]) == set(locales["en"])
    for command in manifest["commands"].values():
        match = re.fullmatch(r"__MSG_([A-Za-z0-9_]+)__", command["description"])
        assert match, command["description"]
        key = match.group(1)
        assert key in locales["ru"] and key in locales["en"]
        assert command["suggested_key"]["default"]
        assert command["suggested_key"]["mac"]
    for name, messages in locales.items():
        for key, entry in messages.items():
            assert isinstance(entry.get("message"), str), f"{name}/{key}"
            assert entry["message"].strip(), f"{name}/{key} is empty"


def test_extension_html_pages_have_no_inline_scripts_or_handlers() -> None:
    pages = [
        "src/panel/panel.html",
        "src/popup/popup.html",
        "src/options/options.html",
    ]
    for relative in pages:
        html = (ROOT / relative).read_text(encoding="utf-8")
        scripts = re.findall(r"<script\b([^>]*)>([\s\S]*?)</script>", html, re.I)
        assert scripts, f"{relative} should include a script"
        for attrs, body in scripts:
            assert re.search(r'\bsrc="[^"]+"', attrs), f"{relative} has inline script"
            assert body.strip() == "", f"{relative} has inline script body"
        assert not re.search(r"\son[a-z]+\s*=", html, re.I), f"{relative} has inline handler"


def test_required_project_files_exist() -> None:
    for relative in (
        "README.md",
        "LICENSE",
        "package.json",
        "pyproject.toml",
        "requirements-dev.txt",
        ".gitignore",
        "scripts/generate_icons.py",
        "src/background/agent.js",
        "src/background/service-worker.js",
        "src/shared/i18n.js",
        "src/shared/settings.js",
    ):
        assert (ROOT / relative).exists(), f"missing {relative}"


def test_js_sources_do_not_use_eval_or_dynamic_function() -> None:
    for path in (ROOT / "src").rglob("*.js"):
        source = path.read_text(encoding="utf-8")
        assert not re.search(r"\beval\s*\(", source), f"{path} uses eval"
        assert not re.search(r"\bnew\s+Function\s*\(", source), f"{path} uses new Function"


def test_gitignore_excludes_secrets_environment_and_build_artifacts() -> None:
    ignore = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
    for entry in (".venv/", "dist/", "*.zip", ".env", "secrets.json", "test-results/"):
        assert entry in ignore, f"missing gitignore entry {entry}"
