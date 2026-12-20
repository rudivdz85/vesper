import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("animejs", () => ({ animate: vi.fn() }));
import { animate } from "animejs";
import { enter, exit, reducedMotion, settle } from "./motion";

function mockMatchMedia(query: string, matches: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === query ? matches : false }));
}

beforeEach(() => vi.mocked(animate).mockClear());
afterEach(() => vi.unstubAllGlobals());

test("no animation under Reduce Motion", () => {
  mockMatchMedia("(prefers-reduced-motion: reduce)", true);
  expect(reducedMotion()).toBe(true);
  enter(document.body);
  expect(animate).not.toHaveBeenCalled();
});

test("enter animates once when Reduce Motion is off, with opacity and translateY and no overshoot", () => {
  mockMatchMedia("(prefers-reduced-motion: reduce)", false);
  const el = document.createElement("div");
  enter(el);
  expect(animate).toHaveBeenCalledTimes(1);
  const [targets, params] = vi.mocked(animate).mock.calls[0] as [unknown, Record<string, unknown>];
  expect(targets).toBe(el);
  expect(params.opacity).toEqual([0, 1]);
  expect((params.translateY as unknown[])[1]).toBe(0);
  expect(params.ease).toMatch(/^out/);
  expect(String(params.ease)).not.toMatch(/elastic|back|bounce|spring/i);
});

test("enter, exit and settle use DESIGN.md's tokens", async () => {
  mockMatchMedia("(prefers-reduced-motion: reduce)", false);
  vi.mocked(animate).mockReturnValue({ then: (f: () => void) => Promise.resolve(f()) } as never);
  const el = document.createElement("div");
  enter(el);
  await exit(el);
  settle(el, 27);
  const params = vi.mocked(animate).mock.calls.map((c) => c[1]);
  expect(params[0]).toEqual({ opacity: [0, 1], translateY: [4, 0], duration: 200, ease: "outQuart" });
  expect(params[1]).toEqual({ opacity: 0, duration: 140, ease: "outCubic" });
  expect(params[2]).toEqual({ translateY: [27, 0], duration: 240, ease: "outQuart" });
});

test("under Reduce Motion exit resolves at once and settle does nothing", async () => {
  mockMatchMedia("(prefers-reduced-motion: reduce)", true);
  await exit(document.body);
  settle(document.body, 27);
  expect(animate).not.toHaveBeenCalled();
});
