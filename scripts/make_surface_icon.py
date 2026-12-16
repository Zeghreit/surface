#!/usr/bin/env python3
"""Build Surface brand icon assets (assets/surface.png + assets/surface.ico).

The design follows Surface's favicon / Kubik design code: a dark cut-corner
tile with the signal-orange border and the lime canvas bar.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
SIZE = 1024
MARGIN = 32
BORDER = 34
OUTER = [(MARGIN, MARGIN), (SIZE - MARGIN, MARGIN), (SIZE - MARGIN, SIZE - 350), (SIZE - 350, SIZE - MARGIN), (MARGIN, SIZE - MARGIN)]
INSET = BORDER
CUT_SUM = (SIZE - MARGIN) + (SIZE - 350) - INSET * 1.41421356
INNER = [(MARGIN + INSET, MARGIN + INSET), (SIZE - MARGIN - INSET, MARGIN + INSET),
         (SIZE - MARGIN - INSET, CUT_SUM - (SIZE - MARGIN - INSET)),
         (CUT_SUM - (SIZE - MARGIN - INSET), SIZE - MARGIN - INSET),
         (MARGIN + INSET, SIZE - MARGIN - INSET)]


def gradient(w: int, h: int, top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        r = round(top[0] + (bottom[0] - top[0]) * t)
        g = round(top[1] + (bottom[1] - top[1]) * t)
        b = round(top[2] + (bottom[2] - top[2]) * t)
        for x in range(w):
            px[x, y] = (r, g, b)
    return img


def main() -> int:
    ASSETS.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # orange outer tile
    draw.polygon(OUTER, fill=(255, 82, 48, 255))
    # dark inner tile with a subtle vertical gradient
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).polygon(INNER, fill=255)
    dark = gradient(SIZE, SIZE, (30, 36, 44), (11, 14, 18)).convert("RGBA")
    img.paste(dark, (0, 0), mask)
    draw = ImageDraw.Draw(img)
    # lime canvas bar (favicon proportions, slightly taller for balance)
    bar = (272, 342, 752, 614)
    bar_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(bar_mask).rectangle(bar, fill=255)
    lime = gradient(SIZE, SIZE, (228, 255, 86), (193, 236, 47)).convert("RGBA")
    img.paste(lime, (0, 0), bar_mask)
    # subtle dark shelf under the bar for depth at large sizes
    draw = ImageDraw.Draw(img)
    draw.rectangle((272, 614, 752, 626), fill=(11, 14, 18, 160))
    png = img.resize((512, 512), Image.LANCZOS)
    png_path = ASSETS / "surface.png"
    png.save(png_path, format="PNG", optimize=True)
    ico_path = ASSETS / "surface.ico"
    img.save(ico_path, format="ICO", sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)])
    print(f"wrote {png_path.name} ({png_path.stat().st_size} bytes) and {ico_path.name} ({ico_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
