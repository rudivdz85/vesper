// Vesper's mark: two lapels meeting at one button, the left front over the right.
// Every brand SVG is built from these numbers. Shipped files are plain filled paths: no masks or strokes.

export type Pt = [number, number];
type Box = { x0: number; y0: number; x1: number; y1: number };

const EPS = 1e-9;
const TAU = 2 * Math.PI;

const num = (n: number) => { const v = Math.round(n * 1000) / 1000; return Object.is(v, -0) ? "0" : String(v); };
const pt = (p: Pt) => `${num(p[0])} ${num(p[1])}`;
const cross = (a: Pt, b: Pt, p: Pt) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const signedArea = (poly: Pt[]) =>
  poly.reduce((s, [x, y], k) => { const [x2, y2] = poly[(k + 1) % poly.length]; return s + x * y2 - x2 * y; }, 0) / 2;
/** Positive area in y-down coordinates: clockwise on screen. Every filled part winds this way, so overlaps stay filled. */
const orient = (poly: Pt[]): Pt[] => (signedArea(poly) < 0 ? [...poly].reverse() : poly);

/** Keeps the part of a convex polygon to the left of a→b, as drawn on screen (y down). Sutherland–Hodgman, one edge. */
export function clipHalfPlane(poly: Pt[], a: Pt, b: Pt): Pt[] {
  const out: Pt[] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    const cp = cross(a, b, p), cq = cross(a, b, q);
    if (cp <= EPS) out.push(p);
    if ((cp <= EPS) !== (cq <= EPS)) {
      const t = cp / (cp - cq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  });
  return out;
}

/** Keeps the side of the line through `at` along `dir` that holds `towards`. */
function keepSide(poly: Pt[], at: Pt, dir: Pt, towards: Pt): Pt[] {
  const a = at, b: Pt = [at[0] + dir[0], at[1] + dir[1]];
  return cross(a, b, towards) <= 0 ? clipHalfPlane(poly, a, b) : clipHalfPlane(poly, b, a);
}

function insideConvex(poly: Pt[], p: Pt): boolean {
  const s = poly.map((a, i) => cross(a, poly[(i + 1) % poly.length], p));
  return s.every((v) => v >= -EPS) || s.every((v) => v <= EPS);
}

/**
 * The path of a convex polygon with a disc taken out, where the polygon's boundary crosses the circle exactly twice
 * (or not at all, when the polygon is wholly outside). The run of boundary inside the disc becomes one arc.
 */
export function minusDisc(poly: Pt[], c: Pt, r: number): string {
  const inDisc = (p: Pt) => Math.hypot(p[0] - c[0], p[1] - c[1]) < r - EPS;
  const nodes: { p: Pt; kind?: "enter" | "exit" }[] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    if (!inDisc(p)) nodes.push({ p });
    const [dx, dy, fx, fy] = [q[0] - p[0], q[1] - p[1], p[0] - c[0], p[1] - c[1]];
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r * r;
    const disc = B * B - 4 * A * C;
    if (disc <= 0) return;
    const ts = [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)].filter((t) => t > EPS && t < 1 - EPS);
    for (const t of ts) {
      const at: Pt = [p[0] + t * dx, p[1] + t * dy];
      const after: Pt = [p[0] + (t + 1e-6) * dx, p[1] + (t + 1e-6) * dy];
      nodes.push({ p: at, kind: inDisc(after) ? "enter" : "exit" });
    }
  });
  const enters = nodes.filter((n) => n.kind === "enter").length;
  if (enters === 0) {
    if (poly.some(inDisc)) throw new Error("minusDisc: the disc swallows the polygon");
    return polygon(poly);
  }
  if (enters !== 1) throw new Error(`minusDisc: the boundary crosses the circle ${enters * 2} times, not twice`);
  const start = nodes.findIndex((n) => n.kind === "exit");
  const run = [...nodes.slice(start), ...nodes.slice(0, start)];
  const exit = run[0].p, enter = run.at(-1)!.p;
  const angle = (p: Pt) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const ae = angle(enter);
  const span = (((angle(exit) - ae) % TAU) + TAU) % TAU; // enter → exit, increasing angle
  const mid = ae + span / 2;
  // Of the two arcs between enter and exit, keep the one that runs through the polygon.
  const increasing = insideConvex(poly, [c[0] + r * Math.cos(mid), c[1] + r * Math.sin(mid)]);
  const arcSpan = increasing ? span : TAU - span;
  return `M${pt(exit)} ${run.slice(1).map((n) => `L${pt(n.p)}`).join(" ")} A${num(r)} ${num(r)} 0 ${arcSpan > Math.PI ? 1 : 0} ${increasing ? 1 : 0} ${pt(exit)} Z`;
}

const polygon = (poly: Pt[]) => `M${pt(poly[0])} ${poly.slice(1).map((p) => `L${pt(p)}`).join(" ")} Z`;

/** A circle as four arcs; `hole` winds it the other way, so under the nonzero rule it cuts what it sits in. */
function circle(c: Pt, r: number, hole = false): string {
  const quad = [[r, 0], [0, r], [-r, 0], [0, -r]].map(([x, y]) => [c[0] + x, c[1] + y] as Pt);
  const pts = hole ? [quad[0], ...quad.slice(1).reverse()] : quad;
  const sweep = hole ? 0 : 1;
  return `M${pt(pts[0])} ${[...pts.slice(1), pts[0]].map((p) => `A${num(r)} ${num(r)} 0 0 ${sweep} ${pt(p)}`).join(" ")} Z`;
}

/** The rectangle around the segment a→b, half-width w. */
function band(a: Pt, b: Pt, w: number): Pt[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [nx, ny] = [(-(b[1] - a[1]) / len) * w, ((b[0] - a[0]) / len) * w];
  return orient([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
}

type Spec = {
  from: Pt; to: Pt; // the left lapel's centre line; the right lapel is its mirror about x = 50
  halfWidth: number;
  top: number; // the lapels' flat top cut
  gap: number | null; // the right lapel stops this far short of the left, where it passes behind; null draws no crossing
  button: Pt; buttonR: number; ringR: number;
};

/** The approved mockup's geometry, in a 100-unit box. */
const LARGE: Spec = { from: [13, 0], to: [47, 72], halfWidth: 7.5, top: 12, gap: 3, button: [50, 74], buttonR: 8, ringR: 12.5 };
/** Heavier, with no crossing: below 24 px the crossing cannot be seen. Narrower than the large mark, to fit beside the dot. */
const SMALL: Spec = { from: [17, 0], to: [48.5, 76], halfWidth: 10.5, top: 6, gap: null, button: [50, 76], buttonR: 10, ringR: 16 };

const mirror = (p: Pt): Pt => [100 - p[0], p[1]];

/**
 * The two lapels, uncut by the ring, clipped flat at the top. The right one is cut where it passes behind the left, `gap`
 * short of it. With no crossing (gap null) they overlap at the V's point, unless `abut` cuts the right one exactly at the
 * left one's edge, so no two filled parts of a drawn file overlap (a tool that fills even-odd would show a hole there).
 */
function lapels(s: Spec, abut = false): [Pt[], Pt[]] {
  const flat = (poly: Pt[]) => keepSide(poly, [0, s.top], [1, 0], [50, 100]);
  const left = flat(band(s.from, s.to, s.halfWidth));
  let right = flat(band(mirror(s.from), mirror(s.to), s.halfWidth));
  const gap = s.gap ?? (abut ? 0 : null);
  if (gap !== null) {
    const [dx, dy] = [s.to[0] - s.from[0], s.to[1] - s.from[1]];
    const len = Math.hypot(dx, dy);
    const off = s.halfWidth + gap;
    const at: Pt = [s.from[0] + (dy / len) * off, s.from[1] - (dx / len) * off]; // left centre line, moved right
    right = keepSide(right, at, [dx, dy], mirror(s.from));
  }
  return [orient(left), orient(right)];
}

type Placement = { scale: number; dx: number; dy: number };
const place = (p: Pt, m: Placement): Pt => [p[0] * m.scale + m.dx, p[1] * m.scale + m.dy];

function markPath(s: Spec, m: Placement): string {
  const button = place(s.button, m);
  return [
    ...lapels(s, true).map((l) => minusDisc(l.map((p) => place(p, m)), button, s.ringR * m.scale)),
    circle(button, s.buttonR * m.scale),
  ].join(" ");
}

function bounds(s: Spec): Box {
  const pts = lapels(s).flat();
  const xs = pts.map((p) => p[0]), ys = [...pts.map((p) => p[1]), s.button[1] + s.buttonR];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Fits a spec's mark into a box, as large as it goes, aligned to the box's left and bottom. */
function fit(s: Spec, box: Box): Placement {
  const b = bounds(s);
  const scale = Math.min((box.x1 - box.x0) / (b.x1 - b.x0), (box.y1 - box.y0) / (b.y1 - b.y0));
  return { scale, dx: box.x0 - b.x0 * scale, dy: box.y1 - b.y1 * scale };
}

/** Where the small mark sits in the 18-pt menu-bar box: low and left, leaving the top right for the "needs you" dot. */
const MENUBAR_BOX: Box = { x0: 0.75, y0: 3.25, x1: 13, y1: 17.25 };
/** Moves a placement so the flat top lands on a half point, a whole pixel on Retina, where the cut then stays sharp. */
function snapTop(s: Spec, m: Placement): Placement {
  const top = s.top * m.scale + m.dy;
  return { ...m, dy: m.dy + Math.round(top * 2) / 2 - top };
}
const MENUBAR_FIT = snapTop(SMALL, fit(SMALL, MENUBAR_BOX));

/** The 18-unit numbers (y down) that the Swift drawing copies. */
export const MENUBAR = {
  lapels: lapels(SMALL).map((l) => l.map((p) => place(p, MENUBAR_FIT))) as [Pt[], Pt[]],
  buttonCentre: place(SMALL.button, MENUBAR_FIT),
  buttonR: SMALL.buttonR * MENUBAR_FIT.scale,
  ringR: SMALL.ringR * MENUBAR_FIT.scale,
  buttonHoleR: SMALL.buttonR * MENUBAR_FIT.scale - 0.9,
  dotCentre: [16, 2] as Pt,
  dotR: 1.9,
  dotGap: 1.1,
  gap: 1.25, // the break across each lapel when a source is failing
  gapAt: 0.42, // how far down each lapel's centre line the break sits, 0 at the top
};

/** The large mark: the path in a 100-unit box, or scaled to `width` with its bounds centred on `centre`. */
export function largeMark(width?: number, centre?: Pt): string {
  if (width === undefined || centre === undefined) return markPath(LARGE, { scale: 1, dx: 0, dy: 0 });
  const b = bounds(LARGE);
  const scale = width / (b.x1 - b.x0);
  return markPath(LARGE, { scale, dx: centre[0] - ((b.x0 + b.x1) / 2) * scale, dy: centre[1] - ((b.y0 + b.y1) / 2) * scale });
}

/** The small mark in an 18-unit box: placed for the menu bar, or centred for any other small use. */
export function smallMark(placement: "menubar" | "centred" = "menubar"): string {
  if (placement === "menubar") return markPath(SMALL, MENUBAR_FIT);
  const b = bounds(SMALL);
  const scale = 16 / Math.max(b.x1 - b.x0, b.y1 - b.y0);
  return markPath(SMALL, { scale, dx: 9 - ((b.x0 + b.x1) / 2) * scale, dy: 9 - ((b.y0 + b.y1) / 2) * scale });
}

/** The two bands cut across the lapels when a source is failing: 4-point polygons in the 18-unit box, wider than a lapel. */
export function gapBands(): [Pt[], Pt[]] {
  const ends: [Pt, Pt][] = [[SMALL.from, SMALL.to], [mirror(SMALL.from), mirror(SMALL.to)]].map(
    ([a, b]) => [place(a as Pt, MENUBAR_FIT), place(b as Pt, MENUBAR_FIT)] as [Pt, Pt],
  );
  return ends.map(([a, b]) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const top = place([0, SMALL.top], MENUBAR_FIT)[1]; // measure down from the flat top, not the unclipped end
    const along = (top - a[1]) / u[1] + MENUBAR.gapAt * (len - (top - a[1]) / u[1]);
    const m: Pt = [a[0] + u[0] * along, a[1] + u[1] * along];
    const n: Pt = [-u[1], u[0]], w = SMALL.halfWidth * MENUBAR_FIT.scale + 1, g = MENUBAR.gap / 2;
    return orient([
      [m[0] - u[0] * g + n[0] * w, m[1] - u[1] * g + n[1] * w], [m[0] + u[0] * g + n[0] * w, m[1] + u[1] * g + n[1] * w],
      [m[0] + u[0] * g - n[0] * w, m[1] + u[1] * g - n[1] * w], [m[0] - u[0] * g - n[0] * w, m[1] - u[1] * g - n[1] * w],
    ]);
  }) as [Pt[], Pt[]];
}

/** One lapel broken by its band: the piece above and the piece below, each still convex. */
function broken(lapel: Pt[], bandPoly: Pt[]): Pt[][] {
  const [p0, p1, p2, p3] = bandPoly; // p0→p1 and p3→p2 run along the lapel; p0 and p3 are the top side
  const up = keepSide(lapel, p0, [p3[0] - p0[0], p3[1] - p0[1]], [p0[0] - (p1[0] - p0[0]), p0[1] - (p1[1] - p0[1])]);
  const down = keepSide(lapel, p1, [p2[0] - p1[0], p2[1] - p1[1]], [p1[0] + (p1[0] - p0[0]), p1[1] + (p1[1] - p0[1])]);
  return [up, down].map(orient);
}

export function menubar(state: "resting" | "needs-you" | "failing"): string {
  const { buttonCentre: c, ringR, buttonR, buttonHoleR, dotCentre, dotR } = MENUBAR;
  let d: string;
  if (state === "failing") {
    const bands = gapBands();
    const abutting = lapels(SMALL, true).map((l) => l.map((p) => place(p, MENUBAR_FIT)));
    const pieces = abutting.flatMap((l, i) => broken(l, bands[i]));
    d = [...pieces.map((p) => minusDisc(p, c, ringR)), circle(c, buttonR), circle(c, buttonHoleR, true)].join(" ");
  } else {
    d = smallMark("menubar");
    if (state === "needs-you") d += ` ${circle(dotCentre, dotR)}`;
  }
  return svgFile(d, "0 0 18 18", "#000");
}

const PAIR = /(-?\d*\.?\d+(?:e-?\d+)?) (-?\d*\.?\d+(?:e-?\d+)?)/g;
/** The x y pairs of an absolute M/L/Q/Z path; anything else (arcs, relative or H/V commands) is refused. */
function pairsOf(d: string): Pt[] {
  if (/[^MLQZ\d\s.e-]/.test(d)) throw new Error("expected an absolute M, L, Q and Z path");
  return [...d.matchAll(PAIR)].map((m) => [+m[1], +m[2]] as Pt);
}
function shift(d: string, dx: number, dy: number): string {
  pairsOf(d); // refuses a path with anything but absolute M, L, Q and Z commands
  return d.replace(PAIR, (_, x, y) => `${num(+x + dx)} ${num(+y + dy)}`);
}

/** Clear space, in wordmark units: one button diameter of the mark as the lockup sizes it. */
const clearSpace = (cap: number) => 2 * LARGE.buttonR * ((1.3 * cap) / (bounds(LARGE).y1 - bounds(LARGE).y0));

/**
 * The horizontal lockup, in the wordmark's units (cap line y = 0, baseline y = cap): the large mark 1.3 caps tall with its top
 * on the cap line, 0.4 cap of space, then the name; one button diameter of clear space all round.
 */
export function lockup(wordmarkD: string, wordmarkBox: [number, number]): { mark: string; word: string; viewBox: string } {
  const [width, cap] = wordmarkBox;
  const b = bounds(LARGE);
  const scale = (1.3 * cap) / (b.y1 - b.y0);
  const unit = clearSpace(cap);
  const wordX = unit + (b.x1 - b.x0) * scale + 0.4 * cap;
  const bottom = Math.max(1.3 * cap, ...pairsOf(wordmarkD).map((p) => p[1])); // the p's tail may hang below the button
  return {
    mark: markPath(LARGE, { scale, dx: unit - b.x0 * scale, dy: unit - b.y0 * scale }),
    word: shift(wordmarkD, wordX, unit),
    viewBox: `0 0 ${num(wordX + width + unit)} ${num(bottom + 2 * unit)}`,
  };
}

/** The name alone, with the lockup's clear space round it. */
export function wordmark(wordmarkD: string, wordmarkBox: [number, number]): { d: string; viewBox: string } {
  const [width, cap] = wordmarkBox;
  const unit = clearSpace(cap);
  const bottom = Math.max(cap, ...pairsOf(wordmarkD).map((p) => p[1]));
  return { d: shift(wordmarkD, unit, unit), viewBox: `0 0 ${num(width + 2 * unit)} ${num(bottom + 2 * unit)}` };
}

export function svgFile(d: string, viewBox: string, fill: string, bg?: string): string {
  const [, , w, h] = viewBox.split(" ");
  const ground = bg ? `<rect width="${w}" height="${h}" fill="${bg}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${w}" height="${h}">${ground}<path d="${d}" fill="${fill}"/></svg>\n`;
}
