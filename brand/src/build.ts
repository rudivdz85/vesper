// Writes every brand file from the geometry in marks.ts. Run from anywhere: `bun brand/src/build.ts`.
// The app icon's PNGs need Xcode 26 (Icon Composer's ictool renders them, with no window).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { largeMark, lockup, menubar, smallMark, svgFile, wordmark } from "./marks";
import { WORDMARK } from "./wordmark";

const BRAND = join(import.meta.dir, "..");
const write = (name: string, text: string) => { writeFileSync(join(BRAND, name), text); console.log(`wrote brand/${name}`); };

write("mark.svg", svgFile(largeMark(), "0 0 100 100", "#000"));
write("mark-small.svg", svgFile(smallMark("centred"), "0 0 18 18", "#000"));
for (const state of ["resting", "needs-you", "failing"] as const) write(`menubar-${state}.svg`, menubar(state));

// The name and the horizontal lockup, in the four colourways: [ink, ground].
const COLOURWAYS = { dark: ["#E9EAEC", "#15171A"], light: ["#1A1C20", "#EDEEF0"], black: ["#000"], white: ["#FFF"] } as const;
const name = wordmark(WORDMARK.d, [WORDMARK.width, WORDMARK.cap]);
const both = lockup(WORDMARK.d, [WORDMARK.width, WORDMARK.cap]);
for (const [way, [ink, ground]] of Object.entries(COLOURWAYS) as [string, readonly [string, string?]][]) {
  write(`wordmark-${way}.svg`, svgFile(name.d, name.viewBox, ink, ground));
  write(`lockup-horizontal-${way}.svg`, svgFile(`${both.mark} ${both.word}`, both.viewBox, ink, ground));
}

// The app icon: Silver Ink on the ground icon.json sets. Its centre sits a little above the canvas's, where the eye puts it.
write("app-icon/Vesper.icon/Assets/mark.svg", svgFile(largeMark(540, [512, 500]), "0 0 1024 1024", "#E9EAEC"));

// Found through the selected Xcode, so a renamed or moved Xcode still works.
const developer = Bun.spawnSync(["xcode-select", "-p"]).stdout.toString().trim(); // …/Xcode.app/Contents/Developer
const ICTOOL = join(developer, "../Applications/Icon Composer.app/Contents/Executables/ictool");
if (!existsSync(ICTOOL)) throw new Error(`build.ts: no ictool under ${developer}; the PNGs need Xcode 26 selected (xcode-select -s)`);
mkdirSync(join(BRAND, "app-icon/png"), { recursive: true });
for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
  const out = `app-icon/png/vesper-${size}.png`;
  const run = Bun.spawnSync([ICTOOL, join(BRAND, "app-icon/Vesper.icon"), "--export-image", "--output-file", join(BRAND, out),
    "--platform", "macOS", "--rendition", "Default", "--width", String(size), "--height", String(size), "--scale", "1"]);
  if (run.exitCode !== 0) throw new Error(`ictool failed for ${out}: ${run.stderr.toString()}`);
  console.log(`wrote brand/${out}`);
}
