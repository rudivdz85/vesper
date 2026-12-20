import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AskTurn, DraftDto, ItemDetail as Detail, ItemDto } from "./types";

vi.mock("./api", async (real) => ({ ...(await real<typeof import("./api")>()), api: { act: vi.fn(), putInDrafts: vi.fn(), senderRule: vi.fn(), settings: vi.fn(), ask: vi.fn() } }));
vi.mock("./motion", async (real) => ({ ...(await real<typeof import("./motion")>()), enter: vi.fn() }));
vi.mock("./bridge", () => ({ bridge: { closePanel: vi.fn(), openExternal: vi.fn(), speak: vi.fn() } }));
vi.mock("./voice", async (real) => ({ ...(await real<typeof import("./voice")>()), setAsker: vi.fn() }));
import { api } from "./api";
import { bridge } from "./bridge";
import { ItemDetail } from "./ItemDetail";
import { enter } from "./motion";
import { setAsker } from "./voice";

const item: ItemDto = {
  id: "m1", kind: "mail", area: "Harbour", title: "Supplier queries an invoice", from: "Supplier", fromAddress: "supplier@example.test",
  line: "They need an answer before 12:00.", urgency: "today", unsorted: false,
};
const withText = (text: string, over: Partial<ItemDto> = {}): Detail => ({
  item: { ...item, ...over }, task: null, nextStep: null, draft: null,
  messages: [{ messageId: "abc.123@example.test", from: "Supplier", fromAddress: "supplier@example.test", subject: item.title, receivedAt: new Date(2026, 11, 14, 6, 5).toISOString(), text }],
});
const onBack = vi.fn();
const onChanged = vi.fn();
const withDraft = (draft: DraftDto | null): Detail => ({ ...withText("Hello."), draft });
const waiting: DraftDto = { body: "Hi,\n\nThanks for the note.\n\nRegards", inDrafts: false, older: false };
const buttons = () => screen.getAllByRole("button").filter((b) => !["Back", "Open in mail app"].includes(b.textContent!)).map((b) => b.textContent);

beforeEach(() => {
  window.location.hash = "";
  vi.stubGlobal("matchMedia", () => ({ matches: true })); // Reduce Motion on: jsdom cannot animate
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("mail text is not interpreted", () => {
  render(<ItemDetail detail={withText('<img src=x onerror="boom()"> hello')} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByText(/<img src=x/)).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

test("an opened mail shows four actions, the default first, and Ignore is the one word for not needed", () => {
  render(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  const actions = screen.getAllByRole("button").filter((b) => !["Back", "Open in mail app"].includes(b.textContent!)).map((b) => b.textContent);
  expect(actions).toEqual(["Done", "Later", "Add to TodoHD", "Ignore"]);
});

test("a sender rule is offered after a correction", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  vi.mocked(api.senderRule).mockResolvedValue();
  render(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Ignore" }));
  const rule = await screen.findByRole("button", { name: "Never interrupt for this sender" });
  expect(api.act).toHaveBeenCalledWith("m1", "not_needed");
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull(); // the follow-up replaces the buttons
  fireEvent.click(rule);
  await waitFor(() => expect(api.senderRule).toHaveBeenCalledWith("supplier@example.test", "never_interrupt"));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
});

test("no sender rule is offered without a sender address", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<ItemDetail detail={withText("Hello.", { fromAddress: null })} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Ignore" }));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("button", { name: "Never interrupt for this sender" })).toBeNull();
});

test("Done goes back once it has worked", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  expect(api.act).toHaveBeenCalledWith("m1", "done");
});

test("Later goes back once it has worked", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  expect(api.act).toHaveBeenCalledWith("m1", "later");
});

test("Open in mail app is a button that hands the message id to the Mac app", () => {
  render(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Open in mail app" }));
  expect(bridge.openExternal).toHaveBeenCalledWith("message:" + encodeURIComponent("<abc.123@example.test>"));
  expect(document.querySelector("[href]")).toBeNull(); // nothing the web view could navigate to itself
});

test("an opened task offers Done and Later and no mail link", () => {
  const t = withText("", { id: "t1", kind: "task", area: "TodoHD", fromAddress: null, from: null });
  render(<ItemDetail detail={{ ...t, messages: [] }} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getAllByRole("button").filter((b) => b.textContent !== "Back").map((b) => b.textContent)).toEqual(["Done", "Later"]);
  expect(screen.queryByRole("button", { name: "Open in mail app" })).toBeNull();
});

test("an item the sorter was unsure of says so", () => {
  const { rerender } = render(<ItemDetail detail={withText("Hello.", { unsorted: true })} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByText("I could not sort this with confidence.")).toBeTruthy();
  rerender(<ItemDetail detail={withText("Hello.")} onBack={onBack} onChanged={onChanged} />);
  expect(screen.queryByText("I could not sort this with confidence.")).toBeNull();
});

test("the suggested next step is one plain line under the summary", () => {
  render(<ItemDetail detail={{ ...withText("Hello."), nextStep: "Confirm the corrected invoice total." }} onBack={onBack} onChanged={onChanged} />);
  const step = screen.getByText("Confirm the corrected invoice total.");
  const summary = screen.getByText("They need an answer before 12:00.");
  expect(step.tagName).toBe("P");
  expect(summary.nextElementSibling).toBe(step);
});

test("a waiting draft shows under the mail with Put in Drafts first and focused", () => {
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(buttons()).toEqual(["Put in Drafts", "Done", "Later", "Ignore"]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Put in Drafts" }));
  // Without scrolling: the button sits under the conversation, and Back and the title stay in view.
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  focus.mockRestore();
  const section = screen.getByText("Draft").closest("section")!;
  expect(section.textContent).toContain("Thanks for the note.");
  expect(section.contains(screen.getByRole("button", { name: "Put in Drafts" }))).toBe(true);
  expect(section.contains(screen.getByRole("button", { name: "Done" }))).toBe(true);
  expect(screen.getByText("Hello.").compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // under the messages
  expect(screen.getAllByRole("button", { name: "Done" })).toHaveLength(1); // the actions render in one place
});

test("the gap and older lines show when they apply", () => {
  const gap = "Fill in the parts in square brackets before you send.";
  const older = "This draft answers an earlier message in this conversation.";
  const { rerender } = render(<ItemDetail detail={withDraft({ body: "Could we meet on [day that suits you]?", inDrafts: false, older: true })} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByText(gap)).toBeTruthy();
  expect(screen.getByText(older)).toBeTruthy();
  rerender(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(screen.queryByText(gap)).toBeNull();
  expect(screen.queryByText(older)).toBeNull();
});

test("Put in Drafts reloads the mail and shows where the draft went", async () => {
  vi.mocked(api.putInDrafts).mockResolvedValue({ ok: true });
  const { rerender } = render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Put in Drafts" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(api.putInDrafts).toHaveBeenCalledWith("m1");
  expect(api.act).not.toHaveBeenCalled();
  expect(onBack).not.toHaveBeenCalled();
  rerender(<ItemDetail detail={withDraft({ ...waiting, inDrafts: true })} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByText("In Drafts. Send it from your mail app.").getAttribute("role")).toBe("status");
  expect(buttons()).toEqual(["Done", "Later", "Add to TodoHD", "Ignore"]);
});

test("an action row that appears after the mail opened takes no focus", async () => {
  vi.mocked(api.putInDrafts).mockResolvedValue({ ok: true });
  const { rerender } = render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Put in Drafts" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  rerender(<ItemDetail detail={withDraft({ ...waiting, inDrafts: true })} onBack={onBack} onChanged={onChanged} />);
  expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Done" })); // a quick second Return does not mark it Done
  cleanup();
  // A draft that arrives while the mail is open leaves focus in the box.
  const second = render(<ItemDetail detail={withDraft(null)} onBack={onBack} onChanged={onChanged} />);
  const box = screen.getByRole("textbox");
  box.focus();
  second.rerender(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(document.activeElement).toBe(box);
});

test("the Draft section is a heading, and its status line is there before it speaks", () => {
  const { rerender } = render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  const section = screen.getByRole("heading", { name: "Draft" }).closest("section")!;
  const line = within(section).getByRole("status");
  expect(line.textContent).toBe(""); // present and empty, so VoiceOver announces what fills it
  rerender(<ItemDetail detail={withDraft({ ...waiting, inDrafts: true })} onBack={onBack} onChanged={onChanged} />);
  expect(within(section).getByRole("status")).toBe(line);
  expect(line.textContent).toBe("In Drafts. Send it from your mail app.");
});

test("a refused Put in Drafts shows the server's sentence and stays", async () => {
  vi.mocked(api.putInDrafts).mockResolvedValue({ error: "The mail server did not accept the draft." });
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Put in Drafts" }));
  expect(await screen.findByText("The mail server did not accept the draft.")).toBeTruthy();
  expect(onChanged).not.toHaveBeenCalled();
  expect(onBack).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Put in Drafts" })).toBeTruthy();
});

test("a draft sentence shows on its own", () => {
  render(<ItemDetail detail={withDraft({ sentence: "I could not write a draft for this mail." })} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByText("I could not write a draft for this mail.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Put in Drafts" })).toBeNull();
  expect(buttons()).toEqual(["Done", "Later", "Add to TodoHD", "Ignore"]);
});

test("a draft that arrives after the screen opened enters once; one already there does not enter again", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { rerender } = render(<ItemDetail detail={withDraft(null)} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(1); // the screen itself
  rerender(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(2);
  expect(vi.mocked(enter).mock.calls[1][0]).toBe(screen.getByText("Draft").closest("section"));
  rerender(<ItemDetail detail={withDraft({ ...waiting, inDrafts: true })} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(2);
  cleanup();
  vi.mocked(enter).mockClear();
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(1);
});

const turn = (over: Partial<AskTurn> = {}): AskTurn => ({ question: "q", answer: "I made it shorter.", sources: [], items: [], drafted: [], ...over });
const PLACEHOLDER = "Ask, or say how to change this draft";
const PANEL = "Ask about mail, calendar, TodoHD, Truth or Dynasty";
const ask = (q: string, name = PLACEHOLDER) => {
  const input = screen.getByRole("textbox", { name });
  fireEvent.change(input, { target: { value: q } });
  fireEvent.submit(input.closest("form")!);
};

test("a change to the draft keeps the panel on the mail and shows the answer", async () => {
  let resolve!: (t: AskTurn) => void;
  vi.mocked(api.ask).mockReturnValue(new Promise((r) => { resolve = r; }));
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  ask("make it shorter");
  expect(api.ask).toHaveBeenCalledWith("make it shorter", "m1");
  expect(screen.getByText("Looking it up.").getAttribute("role")).toBe("status");
  ask("and again"); // inert while it runs
  expect(api.ask).toHaveBeenCalledTimes(1);
  resolve(turn({ drafted: ["m1"] }));
  expect((await screen.findByText("I made it shorter.")).getAttribute("role")).toBe("status");
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Looking it up.")).toBeNull();
  expect(window.location.hash).toBe("");
  expect(bridge.speak).not.toHaveBeenCalled(); // typed, so not read out
  expect(screen.queryByText("In Drafts. Send it from your mail app.")).toBeNull(); // one status line, not two
});

test("any other question opens the ask screen", async () => {
  vi.mocked(api.ask).mockResolvedValue(turn({ answer: "Nothing is booked." }));
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  ask("what is on today?");
  await waitFor(() => expect(window.location.hash).toBe("#/ask"));
  expect(onChanged).not.toHaveBeenCalled();
});

test("a failed turn opens the ask screen too, and a refused ask shows its sentence and stays", async () => {
  vi.mocked(api.ask).mockResolvedValueOnce(turn({ answer: "I could not reach Truth.", failed: true }));
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  ask("is Truth up?");
  await waitFor(() => expect(window.location.hash).toBe("#/ask"));
  window.location.hash = "";
  vi.mocked(api.ask).mockRejectedValueOnce(new Error("I am still answering."));
  ask("and now?");
  expect(await screen.findByText("I am still answering.")).toBeTruthy();
  expect(window.location.hash).toBe("");
});

test("a failed reload after a changed draft shows its message and stays", async () => {
  vi.mocked(api.ask).mockResolvedValue(turn({ drafted: ["m1"] }));
  onChanged.mockRejectedValueOnce(new Error("I could not reload this mail."));
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  ask("make it shorter");
  expect(await screen.findByText("I could not reload this mail.")).toBeTruthy();
  expect(window.location.hash).toBe("");
});

test("the box reads as a draft box only when there is a draft", () => {
  const { unmount } = render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByRole("textbox", { name: PLACEHOLDER })).toBeTruthy();
  unmount();
  render(<ItemDetail detail={withDraft({ sentence: "I could not write a draft for this mail." })} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByRole("textbox", { name: PANEL })).toBeTruthy(); // a draft sentence is not a draft
  cleanup();
  render(<ItemDetail detail={withDraft(null)} onBack={onBack} onChanged={onChanged} />);
  expect(screen.getByRole("textbox", { name: PANEL })).toBeTruthy();
  cleanup();
  render(<ItemDetail detail={{ ...withDraft(null), item: { ...item, kind: "task" } }} onBack={onBack} onChanged={onChanged} />);
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("typing a letter on the opened mail goes into the box", () => {
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  fireEvent.keyDown(document.body, { key: "m" });
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("m");
});

test("a changed draft enters again, once", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { rerender } = render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(1); // the screen itself
  rerender(<ItemDetail detail={withDraft({ ...waiting, body: "Hi,\n\nThanks.\n\nRegards" })} onBack={onBack} onChanged={onChanged} />);
  expect(enter).toHaveBeenCalledTimes(2);
  expect(vi.mocked(enter).mock.calls[1][0]).toBe(screen.getByText("Draft").closest("section"));
});

const SENTENCE = 'Assign "Book the sound check" to Thandi Mokoena, due 3 Mar 2027. Thandi Mokoena gets a message about it.';
const prepared = (): AskTurn => turn({ answer: "It is ready for you to confirm.", sources: ["dynasty"], change: { id: "c1", app: "dynasty", sentence: SENTENCE, action: "Assign task", state: "waiting" } });

test("a question from the opened mail that prepares a change opens #/ask", async () => {
  vi.mocked(api.ask).mockResolvedValue({ ...prepared(), drafted: ["m1"] }); // even beside a changed draft, the card is on the ask screen
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  ask("assign the sound check to Thandi");
  await waitFor(() => expect(window.location.hash).toBe("#/ask"));
  expect(onChanged).not.toHaveBeenCalled();
});

test("a spoken question speaks spokenText", async () => {
  vi.mocked(api.ask).mockResolvedValue(prepared());
  render(<ItemDetail detail={withDraft(waiting)} onBack={onBack} onChanged={onChanged} />);
  const say = vi.mocked(setAsker).mock.calls.filter(([f]) => f).at(-1)![0]!;
  say("assign the sound check to Thandi");
  await waitFor(() => expect(bridge.speak).toHaveBeenCalledWith(`It is ready for you to confirm. ${SENTENCE} Say yes to do it, or no to leave it.`));
});
