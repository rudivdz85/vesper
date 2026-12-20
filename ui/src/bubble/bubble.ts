import { animate, createAnimatable, utils } from "animejs";
import { enter, exit, reducedMotion } from "../motion";

export type BubbleState = "hidden" | "listening" | "thinking" | "speaking" | "done";
export interface Bubble { receive(event: unknown): void; readonly state: BubbleState }

const STATES: readonly unknown[] = ["hidden", "listening", "thinking", "speaking", "done"];
const SAYS: Record<BubbleState, string> = { hidden: "", listening: "Listening.", thinking: "Thinking.", speaking: "Speaking.", done: "" };

// Option A of ui/mockups/bubble-look.html. Each tick keeps its own rotation; its extensions are drawn straight up, so they only scale.
// An extension overlaps its tick by 0.4 so the two edges leave no seam.
const ticks = Array.from({ length: 60 }, (_, i) => {
  const hour = i % 5 === 0;
  const end = hour ? 23 : 19; // y of the inner end: 60 - 37 or 60 - 41
  return `<g transform="rotate(${6 * i} 60 60)" stroke-width="${hour ? 1.8 : 1.1}" opacity="${hour ? 0.85 : 0.55}">`
    + `<line class="tick${hour ? " hour" : ""}" x1="60" y1="14" x2="60" y2="${end}"/>`
    + `<line class="inner" x1="60" y1="${end - 0.4}" x2="60" y2="${end + 13}"/>`
    + `<line class="outer" x1="60" y1="14.4" x2="60" y2="5"/></g>`;
}).join("");
const DRAWING = `<svg viewBox="0 0 120 120" width="64" height="64" aria-hidden="true"><circle class="face" cx="60" cy="60" r="57"/>${ticks}`
  + `<g class="hand"><line x1="60" y1="64" x2="60" y2="25"/><circle cx="60" cy="25" r="2.4"/></g><circle class="centre" cx="60" cy="60" r="2.6"/></svg>`;

// The look of the voice: a fixed wobble per tick, so the bezel is never a flat ring.
const wobble = (i: number, t: number) => 0.35 + 0.65 * Math.abs(Math.sin(0.91 * i + 4.7 * t) * Math.cos(0.37 * i - 2.1 * t));

/** Builds the bezel into `root` (a <button>) and returns its controller. `post` sends the click. */
export function createBubble(root: HTMLButtonElement, post: (message: { type: "showAnswer" }) => void): Bubble {
  root.setAttribute("aria-label", "Show the answer");
  root.innerHTML = DRAWING;
  const status = root.nextElementSibling!;
  const inner = [...root.querySelectorAll<SVGElement>(".inner")];
  const outer = [...root.querySelectorAll<SVGElement>(".outer")];
  const hand = root.querySelector<SVGElement>(".hand")!;
  const smooth = (els: SVGElement[]) => els.map((el) => createAnimatable(el, { scaleY: { duration: 90, ease: "outQuad" } }));
  const innerSmooth = smooth(inner);
  const outerSmooth = smooth(outer);
  utils.set([...inner, ...outer], { scaleY: 0 });
  utils.set(hand, { opacity: 0 });

  let state: BubbleState = "hidden";
  // Everything that must stop on the next state change: the hand's turn and fades, and the breathing.
  let loops: { cancel(): unknown }[] = [];
  const stopLoops = () => { loops.forEach((l) => l.cancel()); loops = []; };
  const settleExtensions = () => {
    if (reducedMotion()) utils.set([...inner, ...outer], { scaleY: 0 });
    else animate([...inner, ...outer], { scaleY: 0, duration: 240, ease: "outQuart" });
  };
  const hideHand = () => {
    if (reducedMotion()) utils.set(hand, { opacity: 0 });
    else loops.push(animate(hand, { opacity: 0, duration: 240, ease: "outQuart" }));
  };

  const setState = (next: BubbleState) => {
    if (next === state) return;
    const was = state;
    state = next;
    status.textContent = SAYS[next];
    stopLoops();
    // Under Reduce Motion enter() does nothing, and a faded exit left the root at opacity 0.
    if (was === "hidden") { if (reducedMotion()) utils.set(root, { opacity: 1, translateY: 0 }); else enter(root); }
    // A new hold during thinking or speaking: the old hand and extensions must not linger.
    else if (next === "listening") { utils.set(hand, { rotate: 0, opacity: 0 }); settleExtensions(); }
    if (next === "thinking") {
      settleExtensions();
      utils.set(hand, { rotate: 0 });
      if (reducedMotion()) utils.set(hand, { rotate: 0, opacity: 1 });
      else {
        loops.push(animate(hand, { opacity: 1, duration: 200, ease: "outQuart" }));
        loops.push(animate(hand, { rotate: 360, duration: 2400, ease: "linear", loop: true }));
      }
    } else if (next === "speaking") hideHand();
    else if (next === "done") { hideHand(); settleExtensions(); }
    else if (next === "hidden") {
      void exit(root).then(() => {
        if (state !== "hidden") return;
        utils.set([...inner, ...outer], { scaleY: 0 });
        utils.set(hand, { opacity: 0 });
      });
    }
  };

  root.addEventListener("click", () => post({ type: "showAnswer" }));

  return {
    get state() { return state; },
    receive(event) {
      if (typeof event !== "object" || event === null) return;
      const { type, state: next, value } = event as Record<string, unknown>;
      if (type === "state" && STATES.includes(next)) setState(next as BubbleState);
      else if (type === "level" && typeof value === "number" && !Number.isNaN(value) && !reducedMotion()) {
        const level = Math.min(1, Math.max(0, value));
        const t = performance.now() / 1000;
        const side = state === "listening" ? innerSmooth : state === "speaking" ? outerSmooth : [];
        side.forEach((a, i) => a.scaleY(level * wobble(i, t)));
      } else if (type === "breathe" && state === "speaking" && !reducedMotion()) {
        loops.push(animate(outer, { scaleY: [0, 0.35], duration: 2000, ease: "inOutSine", alternate: true, loop: true }));
      }
    },
  };
}
