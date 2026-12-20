import { animate } from "animejs";

// DESIGN.md, Motion.
const DURATION_MS = { exit: 140, enter: 200, settle: 240 } as const;
const DISTANCE_PX = 4;
const EASE = { exit: "outCubic", enter: "outQuart", settle: "outQuart" } as const;

export const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Under Reduce Motion nothing runs and every change is immediate.
export function enter(targets: Element | Element[]): void {
  if (reducedMotion()) return;
  animate(targets, { opacity: [0, 1], translateY: [DISTANCE_PX, 0], duration: DURATION_MS.enter, ease: EASE.enter });
}

// An acted-on item fades out; resolves when it has gone.
export async function exit(target: Element): Promise<void> {
  if (reducedMotion()) return;
  await animate(target, { opacity: 0, duration: DURATION_MS.exit, ease: EASE.exit }).then(() => undefined);
}

// A row that moved up by `fromPx` slides from its old place into its new one.
export function settle(target: Element, fromPx: number): void {
  if (reducedMotion()) return;
  animate(target, { translateY: [fromPx, 0], duration: DURATION_MS.settle, ease: EASE.settle });
}
