import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AskChange, AskState, AskTurn, ItemDto } from "./types";

vi.mock("./api", async (real) => ({
  ...(await real<typeof import("./api")>()),
  api: { view: vi.fn(), events: vi.fn(), ask: vi.fn(), decide: vi.fn(), askState: vi.fn(), item: vi.fn(), settings: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { closePanel: vi.fn(), openExternal: vi.fn(), speak: vi.fn() } }));
vi.mock("animejs", () => ({ animate: vi.fn() }));
import { animate } from "animejs";
import { api } from "./api";
import { bridge } from "./bridge";
import { App } from "./App";
import { AskScreen, CONFIRM_HINT, sourceLine, spokenText, startQuestion, takeQueued } from "./Ask";

const mail = (id: string, title = `Example DJ invoice ${id}`): ItemDto => ({
  id, kind: "mail", area: "Studio", title, from: "Example DJ", fromAddress: "dj@example.test", line: "", urgency: null, unsorted: false,
});
const turn = (question: string, answer: string, over: Partial<AskTurn> = {}): AskTurn => ({ question, answer, sources: ["truth"], items: [], drafted: [], ...over });
const idle = (turns: AskTurn[] = []): AskState => ({ turns, pending: null });
const deferred = <T,>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const FOLLOW_UP = "Ask a follow-up";
const box = () => screen.getByRole("textbox", { name: FOLLOW_UP }) as HTMLInputElement;
const submit = (q: string) => { fireEvent.change(box(), { target: { value: q } }); fireEvent.submit(box().closest("form")!); };
// The screen has two status lines: the lookup above the answers, and the voice line under the box.
const lookup = () => screen.getAllByRole("status")[0]!;
let onEvent: (name: string) => void;
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true })); // Reduce Motion on unless a test says otherwise
  vi.clearAllMocks();
  vi.mocked(api.events).mockImplementation((on) => { onEvent = on as typeof onEvent; return () => {}; });
  vi.mocked(api.askState).mockResolvedValue(idle());
  vi.mocked(api.view).mockResolvedValue(null as never);
  Element.prototype.scrollIntoView = scrollIntoView;
  window.location.hash = "";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("sourceLine names the sources in order", () => {
  expect(sourceLine([])).toBeNull();
  expect(sourceLine(["mail"])).toBe("From your mail");
  expect(sourceLine(["mail", "truth"])).toBe("From your mail and Truth");
  expect(sourceLine(["mail", "calendar", "truth"])).toBe("From your mail, your calendar and Truth");
  expect(sourceLine(["tasks"])).toBe("From TodoHD");
  expect(sourceLine(["truth", "dynasty"])).toBe("From Truth and Dynasty");
  expect(sourceLine(["mail", "other"])).toBe("From your mail and other"); // an id the interface does not know is shown as it is
});

test("a queued question is asked on open and shows Looking it up. until the answer arrives", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValue(run.promise);
  startQuestion("Did we pay Example DJ?");
  render(<StrictMode><AskScreen onBack={() => {}} /></StrictMode>);
  expect((await screen.findAllByRole("status"))[0]).toHaveProperty("textContent", "Looking it up.");
  expect(screen.getByText("Did we pay Example DJ?")).toBeTruthy();
  expect(api.ask).toHaveBeenCalledTimes(1);
  expect(api.ask).toHaveBeenCalledWith("Did we pay Example DJ?");
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Did we pay Example DJ?", "Yes. R4,500 was paid.")]));
  await act(async () => run.resolve(turn("Did we pay Example DJ?", "Yes. R4,500 was paid.")));
  expect(await screen.findByText("Yes. R4,500 was paid.")).toBeTruthy();
  expect(lookup().textContent).toBe("");
  expect(api.ask).toHaveBeenCalledTimes(1);
});

test("each turn shows the question, the answer, the source line and mail rows that open the item", async () => {
  const items = [mail("m1"), mail("m2"), mail("m3")];
  vi.mocked(api.askState).mockResolvedValue(idle([
    turn("What is on today?", "Nothing is booked.", { sources: [] }),
    turn("Is Truth up?", "I could not reach Truth.", { sources: [], failed: true }),
    turn("Did Example DJ write?", "Yes, three times.", { sources: ["mail", "truth"], items }),
  ]));
  render(<AskScreen onBack={() => {}} />);
  const second = (await screen.findByText("Did Example DJ write?")).closest("section")!;
  expect(second.textContent).toContain("Yes, three times.");
  expect(second.className).toContain("break-words"); // a long address or link wraps, not cut at the panel's edge
  expect(within(second).getByText("From your mail and Truth").className).toContain("text-caption");
  expect(within(second).getByText("Yes, three times.").className).toContain("text-body-lg");
  expect(within(second).getAllByRole("listitem")).toHaveLength(3);
  const first = screen.getByText("What is on today?").closest("section")!;
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(first).queryByText(/^From /)).toBeNull(); // no sources: no source line
  expect(within(first).getByText("Nothing is booked.").className).toContain("text-body-lg"); // no sources is still an answer
  const failed = screen.getByText("Is Truth up?").closest("section")!;
  expect(within(failed).getByText("I could not reach Truth.").className).not.toContain("text-body-lg"); // a failure is body
  fireEvent.click(within(second).getByRole("button", { name: /Example DJ invoice m2/ }));
  expect(window.location.hash).toBe("#/item/m2");
});

test("the follow-up box is inert while a question runs and takes focus when the answer arrives", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  expect(box().getAttribute("aria-disabled")).toBeNull();
  submit("Is Truth up?");
  expect(await screen.findByText("Looking it up.")).toBeTruthy();
  expect(box().getAttribute("aria-disabled")).toBe("true");
  submit("Another one");
  expect(api.ask).toHaveBeenCalledTimes(1);
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Is Truth up?", "Yes.")]));
  const focus = vi.spyOn(box(), "focus");
  await act(async () => run.resolve(turn("Is Truth up?", "Yes.")));
  await waitFor(() => expect(document.activeElement).toBe(box()));
  expect(focus).toHaveBeenCalledWith({ preventScroll: true }); // the answer's start stays where it was scrolled to
  expect(box().getAttribute("aria-disabled")).toBeNull();
  expect(box().value).toBe("Another one"); // refused while inert, so never sent: it stays
});

test("text typed in the box while a question runs is kept when the answer arrives", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  submit("Is Truth up?");
  await screen.findByText("Looking it up.");
  fireEvent.change(box(), { target: { value: "And Example DJ?" } }); // the next question, typed while waiting
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Is Truth up?", "Yes.")]));
  await act(async () => run.resolve(turn("Is Truth up?", "Yes.")));
  await waitFor(() => expect(document.activeElement).toBe(box()));
  expect(box().value).toBe("And Example DJ?");
});

test("the status line is in the page before a question runs, so the screen reader announces Looking it up.", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  const status = lookup();
  expect(status.textContent).toBe("");
  submit("Is Truth up?");
  await waitFor(() => expect(status.textContent).toBe("Looking it up."));
  expect(lookup()).toBe(status); // the same element, filled
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Is Truth up?", "Yes.")]));
  await act(async () => run.resolve(turn("Is Truth up?", "Yes.")));
  await screen.findByText("Yes.");
  expect(lookup()).toBe(status);
  expect(status.textContent).toBe("");
});

test("a 409 or network failure shows its sentence under the box and clears on the next ask", async () => {
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  vi.mocked(api.ask).mockRejectedValueOnce(new Error("I am still answering the last question."));
  submit("One");
  const line = await screen.findByText("I am still answering the last question.");
  expect(box().closest("div")!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(box().value).toBe("One"); // kept for another try
  vi.mocked(api.ask).mockRejectedValueOnce(new Error("I could not reach Vesper's core."));
  submit("Two");
  expect(await screen.findByText("I could not reach Vesper's core.")).toBeTruthy();
  expect(screen.queryByText("I am still answering the last question.")).toBeNull();
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValueOnce(run.promise);
  submit("Three");
  await waitFor(() => expect(screen.queryByText("I could not reach Vesper's core.")).toBeNull());
  await act(async () => run.resolve(turn("Three", "Ok.")));
  expect(box().value).toBe(""); // sent and answered
});

test("opened while the core has a pending question: shows it, then the answer after the ask event", async () => {
  vi.mocked(api.askState).mockResolvedValue({ turns: [turn("Earlier?", "Earlier answer.")], pending: "Is Truth up?" });
  render(<AskScreen onBack={() => {}} />);
  expect(await screen.findByText("Looking it up.")).toBeTruthy();
  expect(screen.getByText("Is Truth up?")).toBeTruthy();
  expect(box().getAttribute("aria-disabled")).toBe("true");
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Earlier?", "Earlier answer."), turn("Is Truth up?", "Yes.")]));
  await act(async () => onEvent("ask"));
  expect(await screen.findByText("Yes.")).toBeTruthy();
  expect(lookup().textContent).toBe("");
  await waitFor(() => expect(document.activeElement).toBe(box()));
});

test("a stale askState response arriving after a newer one does not bring back the pending state", async () => {
  const stale = deferred<AskState>();
  vi.mocked(api.askState).mockReturnValueOnce(stale.promise); // the mount load, slow
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  vi.mocked(api.askState).mockResolvedValueOnce(idle([turn("Is Truth up?", "Yes.")]));
  await act(async () => onEvent("ask"));
  expect(await screen.findByText("Yes.")).toBeTruthy();
  await act(async () => stale.resolve({ turns: [], pending: "Is Truth up?" }));
  expect(screen.queryByText("Looking it up.")).toBeNull();
  expect(screen.getByText("Yes.")).toBeTruthy();
  expect(box().getAttribute("aria-disabled")).toBeNull();
});

test("a view event, sent when the stream reconnects, reloads the state", async () => {
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Is Truth up?", "Yes.")]));
  await act(async () => onEvent("view"));
  expect(await screen.findByText("Yes.")).toBeTruthy();
});

test("the event stream is subscribed before the first load", async () => {
  const order: string[] = [];
  vi.mocked(api.events).mockImplementation((on) => { order.push("events"); onEvent = on as typeof onEvent; return () => {}; });
  vi.mocked(api.askState).mockImplementation(async () => { order.push("load"); return idle(); });
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  expect(order).toEqual(["events", "load"]);
});

test("only the newest answer runs the enter animation, and scrolls into view; Reduce Motion runs none", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Old?", "Old answer.")]));
  render(<AskScreen onBack={() => {}} />);
  await screen.findByText("Old answer.");
  expect(animate).not.toHaveBeenCalled(); // opening on existing turns
  expect(scrollIntoView).not.toHaveBeenCalled();
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Old?", "Old answer."), turn("New?", "New answer.")]));
  await act(async () => onEvent("ask"));
  const fresh = await screen.findByText("New answer.");
  expect(animate).toHaveBeenCalledTimes(1);
  expect(vi.mocked(animate).mock.calls[0]![0]).toBe(fresh.parentElement);
  expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ behavior: "auto" }));
  await act(async () => onEvent("ask")); // the same state again
  expect(animate).toHaveBeenCalledTimes(1);

  cleanup();
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Old?", "Old answer.")]));
  render(<AskScreen onBack={() => {}} />);
  await screen.findByText("Old answer.");
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Old?", "Old answer."), turn("New?", "New answer.")]));
  await act(async () => onEvent("ask"));
  await screen.findByText("New answer.");
  expect(animate).not.toHaveBeenCalled();
});

test("#/ask is its own screen: Escape and Back go to the main panel, and a mail row goes back to it", async () => {
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Did Example DJ write?", "Yes.", { items: [mail("m9")] })]));
  vi.mocked(api.item).mockResolvedValue({ item: mail("m9"), task: null, nextStep: null, draft: null, messages: [] });
  window.location.hash = "#/ask";
  render(<App />);
  await screen.findByText("Yes.");
  fireEvent.click(screen.getByRole("button", { name: /Example DJ invoice m9/ }));
  await waitFor(() => expect(window.location.hash).toBe("#/item/m9"));
  fireEvent.click(await screen.findByRole("button", { name: "Back" }));
  await waitFor(() => expect(window.location.hash).toBe("#/ask"));
  await screen.findByText("Yes.");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(window.location.hash).toBe(""));
  window.location.hash = "#/ask";
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(window.location.hash).toBe(""));
});

test("typed questions are not spoken", () => {
  startQuestion("x");
  expect(takeQueued()).toEqual({ question: "x", spoken: false });
  expect(takeQueued()).toBeNull();
});

test("a spoken question's answer is spoken once, as shown", async () => {
  vi.mocked(api.ask).mockResolvedValue(turn("Did we pay the venue?", "Yes. R4,500 on Thu 11 Dec."));
  startQuestion("Did we pay the venue?", true);
  render(<AskScreen onBack={() => {}} />);
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith("Yes. R4,500 on Thu 11 Dec."));
  expect(bridge.speak).toHaveBeenCalledTimes(1);
});

test("a failed answer is spoken the same", async () => {
  vi.mocked(api.ask).mockResolvedValue(turn("Is Truth up?", "I could not reach Truth.", { failed: true, sources: [] }));
  startQuestion("Is Truth up?", true);
  render(<AskScreen onBack={() => {}} />);
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith("I could not reach Truth."));
});

test("a typed question's answer is not spoken", async () => {
  vi.mocked(api.ask).mockResolvedValue(turn("Is Truth up?", "Yes."));
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: FOLLOW_UP });
  submit("Is Truth up?");
  await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(box().getAttribute("aria-disabled")).toBeNull());
  expect(bridge.speak).not.toHaveBeenCalled();
});

test("the answer is still spoken after the screen closes", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.ask).mockReturnValue(run.promise);
  startQuestion("Did we pay the venue?", true);
  const view = render(<AskScreen onBack={() => {}} />);
  await screen.findByText("Looking it up.");
  view.unmount();
  await act(async () => run.resolve(turn("Did we pay the venue?", "Yes.")));
  expect(bridge.speak).toHaveBeenCalledWith("Yes.");
});

test("the busy sentence is shown and spoken for a spoken question", async () => {
  vi.mocked(api.ask).mockRejectedValue(new Error("I am still answering the last question."));
  startQuestion("And the bar?", true);
  render(<AskScreen onBack={() => {}} />);
  expect(await screen.findByText("I am still answering the last question.")).toBeTruthy();
  expect(bridge.speak).toHaveBeenCalledWith("I am still answering the last question.");
  expect(bridge.speak).toHaveBeenCalledTimes(1);
});

const SENTENCE = 'Assign "Book the sound check" to Thandi Mokoena, due 3 Mar 2027. Thandi Mokoena gets a message about it.';
const change = (state: AskChange["state"] = "waiting"): AskChange => ({ id: "c1", app: "dynasty", sentence: SENTENCE, action: "Assign task", state });
const prepared = (state: AskChange["state"] = "waiting") => turn("Assign the sound check to Thandi.", "It is ready for you to confirm.", { sources: ["dynasty"], change: change(state) });
const card = async (q: string) => within((await screen.findByText(q)).closest("section")!);

test("a waiting change shows its sentence, the hint and both buttons", async () => {
  vi.mocked(api.askState).mockResolvedValue(idle([prepared()]));
  render(<AskScreen onBack={() => {}} />);
  const block = await card("Assign the sound check to Thandi.");
  expect((await block.findByText(SENTENCE)).className).toContain("font-semibold");
  expect(block.getByText("Say yes to do it, or no to leave it.").className).toContain("text-caption");
  expect(CONFIRM_HINT).toBe("Say yes to do it, or no to leave it.");
  expect(block.getByRole("button", { name: "Assign task" }).classList.contains("btn-default")).toBe(true);
  expect(block.getByRole("button", { name: "Not now" }).classList.contains("btn")).toBe(true);
  // after the answer, before the source line
  const text = screen.getByText("Assign the sound check to Thandi.").closest("section")!.textContent!;
  expect(text.indexOf("ready for you")).toBeLessThan(text.indexOf("Thandi Mokoena, due"));
  expect(text.indexOf("Not now")).toBeLessThan(text.indexOf("From Dynasty"));
});

test("the hint goes once a newer turn exists; the buttons stay while waiting", async () => {
  vi.mocked(api.askState).mockResolvedValue(idle([prepared(), turn("What is on today?", "Nothing is booked.")]));
  render(<AskScreen onBack={() => {}} />);
  const block = await card("Assign the sound check to Thandi.");
  await block.findByText(SENTENCE);
  expect(block.queryByText(CONFIRM_HINT)).toBeNull();
  expect(block.getByRole("button", { name: "Assign task" })).toBeTruthy();
  expect(block.getByRole("button", { name: "Not now" })).toBeTruthy();
});

test("the hint goes while a question is pending", async () => {
  vi.mocked(api.askState).mockResolvedValue({ turns: [prepared()], pending: "And the bar?" });
  render(<AskScreen onBack={() => {}} />);
  const block = await card("Assign the sound check to Thandi.");
  await block.findByText(SENTENCE);
  expect(block.queryByText(CONFIRM_HINT)).toBeNull();
  expect(block.getByRole("button", { name: "Not now" }).getAttribute("aria-disabled")).toBe("true");
});

test("done, left, replaced and failed changes keep the sentence and lose the buttons and hint", async () => {
  vi.mocked(api.askState).mockResolvedValue(idle([prepared("done"), prepared("left"), prepared("replaced"), prepared("failed")]));
  render(<AskScreen onBack={() => {}} />);
  await waitFor(() => expect(screen.getAllByText(SENTENCE)).toHaveLength(4));
  expect(screen.queryByRole("button", { name: "Assign task" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  expect(screen.queryByText(CONFIRM_HINT)).toBeNull();
});

test("Assign task posts decide(id, true); Not now posts decide(id, false); a 409 shows its sentence", async () => {
  vi.mocked(api.askState).mockResolvedValue(idle([prepared()]));
  vi.mocked(api.decide).mockResolvedValue(turn("Assign task", "Done."));
  render(<AskScreen onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Assign task" }));
  expect(api.decide).toHaveBeenLastCalledWith("c1", true);
  await waitFor(() => expect(api.askState).toHaveBeenCalledTimes(2)); // reloaded
  await waitFor(() => expect(screen.getByRole("button", { name: "Not now" }).getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(api.decide).toHaveBeenLastCalledWith("c1", false);
  await waitFor(() => expect(api.askState).toHaveBeenCalledTimes(3));
  vi.mocked(api.decide).mockRejectedValue(new Error("That change is no longer waiting. Ask again."));
  await waitFor(() => expect(screen.getByRole("button", { name: "Not now" }).getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(await screen.findByText("That change is no longer waiting. Ask again.")).toBeTruthy();
  await waitFor(() => expect(api.askState).toHaveBeenCalledTimes(4)); // reloaded after the 409 too
  expect(screen.getByText("That change is no longer waiting. Ask again.")).toBeTruthy(); // the reload does not clear it
});

test("after a decision the follow-up box has focus again", async () => {
  vi.mocked(api.askState).mockResolvedValueOnce(idle([prepared()])).mockResolvedValue(idle([prepared("left")]));
  vi.mocked(api.decide).mockResolvedValue(turn("Not now", "I left it. Nothing was changed."));
  render(<AskScreen onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Not now" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(box()));
});

test("a long action label wraps: the button row wraps and the button may grow", async () => {
  const action = "Assign the photographer booking task";
  vi.mocked(api.askState).mockResolvedValue(idle([turn("Assign it.", "Ready.", { sources: ["dynasty"], change: { ...change(), action } })]));
  render(<AskScreen onBack={() => {}} />);
  const button = await screen.findByRole("button", { name: action });
  expect(button.parentElement!.className).toContain("flex-wrap");
  expect(button.className).toContain("h-auto");
});

test("the buttons are inert while a decision runs", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.askState).mockResolvedValue(idle([prepared()]));
  vi.mocked(api.decide).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  const go = await screen.findByRole("button", { name: "Assign task" });
  fireEvent.click(go);
  expect(go.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(go);
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(api.decide).toHaveBeenCalledTimes(1);
  await act(async () => run.resolve(turn("Assign task", "Done.")));
  await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull());
});

test("while a decision runs, the pending line shows, the hint hides and the buttons stay inert", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.askState).mockResolvedValue(idle([prepared()]));
  vi.mocked(api.decide).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  const block = await card("Assign the sound check to Thandi.");
  fireEvent.click(await block.findByRole("button", { name: "Assign task" }));
  expect(lookup().textContent).toBe("Looking it up.");
  expect(lookup().previousElementSibling!.textContent).toBe("Assign task"); // the pending question, as the core holds it
  expect(block.queryByText(CONFIRM_HINT)).toBeNull();
  expect(block.getByRole("button", { name: "Not now" }).getAttribute("aria-disabled")).toBe("true");
  vi.mocked(api.askState).mockResolvedValue(idle([prepared("done")]));
  await act(async () => run.resolve(turn("Assign task", "Done.")));
  await waitFor(() => expect(lookup().textContent).toBe(""));
});

test("Not now shows its own pending line while it runs", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.askState).mockResolvedValue(idle([prepared()]));
  vi.mocked(api.decide).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  expect(lookup().previousElementSibling!.textContent).toBe("Not now");
  await act(async () => run.resolve(turn("Not now", "Left.")));
});

test("a decision that returns after focus moved elsewhere does not pull it back to the box", async () => {
  const run = deferred<AskTurn>();
  vi.mocked(api.askState).mockResolvedValueOnce(idle([{ ...prepared(), items: [mail("m1")] }])).mockResolvedValue(idle([{ ...prepared("done"), items: [mail("m1")] }]));
  vi.mocked(api.decide).mockReturnValue(run.promise);
  render(<AskScreen onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Assign task" }));
  const row = screen.getAllByRole("button").find((b) => b.textContent !== "Assign task" && b.textContent !== "Not now")!;
  row.focus();
  await act(async () => run.resolve(turn("Assign task", "Done.")));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Not now" })).toBeNull());
  expect(document.activeElement).toBe(row);
});

test("spokenText adds the sentence and the hint only for a waiting change", () => {
  expect(spokenText(prepared())).toBe(`It is ready for you to confirm. ${SENTENCE} ${CONFIRM_HINT}`);
  for (const s of ["done", "failed", "left", "replaced"] as const) expect(spokenText(prepared(s))).toBe("It is ready for you to confirm.");
  expect(spokenText(turn("q", "Yes."))).toBe("Yes.");
});

test("a spoken question speaks spokenText", async () => {
  vi.mocked(api.ask).mockResolvedValue(prepared());
  startQuestion("Assign the sound check to Thandi.", true);
  render(<AskScreen onBack={() => {}} />);
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith(`It is ready for you to confirm. ${SENTENCE} ${CONFIRM_HINT}`));
});
