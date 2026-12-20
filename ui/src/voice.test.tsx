import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("./api", async (real) => ({
  ...(await real<typeof import("./api")>()),
  api: { view: vi.fn(), events: vi.fn(), ask: vi.fn(), askState: vi.fn(), settings: vi.fn(), mailboxes: vi.fn(), writing: vi.fn(), learnedRules: vi.fn(), item: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { closePanel: vi.fn(), openExternal: vi.fn(), speak: vi.fn(), voices: vi.fn(async () => []), voiceStatus: vi.fn(async () => ({ registered: false, problem: null })) } }));
import { api } from "./api";
import { bridge } from "./bridge";
import { App } from "./App";
import { AskScreen, startQuestion, takeQueued } from "./Ask";
import { drafts } from "./Form";
import { Panel } from "./Panel";
import { clearSentence, receive, setFallbackAsker, useVoice } from "./voice";

const MIC = "I cannot use the microphone. Allow Vesper in System Settings, under Privacy & Security, Microphone.";
const box = () => screen.getByRole("textbox") as HTMLInputElement;
const say = (event: unknown) => act(() => receive(event));
const status = () => screen.getAllByRole("status").at(-1)!;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.clearAllMocks();
  drafts.clear();
  vi.mocked(api.events).mockReturnValue(() => {});
  vi.mocked(api.view).mockResolvedValue(null as never);
  vi.mocked(api.askState).mockResolvedValue({ turns: [], pending: null });
  vi.mocked(api.settings).mockResolvedValue({ areas: [], priorities: "" } as never);
  vi.mocked(api.mailboxes).mockResolvedValue([]);
  vi.mocked(api.writing).mockResolvedValue([]);
  vi.mocked(api.learnedRules).mockResolvedValue([]);
  Element.prototype.scrollIntoView = vi.fn();
  window.location.hash = "";
  takeQueued();
  setFallbackAsker((q) => startQuestion(q, true));
  receive({ type: "failed", sentence: "x" }); // back to idle
  clearSentence();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const PANEL_BOX = { name: "Ask about mail, calendar, TodoHD, Truth or Dynasty" };

test("listening from Settings leaves Settings for the panel", async () => {
  window.location.hash = "#/settings";
  render(<App />);
  await screen.findByLabelText("New area");
  await say({ type: "listening" });
  expect(await screen.findByRole("textbox", PANEL_BOX)).toBeTruthy();
  expect(screen.queryByLabelText("New area")).toBeNull();
  expect(window.location.hash).toBe("");
});

test("a failure from Settings lands on the panel and shows its sentence", async () => {
  window.location.hash = "#/settings";
  render(<App />);
  await screen.findByLabelText("New area");
  await say({ type: "failed", sentence: MIC });
  expect(await screen.findByRole("textbox", PANEL_BOX)).toBeTruthy();
  expect(window.location.hash).toBe("");
  expect(status().textContent).toBe(MIC);
});

test("listening on the ask screen stays there", async () => {
  window.location.hash = "#/ask";
  render(<App />);
  await screen.findByRole("textbox", { name: "Ask a follow-up" });
  await say({ type: "listening" });
  expect(window.location.hash).toBe("#/ask");
  expect(screen.getByRole("textbox", { name: "Ask a follow-up" })).toBeTruthy();
});

test("an unsaved Settings draft survives a hold", async () => {
  window.location.hash = "#/settings";
  render(<App />);
  fireEvent.change(await screen.findByLabelText("New area"), { target: { value: "Example text" } });
  await say({ type: "listening" });
  await screen.findByRole("textbox", PANEL_BOX); // Settings has really closed
  expect(screen.queryByLabelText("New area")).toBeNull();
  await say({ type: "failed", sentence: "I did not hear anything." });
  await act(async () => { window.location.hash = "#/settings"; });
  expect((await screen.findByLabelText("New area") as HTMLInputElement).value).toBe("Example text");
});

test("the panel box shows the heard words, read-only, with Listening.", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "heard", text: "did we pay" });
  expect(box().value).toBe("did we pay");
  expect(box().readOnly).toBe(true);
  expect(status().textContent).toBe("Listening.");
});

test("final asks once, as spoken", async () => {
  const fallback = vi.fn((q: string) => startQuestion(q, true));
  setFallbackAsker(fallback);
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "final", text: "Did we pay the venue?" });
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(fallback).toHaveBeenCalledWith("Did we pay the venue?");
  expect(window.location.hash).toBe("#/ask");
  expect(takeQueued()).toEqual({ question: "Did we pay the venue?", spoken: true });
  expect(status().textContent).toBe("");
  expect(box().readOnly).toBe(false);
});

test("final empties the box, even when it differs from the last heard words", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "heard", text: "did we pay the venue" });
  await say({ type: "final", text: "Did we pay the venue?" });
  expect(box().value).toBe("");
});

test("final on the ask screen uses the follow-up", async () => {
  window.location.hash = "#/ask";
  vi.mocked(api.ask).mockResolvedValue({ question: "And last week?", answer: "Yes.", sources: [], items: [], drafted: [] });
  render(<AskScreen onBack={() => {}} />);
  await screen.findByRole("textbox", { name: "Ask a follow-up" });
  await say({ type: "listening" });
  await say({ type: "final", text: "And last week?" });
  await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(1));
  expect(api.ask).toHaveBeenCalledWith("And last week?");
  expect(takeQueued()).toBeNull(); // not queued for a new screen
  expect(window.location.hash).toBe("#/ask");
});

test("a spoken follow-up whose final differs from the heard words leaves the box empty", async () => {
  window.location.hash = "#/ask";
  vi.mocked(api.ask).mockResolvedValue({ question: "And last week?", answer: "Yes.", sources: [], items: [], drafted: [] });
  vi.mocked(api.askState).mockResolvedValue({ turns: [], pending: null });
  render(<AskScreen onBack={() => {}} />);
  const followUp = (await screen.findByRole("textbox", { name: "Ask a follow-up" })) as HTMLInputElement;
  await say({ type: "listening" });
  await say({ type: "heard", text: "and last week" });
  expect(followUp.value).toBe("and last week");
  vi.mocked(api.askState).mockResolvedValue({ turns: [{ question: "And last week?", answer: "Yes.", sources: [], items: [], drafted: [] }], pending: null });
  await say({ type: "final", text: "And last week?" });
  await screen.findByText("Yes.");
  expect(followUp.value).toBe("");
});

test("type-to-ask waits while listening, and clears a failure sentence after", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "heard", text: "did we" });
  fireEvent.keyDown(document.body, { key: "a" });
  expect(box().value).toBe("did we");
  await say({ type: "failed", sentence: "I did not hear anything." });
  expect(status().textContent).toBe("I did not hear anything.");
  fireEvent.keyDown(document.body, { key: "a" });
  expect(box().value).toBe("a");
  expect(status().textContent).toBe("");
});

test("a failure shows its sentence, empties the box, and typing clears it", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "heard", text: "did we" });
  await say({ type: "failed", sentence: MIC });
  expect(status().textContent).toBe(MIC);
  expect(box().value).toBe("");
  fireEvent.input(box(), { target: { value: "a" } });
  expect(status().textContent).toBe("");
});

test("a late heard after final is ignored", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "final", text: "Did we pay the venue?" });
  await say({ type: "heard", text: "late words" });
  expect(box().value).toBe("");
});

test("cancelled clears listening without a sentence or a question", async () => {
  const asker = vi.fn();
  setFallbackAsker(asker);
  const { result } = renderHook(() => useVoice());
  await say({ type: "listening" });
  await say({ type: "heard", text: "x" });
  await say({ type: "cancelled" });
  expect(result.current).toEqual({ listening: false, text: "", sentence: null });
  expect(asker).not.toHaveBeenCalled();
});

test("unknown shapes change nothing", async () => {
  render(<Panel view={null} error={null} />);
  await say({ type: "listening" });
  await say({ type: "heard", text: "did we" });
  await say(42);
  await say({ type: "heard" });
  await say({ type: "boom" });
  expect(box().value).toBe("did we");
  expect(status().textContent).toBe("Listening.");
});

const detail = (kind: "mail" | "task") => ({
  item: { id: "x", kind, area: "Harbour", title: "Supplier queries an invoice", from: null, fromAddress: null, line: "", urgency: null, unsorted: false },
  task: null, nextStep: null, draft: null, messages: [],
}) as never;

test("a spoken question on an opened mail stays there and goes to that mail", async () => {
  window.location.hash = "#/item/x";
  vi.mocked(api.item).mockResolvedValue(detail("mail"));
  vi.mocked(api.ask).mockResolvedValue({ question: "q", answer: "Shorter.", sources: [], items: [], drafted: ["x"] });
  render(<App />);
  const field = (await screen.findByRole("textbox", { name: "Ask about mail, calendar, TodoHD, Truth or Dynasty" })) as HTMLInputElement;
  await say({ type: "listening" });
  expect(window.location.hash).toBe("#/item/x");
  await say({ type: "heard", text: "make it shorter" });
  expect(field.value).toBe("make it shorter");
  await say({ type: "final", text: "Make it shorter." });
  await waitFor(() => expect(api.ask).toHaveBeenCalledWith("Make it shorter.", "x"));
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith("Shorter."));
  expect(window.location.hash).toBe("#/item/x");
  expect(takeQueued()).toBeNull();
});

test("a failure on an opened mail keeps it and shows the sentence there", async () => {
  window.location.hash = "#/item/x";
  vi.mocked(api.item).mockResolvedValue(detail("mail"));
  render(<App />);
  await screen.findByRole("textbox", { name: "Ask about mail, calendar, TodoHD, Truth or Dynasty" });
  await say({ type: "failed", sentence: MIC });
  expect(window.location.hash).toBe("#/item/x");
  expect(screen.getByText(MIC)).toBeTruthy();
});

test("an opened task has no box, so listening still goes to the panel", async () => {
  window.location.hash = "#/item/x";
  vi.mocked(api.item).mockResolvedValue(detail("task"));
  render(<App />);
  await screen.findByText("Supplier queries an invoice");
  await say({ type: "listening" });
  expect(window.location.hash).toBe("");
});

test("a rejected spoken question on an opened mail speaks its sentence and stays", async () => {
  window.location.hash = "#/item/x";
  vi.mocked(api.item).mockResolvedValue(detail("mail"));
  vi.mocked(api.ask).mockRejectedValue(new Error("I am still answering."));
  render(<App />);
  await screen.findByRole("textbox", { name: "Ask about mail, calendar, TodoHD, Truth or Dynasty" });
  await say({ type: "final", text: "Make it shorter." });
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith("I am still answering."));
  expect(await screen.findByText("I am still answering.")).toBeTruthy(); // speak runs before the error line renders
  expect(window.location.hash).toBe("#/item/x");
});
