#!/usr/bin/env python3
"""Rasterize the mapped printable Smiley Sans glyphs into small PNG pages.

Requires Pillow and fontTools (build-time only):
  python3 -m pip install Pillow fonttools
  python3 scripts/generate_tv_smiley_atlas.py
"""

from __future__ import annotations

import json
import unicodedata
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = ROOT / "assets-tv" / "SmileySans-Oblique.ttf"
OUT_DIR = ROOT / "assets-tv" / "smiley-atlas"
LICENSE_PATH = ROOT / "public" / "fonts" / "OFL.txt"

UNITS = 88
STROKE = 2
FILL = (255, 204, 0, 255)
OUTLINE = (0, 0, 0, 255)
PAGE_WIDTH = 1024
PAGE_HEIGHT = 2048
GAP = 2


def printable(codepoint: int) -> bool:
    category = unicodedata.category(chr(codepoint))
    return not category.startswith("C") and category not in {"Zl", "Zp"}


def codepoint_order(codepoints: set[int]) -> list[int]:
    # Keep Latin text and common punctuation at the front for lazy page loading.
    preferred = set(range(0x20, 0x0250))
    preferred.update(range(0x2000, 0x2070))
    preferred.update(range(0x3000, 0x3040))
    preferred.update(range(0xFE10, 0xFE20))
    preferred.update(range(0xFE30, 0xFE53))
    preferred.update(range(0xFF01, 0xFF66))
    first = sorted(cp for cp in codepoints if cp in preferred)
    seen = set(first)
    return first + sorted(cp for cp in codepoints if cp not in seen)


def main() -> None:
    if not FONT_PATH.is_file():
        raise SystemExit(f"Missing font: {FONT_PATH}")
    if not LICENSE_PATH.is_file():
        raise SystemExit(f"Missing OFL license: {LICENSE_PATH}")

    font_data = TTFont(FONT_PATH, lazy=True)
    cmap = font_data.getBestCmap()
    codepoints = {cp for cp in cmap if printable(cp)}
    order = codepoint_order(codepoints)
    upem = font_data["head"].unitsPerEm
    advances = font_data["hmtx"].metrics

    raster_font = ImageFont.truetype(
        str(FONT_PATH), UNITS, layout_engine=ImageFont.Layout.BASIC
    )
    ascent, descent = raster_font.getmetrics()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old_page in OUT_DIR.glob("smiley-page-*.png"):
        old_page.unlink()

    pages: list[dict[str, object]] = []
    glyphs: dict[str, list[int | float]] = {}
    page = Image.new("RGBA", (PAGE_WIDTH, PAGE_HEIGHT), (0, 0, 0, 0))
    page_index = 0
    x = y = row_height = 0

    def save_page() -> None:
        filename = f"smiley-page-{len(pages)}.png"
        indexed = page.quantize(
            colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE
        )
        indexed.save(OUT_DIR / filename, format="PNG", optimize=True, compress_level=9)
        pages.append({"file": filename, "width": PAGE_WIDTH, "height": PAGE_HEIGHT})

    for cp in order:
        char = chr(cp)
        glyph_name = cmap[cp]
        advance_units = advances[glyph_name][0] * UNITS / upem
        bbox = raster_font.getbbox(char, anchor="ls", stroke_width=STROKE)

        if not bbox or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]:
            glyphs[str(cp)] = [0, 0, 0, 0, 0, 0, 0, round(advance_units, 2)]
            continue

        left, top, right, bottom = bbox
        width, height = right - left, bottom - top
        sprite = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        ImageDraw.Draw(sprite).text(
            (-left, -top),
            char,
            font=raster_font,
            anchor="ls",
            fill=FILL,
            stroke_width=STROKE,
            stroke_fill=OUTLINE,
        )
        ink = sprite.getchannel("A").getbbox()
        if not ink:
            glyphs[str(cp)] = [0, 0, 0, 0, 0, 0, 0, round(advance_units, 2)]
            continue
        ink_left, ink_top, ink_right, ink_bottom = ink
        sprite = sprite.crop(ink)
        left += ink_left
        top += ink_top
        bottom = top + sprite.height
        width, height = sprite.size

        if x + width + GAP > PAGE_WIDTH:
            x = 0
            y += row_height + GAP
            row_height = 0
        if y + height + GAP > PAGE_HEIGHT:
            save_page()
            page = Image.new("RGBA", (PAGE_WIDTH, PAGE_HEIGHT), (0, 0, 0, 0))
            page_index += 1
            x = y = row_height = 0

        page.alpha_composite(sprite, (x, y))
        glyphs[str(cp)] = [
            page_index,
            x,
            y,
            width,
            height,
            left,
            -bottom,
            round(advance_units, 2),
        ]
        x += width + GAP
        row_height = max(row_height, height)

    if x or y or not pages:
        save_page()

    license_lines = LICENSE_PATH.read_text(encoding="utf-8").splitlines()
    (OUT_DIR / "OFL.txt").write_text(
        "\n".join(line.rstrip() for line in license_lines) + "\n", encoding="utf-8"
    )
    readme = (
        "# Smiley Sans raster atlas\n\n"
        "Raster glyphs generated from the unmodified Smiley Sans Oblique source "
        "font (`assets-tv/SmileySans-Oblique.ttf`). Smiley Sans (得意黑) is by "
        "atelierAnchor, © 2022–2024 (https://atelier-anchor.com). The PNG pages "
        "and metrics are distributed under the SIL Open Font License 1.1; see "
        "[OFL.txt](OFL.txt). This directory contains PNG artwork and metrics, "
        "The atlas contains PNG artwork and glyph metrics.\n\n"
        "`atlas.js` calls `__followCueTvSmileyAtlasReady(metadata)` and lists "
        "each page and mapped printable Unicode glyph. Glyph records are "
        "`[page,x,y,w,h,offsetX,offsetY,advance]`; offsets and advance use "
        "88px-em units, with `offsetY` measured from the baseline to the "
        "bitmap bottom (positive upward).\n"
    )
    (OUT_DIR / "README.md").write_text(readme, encoding="utf-8")

    metadata = {
        "units": UNITS,
        "ascent": ascent,
        "descent": descent,
        "pages": pages,
        "glyphs": glyphs,
        "license": "SIL Open Font License 1.1",
        "attribution": "Smiley Sans (得意黑) by atelierAnchor, Copyright 2022-2024",
    }
    js = "(function(root){root.__followCueTvSmileyAtlasReady(" + json.dumps(
        metadata, ensure_ascii=True, separators=(",", ":")
    ) + ");})(this);\n"
    (OUT_DIR / "atlas.js").write_text(js, encoding="utf-8")
    print(
        f"Generated {len(glyphs)} glyphs across {len(pages)} pages "
        f"({PAGE_WIDTH}x{PAGE_HEIGHT}), {OUT_DIR}"
    )


if __name__ == "__main__":
    main()
