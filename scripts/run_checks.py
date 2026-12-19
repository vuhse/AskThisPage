#!/usr/bin/env python3
"""Run the full AskThisPage check suite: JavaScript tests and Python tests.

Usage:
    python scripts/run_checks.py
    python scripts/run_checks.py --js-only
    python scripts/run_checks.py --python-only
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS_TESTS = sorted((ROOT / "tests" / "js").glob("*.test.mjs"))


def find_node() -> str | None:
    """Locate Node from env, PATH or a portable install under .venv/node."""
    candidates: list[Path] = []
    env_node = os.environ.get("NODE")
    if env_node:
        candidates.append(Path(env_node))
    for name in ("node", "node.exe"):
        found = shutil.which(name)
        if found:
            candidates.append(Path(found))
    portable_root = ROOT / ".venv" / "node"
    if portable_root.is_dir():
        candidates.extend(sorted(portable_root.glob("node-*/node.exe"), reverse=True))
        candidates.extend(sorted(portable_root.glob("node-*/bin/node"), reverse=True))
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return None


def run_step(title: str, command: list[str]) -> bool:
    print(f"\n== {title} ==")
    print("$ " + " ".join(command))
    try:
        completed = subprocess.run(command, cwd=ROOT, check=False)
    except OSError as error:
        print(f"failed to start: {error}", file=sys.stderr)
        return False
    if completed.returncode != 0:
        print(f"{title} failed with exit code {completed.returncode}", file=sys.stderr)
        return False
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--js-only", action="store_true", help="Run only Node tests")
    parser.add_argument("--python-only", action="store_true", help="Run only pytest tests")
    args = parser.parse_args(argv)
    if args.js_only and args.python_only:
        parser.error("choose at most one of --js-only and --python-only")

    results: dict[str, bool] = {}

    if not args.python_only:
        node = find_node()
        if not node:
            print(
                "Node.js was not found. Install Node 20+ or place a portable build in .venv/node.",
                file=sys.stderr,
            )
            results["javascript"] = False
        elif not JS_TESTS:
            print("No JavaScript test files found under tests/js.", file=sys.stderr)
            results["javascript"] = False
        else:
            results["javascript"] = run_step(
                "JavaScript tests",
                [node, "--test", *(str(path.relative_to(ROOT)) for path in JS_TESTS)],
            )

    if not args.js_only:
        results["python"] = run_step("Python tests", [sys.executable, "-m", "pytest"])

    print("\n== Summary ==")
    for name, ok in results.items():
        print(f"{name}: {'PASS' if ok else 'FAIL'}")
    return 0 if all(results.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
