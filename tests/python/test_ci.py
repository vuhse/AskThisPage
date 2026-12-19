"""Static checks for the GitHub Actions CI workflow."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"


def read_workflow() -> str:
    assert WORKFLOW.is_file(), "missing .github/workflows/ci.yml"
    return WORKFLOW.read_text(encoding="utf-8")


def test_workflow_triggers_on_main_develop_and_pull_requests() -> None:
    text = read_workflow()
    assert re.search(r"^name:\s*CI\s*$", text, re.M)
    assert "push:" in text and "pull_request:" in text
    assert "main" in text and "develop" in text
    assert "workflow_dispatch:" in text
    assert "contents: read" in text
    assert "cancel-in-progress: true" in text


def test_workflow_runs_python_js_and_browser_jobs() -> None:
    text = read_workflow()
    for job in ("python:", "javascript:", "browser:"):
        assert re.search(rf"^  {re.escape(job)}\s*$", text, re.M), f"missing job {job}"
    assert "python -m pytest" in text
    assert "python scripts/package_extension.py" in text
    assert "actions/upload-artifact@v4" in text
    assert "node --test tests/js/*.test.mjs" in text
    for version in ('"20"', '"22"', '"24"'):
        assert version in text, f"Node matrix is missing {version}"
    assert "actions/checkout@v4" in text
    assert "actions/setup-python@v5" in text
    assert "actions/setup-node@v4" in text
    assert "python scripts/run_checks.py" in text
    assert "scripts/run_browser_checks.py --require-browser" in text


def test_workflow_has_no_embedded_secrets_or_unpinned_network_install() -> None:
    text = read_workflow()
    assert "secrets." not in text
    assert "curl " not in text and "wget " not in text
    assert "continue-on-error: true" not in text
    assert not re.search(r"^\s*run:.*\b(echo|printf)\b.*api[_-]?key", text, re.M | re.I)


def test_package_json_exposes_package_script_matching_packager() -> None:
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    script = package["scripts"]["package"]
    assert script == "python scripts/package_extension.py"
    assert (ROOT / "scripts" / "package_extension.py").is_file()
