# Smiley Sans raster atlas

Raster glyphs generated from the unmodified Smiley Sans Oblique source font (`assets-tv/SmileySans-Oblique.ttf`). Smiley Sans (得意黑) is by atelierAnchor, © 2022–2024 (https://atelier-anchor.com). The PNG pages and metrics are distributed under the SIL Open Font License 1.1; see [OFL.txt](OFL.txt). This directory contains PNG artwork and metrics, The atlas contains PNG artwork and glyph metrics.

`atlas.js` calls `__followCueTvSmileyAtlasReady(metadata)` and lists each page and mapped printable Unicode glyph. Glyph records are `[page,x,y,w,h,offsetX,offsetY,advance]`; offsets and advance use 88px-em units, with `offsetY` measured from the baseline to the bitmap bottom (positive upward).
