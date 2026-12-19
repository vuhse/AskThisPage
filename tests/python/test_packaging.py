"""Tests for the deterministic runtime-only extension packager."""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import package_extension  # noqa: E402


def test_collect_files_contains_only_runtime_assets() -> None:
    files = [path.as_posix() for path in package_extension.collect_files()]
    assert files == sorted(files)
    assert "manifest.json" in files
    assert "LICENSE" in files
    assert "icons/icon16.png" in files
    assert "icons/icon128.png" in files
    assert "icons/icon.svg" in files
    assert "_locales/ru/messages.json" in files
    assert "_locales/en/messages.json" in files
    assert "src/background/service-worker.js" in files
    assert "src/background/agent.js" in files
    assert "src/content/content.js" in files
    assert "src/panel/panel.html" in files
    assert "src/popup/popup.html" in files
    assert "src/options/options.html" in files
    assert "src/shared/settings.js" in files
    for forbidden_prefix in (
        "tests/",
        "test/",
        "docs/",
        "scripts/",
        "dist/",
        ".git/",
        ".venv/",
        ".github/",
    ):
        assert not any(path.startswith(forbidden_prefix) for path in files), forbidden_prefix
    for forbidden_name in (
        "package.json",
        "pyproject.toml",
        "requirements-dev.txt",
        "README.md",
        ".gitignore",
    ):
        assert forbidden_name not in files


def test_build_package_writes_manifest_locales_sources_and_icons(tmp_path: Path) -> None:
    output = package_extension.build_package(tmp_path / "extension.zip")
    assert output.is_file()
    assert output.stat().st_size > 10_000
    with zipfile.ZipFile(output) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert names == sorted(names)
        assert all("\\" not in name for name in names)
        assert "manifest.json" in names
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
        assert manifest["version"] == package_extension.load_manifest()["version"]
        referenced = [
            manifest["background"]["service_worker"],
            manifest["action"]["default_popup"],
            manifest["side_panel"]["default_path"],
            manifest["options_ui"]["page"],
            *manifest["content_scripts"][0]["js"],
            *manifest["icons"].values(),
            *manifest["action"]["default_icon"].values(),
        ]
        for relative in referenced:
            assert relative in names, f"packaged ZIP is missing {relative}"
        for name in names:
            info = archive.getinfo(name)
            assert info.date_time == package_extension.FIXED_DATE_TIME
            assert info.compress_type == zipfile.ZIP_DEFLATED
            assert (info.external_attr >> 16) == 0o100644
        assert not any(name.endswith((".pyc", ".map", ".log")) for name in names)


def test_package_is_reproducible(tmp_path: Path) -> None:
    first = package_extension.build_package(tmp_path / "first.zip")
    second = package_extension.build_package(tmp_path / "second.zip")
    assert first.read_bytes() == second.read_bytes()


def test_default_output_path_uses_manifest_version() -> None:
    manifest = package_extension.load_manifest()
    expected = ROOT / "dist" / f"askthispage-{manifest['version']}.zip"
    assert package_extension.default_output_path() == expected


def test_package_rejects_invalid_manifest_and_output_extension(tmp_path: Path) -> None:
    with pytest.raises(package_extension.PackagingError):
        package_extension.load_manifest(tmp_path)

    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "manifest.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(package_extension.PackagingError, match="not valid JSON"):
        package_extension.load_manifest(broken)

    (broken / "manifest.json").write_text('{"manifest_version": 2}', encoding="utf-8")
    with pytest.raises(package_extension.PackagingError, match="manifest_version"):
        package_extension.load_manifest(broken)

    with pytest.raises(package_extension.PackagingError, match="must end with .zip"):
        package_extension.build_package(tmp_path / "extension.tar")


def test_package_cli_reports_text_and_json_summaries(tmp_path: Path, capsys) -> None:
    out = tmp_path / "cli.zip"
    assert package_extension.main(["--out", str(out)]) == 0
    text = capsys.readouterr().out
    assert "Built" in text
    assert "version 0.1.0" in text
    assert out.is_file()

    out_json = tmp_path / "cli-json.zip"
    assert package_extension.main(["--out", str(out_json), "--json"]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert Path(summary["output"]) == out_json
    assert summary["version"] == "0.1.0"
    assert summary["files"] == len(package_extension.collect_files())
    assert summary["bytes"] == out_json.stat().st_size

    assert package_extension.main(["--out", str(tmp_path / "bad.tar")]) == 1
    assert "Packaging failed" in capsys.readouterr().err
