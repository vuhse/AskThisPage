"""Tests for the dependency-free PNG icon generator and committed assets."""

from __future__ import annotations

import struct
import sys
import zlib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import generate_icons  # noqa: E402


def parse_png(data: bytes) -> dict[str, object]:
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    offset = 8
    chunks: list[tuple[bytes, bytes]] = []
    while offset < len(data):
        (length,) = struct.unpack(">I", data[offset : offset + 4])
        kind = data[offset + 4 : offset + 8]
        payload = data[offset + 8 : offset + 8 + length]
        (crc,) = struct.unpack(">I", data[offset + 8 + length : offset + 12 + length])
        assert crc == (zlib.crc32(kind + payload) & 0xFFFFFFFF), f"bad CRC for {kind!r}"
        chunks.append((kind, payload))
        offset += 12 + length
        if kind == b"IEND":
            break
    assert offset == len(data), "trailing bytes after IEND"
    assert chunks[-1][0] == b"IEND" and chunks[-1][1] == b""
    kinds = [kind for kind, _ in chunks]
    assert kinds[0] == b"IHDR"
    assert b"IDAT" in kinds
    ihdr = chunks[0][1]
    width, height, bit_depth, color_type, compression, filter_method, interlace = struct.unpack(
        ">IIBBBBB", ihdr
    )
    assert bit_depth == 8
    assert color_type == 6  # RGBA
    assert compression == 0
    assert filter_method == 0
    assert interlace == 0
    raw = zlib.decompress(b"".join(payload for kind, payload in chunks if kind == b"IDAT"))
    assert len(raw) == height * (1 + width * 4)
    for row in range(height):
        start = row * (1 + width * 4)
        assert raw[start] == 0, "generator must emit filter type 0 rows"
    return {
        "width": width,
        "height": height,
        "raw": raw,
        "chunks": chunks,
    }


@pytest.mark.parametrize("size", generate_icons.SIZES)
def test_committed_icons_are_valid_rgba_pngs_with_expected_size(size: int) -> None:
    path = ROOT / "icons" / f"icon{size}.png"
    assert path.exists(), f"missing {path}"
    parsed = parse_png(path.read_bytes())
    assert parsed["width"] == size
    assert parsed["height"] == size
    raw = parsed["raw"]
    assert isinstance(raw, bytes)
    first_pixel = raw[1:5]
    assert first_pixel == b"\x00\x00\x00\x00", "rounded tile corner should be transparent"
    center_offset = (size // 2) * (1 + size * 4) + 1 + (size // 2) * 4
    center_alpha = raw[center_offset + 3]
    assert center_alpha == 255, "center of the icon should be opaque"


def test_committed_svg_matches_template() -> None:
    svg = (ROOT / "icons" / "icon.svg").read_text(encoding="utf-8")
    assert svg == generate_icons.SVG_TEMPLATE
    assert 'aria-label="AskThisPage"' in svg
    assert "#4F46E5" in svg and "#7C3AED" in svg


def test_generate_reproduces_small_icons_and_svg(tmp_path: Path) -> None:
    written = generate_icons.generate(tmp_path, (16, 32))
    assert [path.name for path in written] == ["icon16.png", "icon32.png", "icon.svg"]
    for name in ("icon16.png", "icon32.png"):
        generated = parse_png((tmp_path / name).read_bytes())
        committed = parse_png((ROOT / "icons" / name).read_bytes())
        # Compressed IDAT bytes can differ between zlib builds on different platforms;
        # the rendered RGBA pixels must match exactly.
        assert generated["width"] == committed["width"]
        assert generated["height"] == committed["height"]
        assert generated["raw"] == committed["raw"]
    assert (tmp_path / "icon.svg").read_text(encoding="utf-8") == generate_icons.SVG_TEMPLATE


def test_render_icon_is_deterministic_and_has_bounds_checking() -> None:
    first = generate_icons.render_icon(16)
    second = generate_icons.render_icon(16)
    assert first == second
    parsed = parse_png(first)
    assert parsed["width"] == 16 and parsed["height"] == 16
    assert generate_icons.SUPERSAMPLE == 4


def test_sample_pixel_and_sampling_points() -> None:
    assert generate_icons.sample_pixel(-5.0, -5.0) == (0, 0, 0, 0)
    dot_pixel = generate_icons.sample_pixel(48.0, 56.0)
    assert dot_pixel[3] == 255
    inside_bubble = generate_icons.sample_pixel(64.0, 40.0)
    assert inside_bubble[3] == 255

    points = generate_icons.sampling_points(0, 0, 128)
    assert len(points) == generate_icons.SUPERSAMPLE**2
    scale = generate_icons.GRID / 128
    assert all(0 < x < scale and 0 < y < scale for x, y in points)

    assert generate_icons.clamp(5, 0, 1) == 1
    assert generate_icons.clamp(-2, 0, 1) == 0
    assert generate_icons.clamp(0.25, 0, 1) == 0.25
    assert generate_icons.mix((10, 20, 30), (110, 120, 130), 0.5) == (60, 70, 80)
    assert generate_icons.mix((10, 20, 30), (110, 120, 130), 0) == (10, 20, 30)
    assert generate_icons.mix((10, 20, 30), (110, 120, 130), 1) == (110, 120, 130)


def test_sdf_helpers_return_signed_distances() -> None:
    assert generate_icons.rounded_box_sdf(64, 64, 64, 64, 58, 58, 28) < 0
    assert generate_icons.rounded_box_sdf(0, 0, 64, 64, 58, 58, 28) > 0
    assert generate_icons.circle_sdf(64, 56, 64, 56, 5.4) == pytest.approx(-5.4)
    triangle = [(40, 40), (80, 40), (60, 80)]
    assert generate_icons.convex_polygon_sdf(60, 50, triangle) < 0
    assert generate_icons.convex_polygon_sdf(10, 10, triangle) > 0


def test_png_bytes_and_chunk_helpers() -> None:
    rows = [b"\x01\x02\x03\x04", b"\x05\x06\x07\x08"]
    png = generate_icons.png_bytes(1, 2, rows)
    parsed = parse_png(png)
    assert parsed["width"] == 1 and parsed["height"] == 2
    assert parsed["chunks"][1][0] == b"IDAT"
    chunk = generate_icons.chunk(b"tEXt", b"key\x00value")
    assert chunk[:4] == struct.pack(">I", 9)
    assert chunk[4:8] == b"tEXt"
