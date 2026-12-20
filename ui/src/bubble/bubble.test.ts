import { beforeEach, expect, test, vi } from "vitest";

vi.mock("animejs", () => ({
  animate: vi.fn(() => ({ cancel: vi.fn() })),
  createAnimatable: vi.fn(() => ({ scaleY: vi.fn() })),
  utils: { set: vi.fn() },
}));
vi.mock("../motion", () => ({ enter: vi.fn(), exit: vi.fn(() => Promise.resolve()), reducedMotion: vi.fn(() => false) }));
import { animate, createAnimatable, utils } from "animejs";
import { enter, exit, reducedMotion } from "../motion";
import { createBubble } from "./bubble";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(reducedMotion).mockReturnValue(false);
});

function setup() {
  document.body.innerHTML = '<button></button><p role="status"></p>';
  const root = document.querySelector("button")!;
  const status = document.querySelector("p")!;
  const post = vi.fn();
  const bubble = createBubble(root, post);
  // createBubble makes one animatable per extension: the 60 inner ones first, then the 60 outer.
  const setters = vi.mocked(createAnimatable).mock.results.map((r) => (r.value as { scaleY: ReturnType<typeof vi.fn> }).scaleY);
  return { root, status, post, bubble, inner: setters.slice(0, 60), outer: setters.slice(60) };
}
const state = (b: { receive(e: unknown): void }, s: string) => b.receive({ type: "state", state: s });
const called = (fns: ReturnType<typeof vi.fn>[]) => fns.flatMap((f) => f.mock.calls.map((c) => c[0] as number));
const spinCalls = () => vi.mocked(animate).mock.calls.filter((c) => (c[1] as Record<string, unknown>).rotate === 360);

test("builds 60 ticks with inner and outer extensions and a hidden hand", () => {
  const { root } = setup();
  expect(root.querySelectorAll(".tick")).toHaveLength(60);
  expect(root.querySelectorAll(".inner")).toHaveLength(60);
  expect(root.querySelectorAll(".outer")).toHaveLength(60);
  expect(root.querySelectorAll(".tick.hour")).toHaveLength(12);
  expect(root.querySelector(".hand")).not.toBeNull();
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(expect.anything(), { scaleY: 0 });
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(root.querySelector(".hand"), { opacity: 0 });
  expect(vi.mocked(createAnimatable)).toHaveBeenCalledTimes(120);
  expect(vi.mocked(createAnimatable).mock.calls[0][1]).toEqual({ scaleY: { duration: 90, ease: "outQuad" } });
});

test('listening from hidden enters once and announces "Listening."', () => {
  const { root, status, bubble } = setup();
  state(bubble, "listening");
  expect(enter).toHaveBeenCalledTimes(1);
  expect(enter).toHaveBeenCalledWith(root);
  expect(status.textContent).toBe("Listening.");
  expect(bubble.state).toBe("listening");
  state(bubble, "listening");
  expect(enter).toHaveBeenCalledTimes(1);
});

test("levels move only inner extensions while listening", () => {
  const { bubble, inner, outer } = setup();
  state(bubble, "listening");
  bubble.receive({ type: "level", value: 0.6 });
  expect(called(inner)).toHaveLength(60);
  expect(called(outer)).toHaveLength(0);
  expect(called(inner).every((v) => v >= 0.6 * 0.35 - 1e-9 && v <= 0.6 + 1e-9)).toBe(true);
});

test("levels move only outer extensions while speaking", () => {
  const { bubble, inner, outer } = setup();
  state(bubble, "speaking");
  bubble.receive({ type: "level", value: 0.6 });
  expect(called(outer)).toHaveLength(60);
  expect(called(inner)).toHaveLength(0);
  expect(called(outer).every((v) => v <= 0.6 + 1e-9)).toBe(true);
});

test("levels are clamped and ignored in thinking, done and hidden", () => {
  const { bubble, inner, outer } = setup();
  for (const s of ["hidden", "thinking", "done"]) {
    state(bubble, s);
    bubble.receive({ type: "level", value: 0.5 });
  }
  expect(called([...inner, ...outer])).toHaveLength(0);
  state(bubble, "listening");
  bubble.receive({ type: "level", value: 2 });
  bubble.receive({ type: "level", value: -1 });
  expect(called(inner)).toHaveLength(120);
  expect(called(inner).every((v) => v <= 1 && v >= 0)).toBe(true);
  expect(inner.every((f) => f.mock.calls[1][0] === 0)).toBe(true); // the -1 became 0
});

test("thinking starts the hand turning once a 2.4 s linear loop", () => {
  const { bubble, status } = setup();
  state(bubble, "listening");
  state(bubble, "thinking");
  state(bubble, "thinking");
  expect(spinCalls()).toHaveLength(1);
  expect(spinCalls()[0][1]).toMatchObject({ rotate: 360, duration: 2400, ease: "linear", loop: true });
  expect(status.textContent).toBe("Thinking.");
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(expect.anything(), { rotate: 0 });
});

test("speaking and done stop the hand and say what is left", () => {
  const { bubble, status } = setup();
  state(bubble, "thinking");
  const spin = vi.mocked(animate).mock.results.find((_, i) => (vi.mocked(animate).mock.calls[i][1] as Record<string, unknown>).rotate === 360)!.value as { cancel: ReturnType<typeof vi.fn> };
  state(bubble, "speaking");
  expect(spin.cancel).toHaveBeenCalledTimes(1);
  expect(status.textContent).toBe("Speaking.");
  state(bubble, "done");
  expect(status.textContent).toBe("");
});

test("hidden stops the hand and exits", () => {
  const { root, bubble, status } = setup();
  state(bubble, "thinking");
  const spin = vi.mocked(animate).mock.results.find((_, i) => (vi.mocked(animate).mock.calls[i][1] as Record<string, unknown>).rotate === 360)!.value as { cancel: ReturnType<typeof vi.fn> };
  state(bubble, "hidden");
  expect(spin.cancel).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledWith(root);
  expect(status.textContent).toBe("");
  expect(bubble.state).toBe("hidden");
});

test("under Reduce Motion nothing animates and the hand stands at 12", () => {
  vi.mocked(reducedMotion).mockReturnValue(true);
  const { bubble, inner, outer } = setup();
  state(bubble, "listening");
  bubble.receive({ type: "level", value: 0.8 });
  state(bubble, "thinking");
  expect(animate).not.toHaveBeenCalled();
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(expect.anything(), { rotate: 0, opacity: 1 });
  state(bubble, "speaking");
  bubble.receive({ type: "level", value: 0.8 });
  bubble.receive({ type: "breathe" });
  state(bubble, "done");
  expect(animate).not.toHaveBeenCalled();
  expect(called([...inner, ...outer])).toHaveLength(0);
});

test("under Reduce Motion a bubble shown again sets the root visible, since a faded exit left it at 0", () => {
  vi.mocked(reducedMotion).mockReturnValue(true);
  const { root, bubble } = setup();
  state(bubble, "listening");
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(root, { opacity: 1, translateY: 0 });
});

test("breathe loops only while speaking", () => {
  const { bubble } = setup();
  const breaths = () => vi.mocked(animate).mock.calls.filter((c) => (c[1] as Record<string, unknown>).scaleY instanceof Array);
  state(bubble, "listening");
  bubble.receive({ type: "breathe" });
  expect(breaths()).toHaveLength(0);
  state(bubble, "speaking");
  bubble.receive({ type: "breathe" });
  expect(breaths()).toHaveLength(1);
  expect(breaths()[0][1]).toMatchObject({ scaleY: [0, 0.35], duration: 2000, ease: "inOutSine", alternate: true, loop: true });
  expect(breaths()[0][0]).toHaveLength(60);
  const breath = vi.mocked(animate).mock.results[vi.mocked(animate).mock.calls.indexOf(breaths()[0])].value as { cancel: ReturnType<typeof vi.fn> };
  state(bubble, "done");
  expect(breath.cancel).toHaveBeenCalledTimes(1);
});

test("a new hold during thinking hides the hand and settles the extensions", () => {
  const { root, bubble } = setup();
  state(bubble, "thinking");
  vi.mocked(utils.set).mockClear();
  vi.mocked(animate).mockClear();
  state(bubble, "listening");
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(root.querySelector(".hand"), { rotate: 0, opacity: 0 });
  const settle = vi.mocked(animate).mock.calls.find((c) => (c[1] as Record<string, unknown>).scaleY === 0)!;
  expect(settle[0]).toHaveLength(120);
  expect(settle[1]).toMatchObject({ duration: 240, ease: "outQuart" });
});

test("a new hold during speaking stops the breathing and settles the outer extensions", () => {
  const { root, bubble } = setup();
  state(bubble, "speaking");
  bubble.receive({ type: "breathe" });
  const i = vi.mocked(animate).mock.calls.findIndex((c) => (c[1] as Record<string, unknown>).scaleY instanceof Array);
  const breath = vi.mocked(animate).mock.results[i].value as { cancel: ReturnType<typeof vi.fn> };
  vi.mocked(animate).mockClear();
  vi.mocked(utils.set).mockClear();
  state(bubble, "listening");
  expect(breath.cancel).toHaveBeenCalledTimes(1);
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(root.querySelector(".hand"), { rotate: 0, opacity: 0 });
  const settle = vi.mocked(animate).mock.calls.find((c) => (c[1] as Record<string, unknown>).scaleY === 0)!;
  expect(settle[0]).toHaveLength(120);
});

test("a hold right after thinking cancels the hand's fade-in", () => {
  const { bubble } = setup();
  state(bubble, "thinking");
  const i = vi.mocked(animate).mock.calls.findIndex((c) => (c[1] as Record<string, unknown>).opacity === 1);
  const fade = vi.mocked(animate).mock.results[i].value as { cancel: ReturnType<typeof vi.fn> };
  state(bubble, "listening");
  expect(fade.cancel).toHaveBeenCalledTimes(1);
});

test("a new hold under Reduce Motion settles at once", () => {
  vi.mocked(reducedMotion).mockReturnValue(true);
  const { root, bubble } = setup();
  state(bubble, "thinking");
  vi.mocked(utils.set).mockClear();
  state(bubble, "listening");
  expect(animate).not.toHaveBeenCalled();
  expect(vi.mocked(utils.set)).toHaveBeenCalledWith(root.querySelector(".hand"), { rotate: 0, opacity: 0 });
  const extensions = vi.mocked(utils.set).mock.calls.filter((c) => (c[1] as Record<string, unknown>).scaleY === 0 && (c[0] as unknown[]).length === 120);
  expect(extensions).toHaveLength(1); // all 120 extensions, set at once
});

test("a click posts showAnswer", () => {
  const { root, post } = setup();
  root.click();
  expect(post).toHaveBeenCalledWith({ type: "showAnswer" });
});

test("malformed events are ignored", () => {
  const { bubble, status } = setup();
  vi.clearAllMocks();
  for (const e of [null, "state", { type: "state", state: "x" }, { type: "level", value: "1" }, { type: "level", value: NaN }, { type: "nope" }]) bubble.receive(e);
  expect(bubble.state).toBe("hidden");
  expect(status.textContent).toBe("");
  expect(animate).not.toHaveBeenCalled();
  expect(enter).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
  expect(utils.set).not.toHaveBeenCalled();
});

test('the button is named "Show the answer"', () => {
  const { root } = setup();
  expect(root.getAttribute("aria-label")).toBe("Show the answer");
});
