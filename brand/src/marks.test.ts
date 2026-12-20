import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MENUBAR, clipHalfPlane, gapBands, largeMark, lockup, menubar, minusDisc, smallMark, wordmark, type Pt } from "./marks";
import { WORDMARK } from "./wordmark";

const BRAND = join(import.meta.dir, "..");

/**
 * The points of each subpath: M and L points, the end point of each A, and both points of each Q (its control point too,
 * so a box drawn from them can only be larger than the ink). Marks emit M, L, A and Z; the wordmark M, L, Q and Z.
 */
function subpaths(d: string): Pt[][] {
  const tokens = d.match(/[MLAQZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: Pt[][] = [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M") out.push([[+tokens[i++], +tokens[i++]]]);
    else if (cmd === "L") out.at(-1)!.push([+tokens[i++], +tokens[i++]]);
    else if (cmd === "A") { i += 5; out.at(-1)!.push([+tokens[i++], +tokens[i++]]); }
    else if (cmd === "Q") out.at(-1)!.push([+tokens[i++], +tokens[i++]], [+tokens[i++], +tokens[i++]]);
  }
  return out;
}

function boxOf(points: Pt[]) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const signedArea = (poly: Pt[]) =>
  poly.reduce((s, [x, y], k) => { const [x2, y2] = poly[(k + 1) % poly.length]; return s + x * y2 - x2 * y; }, 0) / 2;

function distanceToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const pathD = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]).join(" ");

function svgFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "src" || name === "node_modules" ? [] : svgFilesUnder(p);
    return name.endsWith(".svg") ? [p] : [];
  });
}

test("clipHalfPlane keeps the left side", () => {
  const out = clipHalfPlane([[0, 0], [1, 0], [1, 1], [0, 1]], [0.5, 1], [0.5, 0]);
  expect(out.every(([x]) => x <= 0.5 + 1e-9)).toBe(true);
  expect(Math.abs(signedArea(out))).toBeCloseTo(0.5);
});

test("minusDisc replaces the inside run with an arc", () => {
  const d = minusDisc([[0, 0], [10, 0], [10, 4], [0, 4]], [10, 2], 3);
  expect(d.startsWith("M")).toBe(true);
  expect(d.trim().endsWith("Z")).toBe(true);
  expect(d.match(/A3 3/g)?.length).toBe(1);
  for (const [x, y] of subpaths(d)[0]) {
    const onCircle = Math.abs(Math.hypot(x - 10, y - 2) - 3) < 1e-3;
    expect(x <= 7.7641 || onCircle).toBe(true);
  }
});

test("resting mark leaves the dot's corner clear", () => {
  const clear = MENUBAR.dotR + MENUBAR.dotGap;
  for (const sub of subpaths(smallMark())) {
    sub.forEach((p, k) => {
      expect(distanceToSegment(MENUBAR.dotCentre, p, sub[(k + 1) % sub.length])).toBeGreaterThanOrEqual(clear);
    });
  }
});

test("mark stays inside its box", () => {
  for (const [x, y] of subpaths(largeMark()).flat()) {
    expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(100);
    expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(100);
  }
  for (const [x, y] of subpaths(smallMark()).flat()) {
    expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(18);
    expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(18);
  }
});

// Mirrored lapels wind the other way unless the generator turns them; under the nonzero rule their overlap would then be a hole.
test("every filled part winds the same way, and only the failing button's hole winds back", () => {
  for (const d of [largeMark(), smallMark(), pathD(menubar("needs-you"))]) {
    expect(subpaths(d).every((s) => signedArea(s) > 0)).toBe(true);
  }
  const failing = subpaths(pathD(menubar("failing")));
  expect(failing.filter((s) => signedArea(s) < 0).length).toBe(1);
});

test("the Swift menu-bar drawing uses the generator's numbers", () => {
  const swift = readFileSync(join(BRAND, "../mac/Sources/VesperKit/MenuBarIcon.swift"), "utf8");
  const geometry = swift.slice(swift.indexOf("enum Geometry {"), swift.indexOf("\n    }", swift.indexOf("enum Geometry {")));
  const theirs = (geometry.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const ours = [
    ...MENUBAR.lapels.flat(2), ...gapBands().flat(2), ...MENUBAR.buttonCentre, MENUBAR.buttonR, MENUBAR.ringR,
    MENUBAR.buttonHoleR, ...MENUBAR.dotCentre, MENUBAR.dotR, MENUBAR.dotGap,
  ];
  expect(theirs.length).toBe(ours.length);
  ours.forEach((n, k) => expect(Math.abs(theirs[k] - n)).toBeLessThanOrEqual(0.0006)); // Swift keeps three decimals
});

test("the menu-bar lapels' flat top lands on a whole Retina pixel", () => {
  for (const lapel of MENUBAR.lapels) {
    const top = Math.min(...lapel.map((p) => p[1]));
    expect(Math.abs(top * 2 - Math.round(top * 2))).toBeLessThan(1e-9);
  }
});

/** The area two convex polygons share, both wound as the marks wind them (positive area). */
function overlap(a: Pt[], b: Pt[]): number {
  let shared = a;
  b.forEach((p, k) => { if (shared.length) shared = clipHalfPlane(shared, b[(k + 1) % b.length], p); });
  return shared.length < 3 ? 0 : Math.abs(signedArea(shared));
}

test("no two filled parts of a mark overlap, so an even-odd fill draws it the same", () => {
  const square: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  expect(overlap(square, square)).toBeCloseTo(1); // the helper measures what it should
  for (const d of [largeMark(), smallMark("centred"), smallMark(), pathD(menubar("needs-you")), pathD(menubar("failing"))]) {
    const parts = subpaths(d).filter((s) => signedArea(s) > 0); // the failing button's hole winds back, on purpose
    for (let i = 0; i < parts.length; i++) {
      // Coordinates keep three decimals, so abutting edges may share a sliver far below a pixel; a real overlap was 1.24.
      for (let j = i + 1; j < parts.length; j++) expect(overlap(parts[i], parts[j])).toBeLessThan(1e-3);
    }
  }
});

test("the needs-you dot stays inside the menu-bar box", () => {
  const [x, y] = MENUBAR.dotCentre;
  expect(x + MENUBAR.dotR).toBeLessThanOrEqual(18);
  expect(y - MENUBAR.dotR).toBeGreaterThanOrEqual(0);
});

test("failing breaks each lapel near its middle", () => {
  const [up0, down0, up1, down1] = subpaths(pathD(menubar("failing"))).map((s) => Math.abs(signedArea(s)));
  for (const ratio of [up0 / down0, up1 / down1]) {
    expect(ratio).toBeGreaterThan(0.33);
    expect(ratio).toBeLessThan(3);
  }
});

test("the app icon's mark is Silver Ink, centred across its 1024 canvas", () => {
  const svg = readFileSync(join(BRAND, "app-icon/Vesper.icon/Assets/mark.svg"), "utf8");
  expect(svg).toContain('viewBox="0 0 1024 1024"');
  expect(svg).toContain('fill="#E9EAEC"');
  const xs = subpaths(pathD(svg)).flat().map(([x]) => x);
  expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(512, 0);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(450); // the mark carries the icon, not a stamp in its middle
});

test("lockup keeps clear space", () => {
  const { mark, word, viewBox } = lockup(WORDMARK.d, [WORDMARK.width, WORDMARK.cap]);
  const [vx, vy, vw, vh] = viewBox.split(" ").map(Number);
  const m = boxOf(subpaths(mark).flat()), w = boxOf(subpaths(word).flat());
  const button = boxOf(subpaths(mark).at(-1)!); // the mark's last subpath is its button
  const unit = button.x1 - button.x0; // one button diameter
  const cap = boxOf(subpaths(word)[0]); // the wordmark's first subpath is its V: cap line to baseline
  expect(w.x0 - m.x1).toBeGreaterThanOrEqual(unit);
  expect(Math.min(m.x0, w.x0) - vx).toBeGreaterThanOrEqual(unit - 1e-3);
  expect(Math.min(m.y0, w.y0) - vy).toBeGreaterThanOrEqual(unit - 1e-3);
  expect(vx + vw - Math.max(m.x1, w.x1)).toBeGreaterThanOrEqual(unit - 1e-3);
  expect(vy + vh - Math.max(m.y1, w.y1)).toBeGreaterThanOrEqual(unit - 1e-3);
  expect(Math.abs((m.y1 - m.y0) / (cap.y1 - cap.y0) - 1.3)).toBeLessThanOrEqual(0.05);
});

test("the wordmark's V is symmetric and leans at the lapels' angle", () => {
  const [bl, tlo, tli, notch, tri, tro, br] = subpaths(WORDMARK.d)[0]; // bottom left, top left outer/inner, notch, …
  const deg = (dx: number, dy: number) => (Math.atan(Math.abs(dx / dy)) * 180) / Math.PI;
  expect(Math.abs(notch[0] - (bl[0] + br[0]) / 2)).toBeLessThan(0.1);
  expect(Math.abs(deg(notch[0] - tli[0], notch[1] - tli[1]) - deg(tri[0] - notch[0], notch[1] - tri[1]))).toBeLessThan(0.2);
  for (const [top, bottom] of [[tlo, bl], [tro, br]]) expect(deg(bottom[0] - top[0], bottom[1] - top[1])).toBeCloseTo(25.3, 1);
});

test("the wordmark alone keeps the lockup's clear space", () => {
  const unit = (() => {
    const { mark } = lockup(WORDMARK.d, [WORDMARK.width, WORDMARK.cap]);
    const b = boxOf(subpaths(mark).at(-1)!);
    return b.x1 - b.x0;
  })();
  const { d, viewBox } = wordmark(WORDMARK.d, [WORDMARK.width, WORDMARK.cap]);
  const [vx, vy, vw, vh] = viewBox.split(" ").map(Number);
  const w = boxOf(subpaths(d).flat());
  for (const margin of [w.x0 - vx, w.y0 - vy, vx + vw - w.x1, vy + vh - w.y1]) expect(margin).toBeGreaterThanOrEqual(unit - 1e-3);
});

test("shipped SVGs are plain fills", () => {
  const files = svgFilesUnder(BRAND);
  expect(files.map((f) => f.slice(BRAND.length + 1))).toContain("mark.svg");
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    expect(text).toContain("viewBox");
    expect(text).not.toMatch(/<mask|clip-path|stroke|<text/);
  }
});
