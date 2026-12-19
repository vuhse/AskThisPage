#!/usr/bin/env python3
"""Build a clean, reproducible ZIP archive of the runtime extension files.

Only files needed by Chromium are included: manifest.json, icons/, _locales/,
src/ and LICENSE. Tests, docs, scripts, project metadata and development
artifacts are excluded.

Usage:
    python scripts/package_extension.py
    python scripts/package_extension.py --out dist/askthispage.zip
"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = ROOT / "dist"
RUNTIME_ROOTS = ("manifest.json", "icons", "_locales", "src", "LICENSE")
FORBIDDEN_PARTS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    "tests",
    "test",
    "docs",
    "scripts",
    "dist",
}
FIXED_DATE_TIME = (1980, 1, 1, 0, 0, 0)


class PackagingError(RuntimeError):
    """Raised when the extension tree cannot be packaged safely."""


def load_manifest(root: Path = ROOT) -> dict:
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        raise PackagingError(f"manifest.json not found in {root}")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise PackagingError(f"manifest.json is not valid JSON: {error}") from error
    if manifest.get("manifest_version") != 3:
        raise PackagingError("manifest_version must be 3")
    if not manifest.get("version"):
        raise PackagingError("manifest.json is missing version")
    return manifest


def collect_files(root: Path = ROOT) -> list[Path]:
    """Return sorted relative paths of runtime files under *root*."""
    root = root.resolve()
    files: list[Path] = []
    for entry in RUNTIME_ROOTS:
        path = root / entry
        if not path.exists():
            continue
        if path.is_file():
            files.append(path)
            continue
        for candidate in path.rglob("*"):
            if not candidate.is_file():
                continue
            relative = candidate.relative_to(root)
            if any(part in FORBIDDEN_PARTS for part in relative.parts):
                continue
            if any(part.startswith(".") for part in relative.parts):
                continue
            if candidate.name.endswith((".pyc", ".pyo", ".map", ".log")):
                continue
            files.append(candidate)
    relative_files = sorted(path.relative_to(root).as_posix() for path in files)
    if "manifest.json" not in relative_files:
        raise PackagingError("manifest.json is missing from the runtime file list")
    return [Path(item) for item in relative_files]


def default_output_path(root: Path = ROOT) -> Path:
    manifest = load_manifest(root)
    return root / "dist" / f"askthispage-{manifest['version']}.zip"


def build_package(out_path: Path | None = None, root: Path = ROOT) -> Path:
    """Write a deterministic extension ZIP and return its path."""
    root = root.resolve()
    load_manifest(root)
    out_path = Path(out_path) if out_path is not None else default_output_path(root)
    if not out_path.is_absolute():
        out_path = (Path.cwd() / out_path).resolve()
    if out_path.suffix.lower() != ".zip":
        raise PackagingError("output path must end with .zip")

    relative_files = collect_files(root)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for relative in relative_files:
            info = zipfile.ZipInfo(relative.as_posix(), date_time=FIXED_DATE_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            info.create_system = 3
            archive.writestr(info, (root / relative).read_bytes(), compresslevel=9)
    return out_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Output ZIP path (default: dist/askthispage-<version>.zip)",
    )
    parser.add_argument("--json", action="store_true", help="Print a JSON summary")
    args = parser.parse_args(argv)
    try:
        output = build_package(args.out)
        manifest = load_manifest()
        relative = collect_files()
    except (PackagingError, OSError) as error:
        print(f"Packaging failed: {error}", file=sys.stderr)
        return 1
    summary = {
        "output": str(output),
        "version": manifest["version"],
        "files": len(relative),
        "bytes": output.stat().st_size,
    }
    if args.json:
        print(json.dumps(summary, ensure_ascii=False))
    else:
        print(
            f"Built {output} ({summary['files']} files, {summary['bytes']} bytes, "
            f"version {summary['version']})"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
