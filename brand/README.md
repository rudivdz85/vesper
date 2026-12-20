# Vesper brand

## The mark

A V made of two lapels that meet at one button, the left front crossing over the right. Everything narrows to one point, the way Vesper narrows a day to the one thing that matters. The agent lives in the tailoring: the cut, the crossing and the button. There are no props.

## Files

| File | What it is |
|---|---|
| `mark.svg` | The large mark, with the crossing. Black, 100-unit box. |
| `mark-small.svg` | The small mark: heavier, no crossing. Black, 18-unit box. |
| `menubar-resting.svg`, `menubar-needs-you.svg`, `menubar-failing.svg` | The three menu-bar states, for reference. The app draws them in code (`mac/Sources/VesperKit/MenuBarIcon.swift`). |
| `wordmark-{dark,light,black,white}.svg` | The name alone. |
| `lockup-horizontal-{dark,light,black,white}.svg` | The mark, then the name. |
| `app-icon/Vesper.icon` | The macOS app icon (an Icon Composer file). |
| `app-icon/png/vesper-{16…1024}.png` | The app icon as macOS draws it (its glass lighting included), for use outside macOS. |
| `fonts/OFL.txt`, `fonts/SOURCE.md` | The licence of the typeface the name is drawn from, and how it was drawn. |
| `src/` | The geometry everything above is built from, and its tests. |

Every SVG is one plain filled path, on a plain rectangle in the dark and light colourways. There are no masks, strokes or live text, so another program needs no fonts or effects to open one. Only browsers have been tried so far.

## Large mark or small mark

- **Large mark** at 24 px and up. Its crossing is the detail people remember.
- **Small mark** below 24 px, and in the menu bar. Below 24 px the crossing can't be seen, so the small mark leaves it out and draws heavier strokes.
- **Mark only** for the app icon, profile pictures and browser tabs. **The lockup** wherever the name has to be read.

## Clear space

Keep one button's width clear on every side of the mark and of the lockup. The lockup and wordmark files already include it. `mark.svg` doesn't, so add room when you place it: the button is 16 of the box's 100 units.

## Minimum sizes

- Large mark: 24 px.
- Small mark: 16 px. The menu bar draws it at 18 pt.
- Lockup: 120 px wide. At that width the mark is 24 px, the large mark's own minimum. Smaller than that, use the mark alone.

## Colourways

The mark is always one colour.

| Name | Ink | Ground |
|---|---|---|
| dark | Silver Ink `#E9EAEC` | Anthracite `#15171A` |
| light | Dial Ink `#1A1C20` | Silvered Dial `#EDEEF0` |
| black | `#000` | none |
| white | `#FFF` | none |

Blued steel stays in the panel, for its three uses there. It never colours the mark.

## The menu bar

The mark sits low and to the left of its 18-point box, which leaves the top right for the dot.

- **Resting:** the mark. Its label is "Vesper".
- **Something needs you:** the mark and a dot, top right, cut free of the mark. Its label is "Vesper, something needs you".
- **A source is failing:** each lapel breaks across its middle and the button goes hollow. Its label is "Vesper, a source is failing".

Failing changes the drawing, never the colour.

## The app icon

`app-icon/Vesper.icon` puts the large mark in Silver Ink on a dark ground graded from `#2A2E34` to `#121417`. `mac/scripts/bundle.sh` compiles it with `actool` (from Xcode 26) into the app, so macOS 26 shows it in its own shape, not inside a grey square, and gives it the dark, tinted and clear looks.

## Regenerating

- `bun brand/src/build.ts` rewrites every file here from `src/marks.ts` and `src/wordmark.ts`. The PNGs need Xcode 26: they are rendered by Icon Composer's `ictool`, without opening a window.
- `bun test brand/src` checks the geometry.
- The Swift menu-bar drawing copies its numbers from `MENUBAR` in `src/marks.ts`. If those numbers change, change `MenuBarIcon.swift` to match.

## Don'ts

- **No spy props.** No gun or gun barrel, hat, trench coat, tuxedo, bow tie, martini glass, keyhole, fingerprint, magnifying glass, "classified" stamp or human silhouette. With the name Vesper, a Bond prop turns the mark into a joke.
- **No AI clichés.** No sparkle, star, orb, glow, gradient halo or network of dots.
- **No misreadings.** At 16 to 18 px the mark must not read as "V!", a medal on a ribbon, a person cheering, a check mark or a download arrow. Drafts were dropped for each of these.
- **No colour as meaning.** No red, amber or green. A failing source changes the shape, never the colour.
- **No SF Pro in the name.** Apple's licence for SF Pro covers interface mockups for Apple platforms, not logos.
- Don't redraw, stretch, outline, add shadows to, or recolour the mark beyond the four colourways.
