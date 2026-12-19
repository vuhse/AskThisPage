"""Documentation sanity checks: required guides exist and local links resolve."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent


def test_readme_and_docs_exist_with_content() -> None:
    readme = ROOT / "README.md"
    assert readme.is_file()
    text = readme.read_text(encoding="utf-8")
    assert len(text) > 1000
    assert "AskThisPage" in text
    for heading in ("## Возможности", "## Установка", "## Настройка", "## Приватность"):
        assert heading in text

    for name in ("ARCHITECTURE.md", "PROVIDERS.md", "DEVELOPMENT.md", "PRIVACY.md"):
        path = ROOT / "docs" / name
        assert path.is_file(), f"missing docs/{name}"
        content = path.read_text(encoding="utf-8")
        assert len(content) > 500, f"docs/{name} is too short"
        assert content.startswith("# "), f"docs/{name} should start with a title"


def test_markdown_local_links_resolve() -> None:
    markdown_files = [ROOT / "README.md", *sorted((ROOT / "docs").glob("*.md"))]
    link_re = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
    for markdown_file in markdown_files:
        text = markdown_file.read_text(encoding="utf-8")
        for target in link_re.findall(text):
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            clean = target.split("#", 1)[0]
            assert clean, f"empty link in {markdown_file.name}"
            resolved = (markdown_file.parent / clean).resolve()
            assert resolved.exists(), f"{markdown_file.name}: broken link {target}"


def test_package_scripts_reference_existing_scripts() -> None:
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    for script in ("check", "check:browser"):
        command = package["scripts"][script]
        match = re.search(r"scripts/([A-Za-z0-9_.-]+\.py)", command)
        assert match, f"{script} should reference a scripts/*.py file"
        assert (ROOT / "scripts" / match.group(1)).is_file()
        assert (ROOT / "scripts" / match.group(1)).read_text(encoding="utf-8").startswith(
            "#!/usr/bin/env python3"
        )
