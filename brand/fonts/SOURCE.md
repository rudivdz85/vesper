# Where the wordmark's letters come from

The wordmark is artwork drawn from a typeface, not a font: the letters are outlined to one SVG path (`brand/src/wordmark.ts`), and no font file ships.

- **Typeface:** Schibsted Grotesk, by the Schibsted-Grotesk Project Authors. Copyright 2023, under the SIL Open Font License 1.1 (`OFL.txt` here). No Reserved Font Name is declared.
- **Version:** 1.100, the variable font `SchibstedGrotesk[wght].ttf` from https://github.com/google/fonts/tree/main/ofl/schibstedgrotesk (SHA-256 begins `6ceeadf6be8e1fd7`).
- **Weight:** 600 (semibold), instanced from the `wght` axis with overlaps removed.
- **Spacing:** the font's own kerning (shaped with HarfBuzz), then −0.01 em of tracking between letters.
- **Picked by:** the owner, from three candidates beside the mark, on 2026-12-19.

## Changed by hand

- **The V leans at 25.3°, the lapels' angle.** The font's V leans at about 19.9°. Each arm is sheared sideways, away from the V's centre line, by its height times its own change in slope. That keeps every stroke's horizontal width and the flat cuts. The notch between the arms stays on the centre line and drops to where the two sheared inner edges meet. The letter's left side stays where it was.
- **The space after the V is refit.** The next letter keeps its old distance from the V's arm at 0.55 cap, where the e is widest.

## To redraw it

Use fontTools (with skia-pathops) and uharfbuzz in a scratch venv. Instance `wght` 600 with overlaps removed, then shape "Vesper" with kerning. Draw each glyph at its HarfBuzz position, add −0.01 em of tracking, apply the two changes above, and scale so the cap height is 100 units. Flip y so the cap line is y = 0, move the ink to start at x = 0, and write absolute M, L, Q and Z commands only.
