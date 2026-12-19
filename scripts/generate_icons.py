#!/usr/bin/env python3
"""Generate AskThisPage PNG icons with only the Python standard library.

The artwork is rendered from signed distance fields with 4x4 supersampling, so
the output is crisp at small toolbar sizes and does not require Pillow, Cairo or
a browser to be installed.

Usage:
    python scripts/generate_icons.py
"""

from __future__ import annotations

import argparse
import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "icons"
SIZES = (16, 32, 48, 128)

# Design grid is 128 x 128 units; all coordinates below use that grid.
GRID = 128.0
GRADIENT_START = (79, 70, 229)  # indigo-600 #4F46E5
GRADIENT_END = (124, 58, 237)  # violet-600 #7C3AED
DOT_START = (67, 56, 202)  # indigo-700 #4338CA
DOT_END = (109, 40, 217)  # violet-700 #6D28D9
WHITE = (255, 255, 255)
SUPERSAMPLE = 4


def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def mix(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return (
        round(a[0] + (b[0] - a[0]) * t),
        round(a[1] + (b[1] - a[1]) * t),
        round(a[2] + (b[2] - a[2]) * t),
    )


def rounded_box_sdf(px: float, py: float, cx: float, cy: float, hx: float, hy: float, radius: float) -> float:
    qx = abs(px - cx) - hx + radius
    qy = abs(py - cy) - hy + radius
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - radius


def circle_sdf(px: float, py: float, cx: float, cy: float, radius: float) -> float:
    return math.hypot(px - cx, py - cy) - radius


def convex_polygon_sdf(px: float, py: float, points: list[tuple[float, float]]) -> float:
    """Signed distance to a convex polygon (negative inside), clockwise or ccw."""
    count = len(points)
    # Determine winding so the inside test works for either orientation.
    area = 0.0
    for index in range(count):
        x1, y1 = points[index]
        x2, y2 = points[(index + 1) % count]
        area += x1 * y2 - x2 * y1
    orientation = 1.0 if area > 0 else -1.0

    min_dist_sq = float("inf")
    inside = True
    for index in range(count):
        ax, ay = points[index]
        bx, by = points[(index + 1) % count]
        ex, ey = bx - ax, by - ay
        wx, wy = px - ax, py - ay
        t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey))
        dx, dy = wx - ex * t, wy - ey * t
        min_dist_sq = min(min_dist_sq, dx * dx + dy * dy)
        cross = ex * wy - ey * wx
        if cross * orientation < 0:
            inside = False
    distance = math.sqrt(min_dist_sq)
    return -distance if inside else distance


def sampling_points(px: int, py: int, size: int) -> list[tuple[float, float]]:
    step = 1.0 / SUPERSAMPLE
    offset = step / 2.0
    scale = GRID / size
    points: list[tuple[float, float]] = []
    for sy in range(SUPERSAMPLE):
        for sx in range(SUPERSAMPLE):
            points.append(((px + sx * step + offset) * scale, (py + sy * step + offset) * scale))
    return points


def sample_pixel(x: float, y: float) -> tuple[int, int, int, int]:
    """Return straight-alpha RGBA for one sample point in design coordinates."""
    # Rounded-square app tile.
    background_sdf = rounded_box_sdf(x, y, 64.0, 64.0, 58.0, 58.0, 28.0)
    background_alpha = 1.0 if background_sdf <= 0.0 else 0.0
    if background_alpha == 0.0:
        return (0, 0, 0, 0)

    # Diagonal gradient with a soft top-left sheen.
    diagonal = clamp((x + y) / (2.0 * GRID))
    base = mix(GRADIENT_START, GRADIENT_END, diagonal)
    sheen = clamp(1.0 - math.hypot(x - 34.0, y - 24.0) / 86.0) * 0.16
    base = mix(base, WHITE, sheen)

    # Speech bubble: rounded body + tail.
    body_sdf = rounded_box_sdf(x, y, 64.0, 56.0, 42.0, 31.0, 21.0)
    tail_sdf = convex_polygon_sdf(x, y, [(37.0, 78.0), (58.0, 80.0), (41.0, 108.0)])
    bubble_sdf = min(body_sdf, tail_sdf)
    bubble_alpha = 1.0 if bubble_sdf <= 0.0 else 0.0

    color = base
    if bubble_alpha > 0.0:
        color = WHITE

        # Three dots inside the bubble, painted with the dark violet gradient.
        dot_color = mix(DOT_START, DOT_END, diagonal)
        for cx in (48.0, 64.0, 80.0):
            if circle_sdf(x, y, cx, 56.0, 5.4) <= 0.0:
                color = dot_color
                break

    return (color[0], color[1], color[2], 255)


def render_icon(size: int) -> bytes:
    """Render one square RGBA icon and return raw PNG-ready rows."""
    rows: list[bytes] = []
    total_samples = SUPERSAMPLE * SUPERSAMPLE
    for py in range(size):
        row = bytearray()
        for px in range(size):
            alpha_sum = 0
            red_sum = 0
            green_sum = 0
            blue_sum = 0
            for sx, sy in sampling_points(px, py, size):
                r, g, b, a = sample_pixel(sx, sy)
                alpha_sum += a
                red_sum += r * a
                green_sum += g * a
                blue_sum += b * a
            if alpha_sum == 0:
                row.extend((0, 0, 0, 0))
                continue
            alpha = alpha_sum / total_samples
            # Un-premultiply the colour that was accumulated with alpha.
            red = red_sum / alpha_sum
            green = green_sum / alpha_sum
            blue = blue_sum / alpha_sum
            row.extend(
                (
                    round(clamp(red, 0, 255)),
                    round(clamp(green, 0, 255)),
                    round(clamp(blue, 0, 255)),
                    round(clamp(alpha, 0, 1) * 255),
                )
            )
        rows.append(bytes(row))
    return png_bytes(size, size, rows)


def chunk(kind: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(kind + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


def png_bytes(width: int, height: int, rows: list[bytes]) -> bytes:
    raw = b"".join(b"\x00" + row for row in rows)
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


SVG_TEMPLATE = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="AskThisPage">
  <defs>
    <linearGradient id="bg" x1="16" y1="12" x2="112" y2="118" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#4F46E5"/>
      <stop offset="1" stop-color="#7C3AED"/>
    </linearGradient>
    <linearGradient id="dots" x1="40" y1="50" x2="88" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#4338CA"/>
      <stop offset="1" stop-color="#6D28D9"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#bg)"/>
  <path d="M64 25c-23.2 0-42 14-42 31 0 7.6 3.7 14.6 9.8 20L41 108l21.6-15.2c.5 0 .9.1 1.4.1 23.2 0 42-14 42-31S87.2 25 64 25Z" fill="#fff"/>
  <circle cx="48" cy="56" r="5.4" fill="url(#dots)"/>
  <circle cx="64" cy="56" r="5.4" fill="url(#dots)"/>
  <circle cx="80" cy="56" r="5.4" fill="url(#dots)"/>
</svg>
"""


def generate(output_dir: Path, sizes: tuple[int, ...] = SIZES) -> list[Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for size in sizes:
        target = output_dir / f"icon{size}.png"
        target.write_bytes(render_icon(size))
        written.append(target)
    svg_path = output_dir / "icon.svg"
    svg_path.write_text(SVG_TEMPLATE, encoding="utf-8", newline="\n")
    written.append(svg_path)
    return written


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUTPUT, help="Output directory for icons")
    args = parser.parse_args()
    for path in generate(args.out):
        print(f"wrote {path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
