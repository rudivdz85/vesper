import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ItemDetail, ItemDto, Settings, ViewDto } from "./types";

vi.mock("./api", () => ({
  messageOf: (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again."),
  api: { view: vi.fn(), events: vi.fn(), act: vi.fn(), putInDrafts: vi.fn(), item: vi.fn(), bucket: vi.fn(), olderHandled: vi.fn(), senderRule: vi.fn(), settings: vi.fn(), mailboxes: vi.fn(), writing: vi.fn(), learnedRules: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { closePanel: vi.fn(), openExternal: vi.fn(), voices: vi.fn(async () => []), voiceStatus: vi.fn(async () => ({ registered: false, problem: null })) } }));
vi.mock("./motion", async (real) => ({ ...(await real<typeof import("./motion")>()), exit: vi.fn(async () => {}) }));
import { api } from "./api";
import { App } from "./App";
import { bridge } from "./bridge";
import { drafts } from "./Form";
import { exit } from "./motion";
import { AskBox, takeQueued } from "./Ask";
import { Panel } from "./Panel";

const at = (h: number, m: number) => new Date(2026, 11, 14, h, m).toISOString();
const mail = (id: string, over: Partial<ItemDto> = {}): ItemDto => ({
  id, kind: "mail", area: "Harbour", title: `Supplier queries invoice ${id}`, from: "Supplier", fromAddress: "supplier@example.test",
  line: "They need an answer before 12:00.", urgency: "today", unsorted: false, ...over,
});
const task = (id: string): ItemDto => ({
  id, kind: "task", area: "TodoHD", title: "Send the quote", from: null, fromAddress: null, line: "Atlas · 2026-12-14", urgency: null, unsorted: false,
});
const view = (over: Partial<ViewDto> = {}): ViewDto => ({
  now: at(7, 42), alerts: [], summary: "Morning. Two things have a deadline today.",
  first: mail("m0", { title: "Reply to the venue about the load-in." }),
  today: [
    { title: "Ops call", startsAt: at(10, 0), calendar: "Harbour", allDay: false },
    { title: "Client review", startsAt: at(14, 30), calendar: "Atlas", allDay: false },
  ],
  needsYou: [mail("m1", { area: "Studio" }), mail("m2", { area: "Atlas" })],
  handledCount: 41, canWaitCount: 17,
  sources: [{ id: "mail:a", label: "Harbour", lastOkAt: at(7, 39), failing: false }],
  iconState: "needs_you", review: null, ...over,
});
const detail = (item: ItemDto): ItemDetail => ({
  item, task: null, nextStep: null, draft: null,
  messages: [{ messageId: "abc@example.test", from: "Supplier", fromAddress: "supplier@example.test", subject: item.title, receivedAt: at(6, 0), text: "Hello." }],
});
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true })); // Reduce Motion on: jsdom cannot animate
  vi.clearAllMocks();
  vi.mocked(api.events).mockReturnValue(() => {});
  vi.mocked(api.writing).mockResolvedValue([]);
  vi.mocked(api.learnedRules).mockResolvedValue([]);
  window.location.hash = "";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("order of sections", () => {
  render(<Panel view={view({ alerts: ["A mailbox needs signing in again."] })} error={null} />);
  const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings).toEqual(["First", "Today", "Needs you · 2"]);
  const parts = [
    screen.getByText("A mailbox needs signing in again."), screen.getByText(/^Morning\./), screen.getByRole("heading", { name: "First" }),
    screen.getByRole("heading", { name: "Today" }), screen.getByRole("heading", { name: "Needs you · 2" }),
    screen.getByRole("button", { name: "Handled · 41" }), screen.getByRole("button", { name: "Can wait · 17" }), screen.getByText(/ read \d+ min ago$/),
  ];
  parts.slice(1).forEach((p, i) => expect(before(parts[i]!, p)).toBe(true));
});

test("first is one item and needs you is at most five", () => {
  const five = ["m1", "m2", "m3", "m4", "m5"].map((id) => mail(id));
  render(<Panel view={view({ needsYou: five })} error={null} />);
  expect(screen.getAllByText("Reply to the venue about the load-in.")).toHaveLength(1);
  const needs = screen.getByRole("heading", { name: "Needs you · 5" }).parentElement!;
  expect(within(needs).getAllByRole("listitem")).toHaveLength(5);
  five.forEach((i) => expect(within(needs).getByText(i.title)).toBeTruthy());
});

test("alerts are shown above everything", () => {
  render(<Panel view={view({ alerts: ["I have no AI key. Add one in Settings."] })} error="I could not reach the Vesper core." />);
  const alert = screen.getByText("I have no AI key. Add one in Settings.");
  const lost = screen.getByText("I could not reach the Vesper core.");
  for (const later of [screen.getByText(/^Morning\./), screen.getByRole("heading", { name: "First" }), screen.getByRole("heading", { name: "Today" })]) {
    expect(before(alert, later)).toBe(true);
    expect(before(lost, later)).toBe(true);
  }
});

test("empty", () => {
  render(<Panel view={view({ first: null, needsYou: [] })} error={null} />);
  expect(screen.getByText("Nothing needs you.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
});

test("a mail row shows four buttons, a task row three; a Needs you row adds only Ignore, on mail only", () => {
  const { rerender } = render(<Panel view={view()} error={null} />);
  const band = screen.getByRole("heading", { name: "First" }).parentElement!;
  expect(within(band).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open", "Done", "Later", "Ignore"]);
  rerender(<Panel view={view({ first: task("t1") })} error={null} />);
  expect(within(band).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open", "Done", "Later"]);
  rerender(<Panel view={view()} error={null} />);
  const needs = screen.getByRole("heading", { name: "Needs you · 2" }).parentElement!;
  for (const row of within(needs).getAllByRole("listitem")) expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual([expect.any(String), "Ignore"]);
  rerender(<Panel view={view({ needsYou: [task("t2")] })} error={null} />);
  expect(within(screen.getByRole("heading", { name: "Needs you · 1" }).parentElement!).getAllByRole("button")).toHaveLength(1);
});

test("Ignore on a Needs you row posts not_needed and never offers the sender follow-up", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<Panel view={view()} error={null} />);
  const row = screen.getAllByRole("listitem").find((li) => li.dataset.id === "m1")!;
  fireEvent.click(within(row).getByRole("button", { name: "Ignore" }));
  await waitFor(() => expect(within(row).queryByRole("button", { name: "Ignore" })).toBeNull());
  expect(api.act).toHaveBeenCalledWith("m1", "not_needed");
  expect(within(row).queryByRole("button", { name: "Never interrupt for this sender" })).toBeNull();
});

test("an error sentence is shown", async () => {
  vi.mocked(api.act).mockResolvedValue({ error: "This task repeats. Complete it in TodoHD." });
  render(<Panel view={view({ first: task("t1") })} error={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(await screen.findByText("This task repeats. Complete it in TodoHD.")).toBeTruthy();
  expect(api.act).toHaveBeenCalledWith("t1", "done");
});

test("a second tap while the request is in flight sends nothing", async () => {
  let finish!: (v: { error: string }) => void;
  vi.mocked(api.act).mockReturnValue(new Promise((r) => { finish = r; }));
  render(<Panel view={view()} error={null} />);
  const done = screen.getByRole("button", { name: "Done" });
  fireEvent.click(done);
  fireEvent.click(done);
  expect(api.act).toHaveBeenCalledTimes(1);
  expect(done.getAttribute("aria-disabled")).toBe("true");
  finish({ error: "I could not reach TodoHD." }); // refused, so the item stays and Done works again
  await waitFor(() => expect(done.getAttribute("aria-disabled")).toBeNull());
});

test("the day scale draws timed events between 07:00 and 19:00 and the hand at now, hidden from assistive technology", () => {
  const today = [
    { title: "Early swim", startsAt: at(6, 30), calendar: "Home", allDay: false },
    { title: "Market day", startsAt: at(9, 0), calendar: "Home", allDay: true }, // inside 07:00-19:00, so only allDay keeps it off
    { title: "Ops call", startsAt: at(10, 0), calendar: "Harbour", allDay: false },
    { title: "Client review", startsAt: at(14, 30), calendar: "Atlas", allDay: false },
    { title: "Late call", startsAt: at(18, 59), calendar: "Studio", allDay: false },
    { title: "Dinner", startsAt: at(19, 0), calendar: "Home", allDay: false },
  ];
  const { container } = render(<Panel view={view({ today })} error={null} />);
  const scale = container.querySelector("svg")!;
  expect(scale.getAttribute("aria-hidden")).toBe("true");
  expect([...scale.querySelectorAll("rect")].map((r) => r.getAttribute("x"))).toEqual(["94.5", "238.5", "380"]);
  expect(scale.querySelector("circle")!.getAttribute("cx")).toBe("22.9");
  // Every event is still in the list.
  for (const e of today) expect(screen.getByText(new RegExp(`^${e.title}`))).toBeTruthy();
});

test("the hand is drawn only between 07:00 and 19:00", () => {
  const { container, rerender } = render(<Panel view={view({ now: at(6, 59) })} error={null} />);
  expect(container.querySelector("svg circle")).toBeNull();
  rerender(<Panel view={view({ now: at(19, 0) })} error={null} />);
  expect(container.querySelector("svg circle")!.getAttribute("cx")).toBe("382");
  rerender(<Panel view={view({ now: at(19, 1) })} error={null} />);
  expect(container.querySelector("svg circle")).toBeNull();
});

test("today rows show the time, the title, the calendar, and how long until the next event", () => {
  const today = [
    { title: "Market day", startsAt: at(0, 0), calendar: "Home", allDay: true },
    { title: "Stand-up", startsAt: at(7, 0), calendar: "Studio", allDay: false },
    { title: "Ops call", startsAt: at(10, 0), calendar: "Harbour", allDay: false },
    { title: "Client review", startsAt: at(14, 30), calendar: "Atlas", allDay: false },
  ];
  render(<Panel view={view({ today })} error={null} />);
  const rows = within(screen.getByRole("heading", { name: "Today" }).parentElement!).getAllByRole("listitem").map((r) => r.textContent!.replace(/\s+/g, " ").trim());
  expect(rows).toEqual(["Market day · Home", "07:00 Stand-up · Studio", "10:00 Ops call · Harbour in 2 h 18", "14:30 Client review · Atlas"]);
});

test("the source line counts the sources present and the oldest read", () => {
  const src = (id: string, lastOkAt: string | null) => ({ id, label: id, lastOkAt, failing: false });
  const { rerender } = render(<Panel view={view({ sources: [src("mail:a", at(7, 40)), src("mail:b", at(7, 39)), src("calendar", at(7, 30)), src("todohd", null)] })} error={null} />);
  expect(screen.getByText("2 mailboxes, calendar read 12 min ago")).toBeTruthy(); // TodoHD has never been read
  rerender(<Panel view={view({ sources: [src("mail:a", at(7, 41))] })} error={null} />);
  expect(screen.getByText("1 mailbox read 1 min ago")).toBeTruthy();
  rerender(<Panel view={view({ sources: [src("mail:a", null), src("calendar", null)] })} error={null} />);
  expect(screen.queryByText(/ min ago$/)).toBeNull();
});

test("the source line counts only the mailboxes that have been read", () => {
  const src = (id: string, lastOkAt: string | null) => ({ id, label: id, lastOkAt, failing: false });
  render(<Panel view={view({ sources: [src("mail:a", at(7, 40)), src("mail:b", null), src("calendar", at(7, 30))] })} error={null} />);
  expect(screen.getByText("1 mailbox, calendar read 12 min ago")).toBeTruthy();
  cleanup();
  render(<Panel view={view({ sources: [src("mail:a", at(7, 40)), src("calendar", null), src("todohd", at(7, 41))] })} error={null} />);
  expect(screen.getByText("1 mailbox, TodoHD read 2 min ago")).toBeTruthy();
});

test("Handled shows the last day, then Show older loads 100 more at a time until none are left", async () => {
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.bucket).mockResolvedValue([mail("h1", { title: "Newsletter from the printer" })]);
  vi.mocked(api.olderHandled)
    .mockResolvedValueOnce({ items: [mail("o1", { title: "Older receipt" })], more: true })
    .mockResolvedValueOnce({ items: [mail("o2", { title: "Oldest receipt" }), mail("h1", { title: "Newsletter from the printer" })], more: false });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Handled · 41" }));
  await screen.findByText("Newsletter from the printer");
  expect(api.olderHandled).not.toHaveBeenCalled(); // nothing older is sent until asked for

  fireEvent.click(screen.getByRole("button", { name: "Show older" }));
  expect(await screen.findByText("Older receipt")).toBeTruthy();
  expect(api.olderHandled).toHaveBeenCalledWith(0);
  fireEvent.click(screen.getByRole("button", { name: "Show older" }));
  expect(await screen.findByText("Oldest receipt")).toBeTruthy();
  expect(api.olderHandled).toHaveBeenLastCalledWith(1);
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  // A row already shown is not shown twice, even when it moved into the older pages meanwhile.
  expect(screen.getAllByText("Newsletter from the printer")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Handled · 3" })).toBeTruthy();
});

test("Can wait has no Show older", async () => {
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.bucket).mockResolvedValue([mail("c1", { title: "Quarterly survey" })]);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Can wait · 17" }));
  await screen.findByText("Quarterly survey");
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
});

test("open on a task goes to TodoHD, or opens it here when no TodoHD address is saved", async () => {
  vi.mocked(api.settings).mockResolvedValueOnce({ todohdUrl: "https://todo.example.test" } as Settings);
  render(<Panel view={view({ first: task("t1") })} error={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(bridge.openExternal).toHaveBeenCalledWith("https://todo.example.test"));
  expect(window.location.hash).toBe("");

  vi.mocked(api.settings).mockResolvedValueOnce({ todohdUrl: "" } as Settings);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(window.location.hash).toBe("#/item/t1"));
  expect(bridge.openExternal).toHaveBeenCalledTimes(1);
  expect(api.act).not.toHaveBeenCalled();
});

test("rows with a ready draft say Draft ready", () => {
  render(<Panel view={view({ needsYou: [mail("m1", { draftReady: true }), mail("m2")] })} error={null} />);
  expect(screen.getAllByText("Draft ready")).toHaveLength(1);
  expect(within(screen.getByText("Supplier queries invoice m1").closest("li")!).getByText("Draft ready")).toBeTruthy();
});

test("Put in Drafts on an opened mail fetches the mail again and stays on it", async () => {
  window.location.hash = "#/item/m1";
  const draft = { body: "Thanks, I will confirm today.", inDrafts: false, older: false };
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.putInDrafts).mockResolvedValue({ ok: true });
  vi.mocked(api.item).mockResolvedValueOnce({ ...detail(mail("m1")), draft });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Put in Drafts" }));
  vi.mocked(api.item).mockResolvedValueOnce({ ...detail(mail("m1")), draft: { ...draft, inDrafts: true } });
  expect((await screen.findByText("In Drafts. Send it from your mail app.")).getAttribute("role")).toBe("status");
  expect(api.item).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("heading", { level: 1, name: "Supplier queries invoice m1" })).toBeTruthy();
});

test("a failed reload after Put in Drafts shows its sentence and stays on the mail", async () => {
  window.location.hash = "#/item/m1";
  const draft = { body: "Thanks, I will confirm today.", inDrafts: false, older: false };
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.putInDrafts).mockResolvedValue({ ok: true });
  vi.mocked(api.item).mockResolvedValueOnce({ ...detail(mail("m1")), draft });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Put in Drafts" }));
  vi.mocked(api.item).mockRejectedValueOnce(new Error("I could not reach the Vesper core."));
  expect(await screen.findByText("I could not reach the Vesper core.")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "Supplier queries invoice m1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Put in Drafts" })).toBeTruthy();
});

test("a view event while a mail is open reloads it, so a changed draft shows; a failed reload keeps the mail", async () => {
  window.location.hash = "#/item/m1";
  let fire!: (name: "view") => void;
  vi.mocked(api.events).mockImplementation((on) => { fire = on; return () => {}; });
  vi.mocked(api.view).mockImplementation(async () => view()); // a new object per load, as from the network
  const draft = { body: "Thanks, I will confirm today.", inDrafts: false, older: false };
  vi.mocked(api.item).mockResolvedValue({ ...detail(mail("m1")), draft });
  render(<App />);
  expect(await screen.findByText("Thanks, I will confirm today.")).toBeTruthy();
  await waitFor(() => expect(api.view).toHaveBeenCalledTimes(1));
  vi.mocked(api.item).mockResolvedValue({ ...detail(mail("m1")), draft: { ...draft, body: "Thanks, the load-in is at 14:00." } });
  await act(async () => fire("view"));
  expect(await screen.findByText("Thanks, the load-in is at 14:00.")).toBeTruthy();
  expect(screen.queryByText("Thanks, I will confirm today.")).toBeNull();

  vi.mocked(api.item).mockRejectedValueOnce(new Error("I could not reach the Vesper core."));
  const calls = vi.mocked(api.item).mock.calls.length;
  await act(async () => fire("view"));
  await waitFor(() => expect(api.item).toHaveBeenCalledTimes(calls + 1));
  expect(screen.getByRole("heading", { level: 1, name: "Supplier queries invoice m1" })).toBeTruthy();
  expect(screen.getByText("Thanks, the load-in is at 14:00.")).toBeTruthy();
});

test("escape goes back, then closes", async () => {
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.item).mockResolvedValue(detail(mail("m1")));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Studio Supplier queries invoice m1" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Supplier queries invoice m1" })).toBeTruthy();
  expect(api.item).toHaveBeenCalledWith("m1");

  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
  expect(bridge.closePanel).not.toHaveBeenCalled();

  fireEvent.keyDown(window, { key: "Escape" });
  expect(bridge.closePanel).toHaveBeenCalledTimes(1);
});

test("#/item/<id> opens that item", async () => {
  window.location.hash = "#/item/m9";
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.item).mockResolvedValue(detail(mail("m9", { title: "Client wants a quote this week" })));
  render(<App />);
  expect(await screen.findByRole("heading", { level: 1, name: "Client wants a quote this week" })).toBeTruthy();
  expect(api.item).toHaveBeenCalledWith("m9");

  window.location.hash = "#/item/m8";
  vi.mocked(api.item).mockResolvedValue(detail(mail("m8", { title: "Studio asks for a call" })));
  expect(await screen.findByRole("heading", { level: 1, name: "Studio asks for a call" })).toBeTruthy();
});

test("a count opens its list; This needed me offers Always show this sender; escape goes back", async () => {
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.bucket).mockResolvedValue([mail("h1", { title: "Newsletter from the printer" })]);
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  vi.mocked(api.senderRule).mockResolvedValue();
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Handled · 41" }));
  const row = (await screen.findByText("Newsletter from the printer")).closest("li")!;
  expect(api.bucket).toHaveBeenCalledWith("handled");
  expect(within(row).getAllByRole("button").length).toBeLessThanOrEqual(3);

  fireEvent.click(within(row).getByRole("button", { name: "This needed me" }));
  fireEvent.click(await within(row).findByRole("button", { name: "Always show this sender" }));
  expect(api.act).toHaveBeenCalledWith("h1", "needed");
  await waitFor(() => expect(api.senderRule).toHaveBeenCalledWith("supplier@example.test", "always_show"));

  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
});

test("Ignore on the First row posts not_needed, fades the item out and never offers the sender follow-up", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<Panel view={view()} error={null} />);
  const band = screen.getByRole("heading", { name: "First" }).parentElement!;
  fireEvent.click(within(band).getByRole("button", { name: "Ignore" }));
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
  expect(api.act).toHaveBeenCalledWith("m0", "not_needed");
  expect(within(band).queryByRole("button", { name: "Never interrupt for this sender" })).toBeNull();
  expect(api.senderRule).not.toHaveBeenCalled();
});

test("the minutes until the next event are two digits", () => {
  render(<Panel view={view({ now: at(7, 55) })} error={null} />);
  expect(screen.getByText("in 2 h 05")).toBeTruthy();
});

test("Done fades the First item out, but a late answer never fades the item that replaced it", async () => {
  vi.mocked(api.act).mockResolvedValueOnce({ ok: true });
  const { rerender } = render(<Panel view={view()} error={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(1));

  let finish!: (v: { ok: true }) => void;
  vi.mocked(api.act).mockReturnValueOnce(new Promise((r) => { finish = r; }));
  rerender(<Panel view={view({ first: mail("m5") })} error={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  rerender(<Panel view={view({ first: mail("m6") })} error={null} />); // the reload lands first
  finish({ ok: true });
  await waitFor(() => expect(api.act).toHaveBeenCalledTimes(2));
  await new Promise((r) => setTimeout(r, 0));
  expect(exit).toHaveBeenCalledTimes(1);
});

test("a row titled (No subject) has it in its accessible name", () => {
  render(<Panel view={view({ needsYou: [mail("m7", { area: "Studio", title: "(No subject)" })] })} error={null} />);
  expect(screen.getByRole("button", { name: "Studio (No subject)" })).toBeTruthy();
});

test("once an action has worked and the item is leaving, its controls stay inert", async () => {
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  render(<Panel view={view()} error={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await new Promise((r) => setTimeout(r, 0));
  expect(api.act).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe("");
  for (const b of ["Open", "Done", "Later", "Ignore"]) expect(screen.getAllByRole("button", { name: b })[0]!.getAttribute("aria-disabled")).toBe("true"); // the First band comes first
});

test("a late Done on an opened item does not move the user off the item they opened since", async () => {
  window.location.hash = "#/item/m1";
  let finish!: (v: { ok: true }) => void;
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.act).mockReturnValue(new Promise((r) => { finish = r; }));
  vi.mocked(api.item).mockImplementation(async (id) => detail(mail(id)));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
  window.location.hash = "#/item/m2"; // a notification is clicked meanwhile
  expect(await screen.findByRole("heading", { level: 1, name: "Supplier queries invoice m2" })).toBeTruthy();
  finish({ ok: true });
  await new Promise((r) => setTimeout(r, 10));
  expect(window.location.hash).toBe("#/item/m2");
  expect(screen.getByRole("heading", { level: 1, name: "Supplier queries invoice m2" })).toBeTruthy();
});

test("a malformed item hash opens nothing and shows the panel", async () => {
  window.location.hash = "#/item/%E0%A4%A";
  vi.mocked(api.view).mockResolvedValue(view());
  render(<App />);
  expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
  expect(api.item).not.toHaveBeenCalled();
});

test("a held Escape goes back once and does not then close the panel", async () => {
  window.location.hash = "#/item/m1";
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.item).mockResolvedValue(detail(mail("m1")));
  render(<App />);
  await screen.findByRole("heading", { level: 1, name: "Supplier queries invoice m1" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape", repeat: true });
  fireEvent.keyDown(window, { key: "Escape", repeat: true });
  expect(bridge.closePanel).not.toHaveBeenCalled();
});

test("Settings is at the foot even before anything has been read; Escape comes back from it", async () => {
  const { unmount } = render(<Panel view={null} error="I could not reach the Vesper core." />);
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  unmount();

  vi.mocked(api.view).mockResolvedValue(view({ sources: [{ id: "mail:a", label: "Harbour", lastOkAt: null, failing: false }] }));
  vi.mocked(api.settings).mockResolvedValue({ areas: [], priorities: "" } as unknown as Settings);
  vi.mocked(api.mailboxes).mockResolvedValue([]);
  render(<App />);
  await screen.findByRole("heading", { name: "First" });
  expect(screen.queryByText(/ read \d+ min ago$/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(window.location.hash).toBe("#/settings");
  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();

  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("heading", { name: "First" })).toBeTruthy();
  expect(window.location.hash).toBe("");
  expect(bridge.closePanel).not.toHaveBeenCalled();
});

test("unsaved text is still there when Settings opens again; secrets never are", async () => {
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.settings).mockResolvedValue({ areas: [], priorities: "", morningBrief: "07:00" } as unknown as Settings);
  vi.mocked(api.mailboxes).mockResolvedValue([]);
  render(<App />);
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await screen.findByRole("heading", { level: 2, name: "What matters now" });
  };
  const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  await open();
  fireEvent.change(field("What matters now"), { target: { value: "Harbour before Atlas." } });
  fireEvent.change(field("Morning brief"), { target: { value: "06:15" } });
  fireEvent.change(field("Password"), { target: { value: "pw-made-up" } });
  fireEvent.change(field("Key"), { target: { value: "test-key-made-up" } });
  fireEvent.keyDown(window, { key: "Escape" });
  await screen.findByRole("heading", { name: "First" });

  await open();
  expect(field("What matters now").value).toBe("Harbour before Atlas.");
  expect(field("Morning brief").value).toBe("06:15");
  expect(field("Password").value).toBe("");
  expect(field("Key").value).toBe("");
  expect(document.body.innerHTML).not.toContain("pw-made-up");
  expect(document.body.innerHTML).not.toContain("test-key-made-up");
  expect([...drafts.values()]).not.toContain("pw-made-up"); // never stored, not just never shown
  expect([...drafts.values()]).not.toContain("test-key-made-up");
});

// With the Mac's default keyboard setting, WebKit's Tab skips a button unless it says tabindex="0".
test("every button on every screen can be reached with Tab", async () => {
  const unreachable = () => [...document.querySelectorAll("button")].filter((b) => b.getAttribute("tabindex") !== "0").map((b) => b.textContent);
  vi.mocked(api.view).mockResolvedValue(view());
  vi.mocked(api.item).mockResolvedValue(detail(mail("m1")));
  vi.mocked(api.bucket).mockResolvedValue([mail("h1", { title: "Newsletter from the printer" })]);
  vi.mocked(api.act).mockResolvedValue({ ok: true });
  vi.mocked(api.settings).mockResolvedValue({ areas: ["Harbour"], priorities: "" } as unknown as Settings);
  vi.mocked(api.mailboxes).mockResolvedValue([
    { id: "b1", address: "desk@example.test", label: "Desk", area: "Harbour", kind: "password", host: "imap.example.test", port: 993, added_at: 1, cursor_uid: null, uid_validity: null },
  ]);
  render(<App />);

  await screen.findByRole("heading", { name: "First" }); // the panel
  expect(unreachable()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Studio Supplier queries invoice m1" })); // an opened mail
  await screen.findByRole("button", { name: "Open in mail app" });
  expect(unreachable()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(await screen.findByRole("button", { name: "Handled · 41" })); // a list, then a row's follow-up
  const row = (await screen.findByText("Newsletter from the printer")).closest("li")!;
  expect(unreachable()).toEqual([]);
  fireEvent.click(within(row).getByRole("button", { name: "This needed me" }));
  await within(row).findByRole("button", { name: "Always show this sender" });
  expect(unreachable()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(await screen.findByRole("button", { name: "Settings" })); // Settings, then the Remove question
  fireEvent.click(await screen.findByRole("button", { name: "Remove desk@example.test" }));
  await screen.findByRole("button", { name: "Keep" });
  expect(unreachable()).toEqual([]);
});

const onAsk = vi.fn();
const PLACEHOLDER = "Ask about mail, calendar, TodoHD, Truth or Dynasty";
const box = () => screen.getByRole("textbox", { name: PLACEHOLDER }) as HTMLInputElement;

test("the box shows the placeholder and First still holds focus when the panel opens", () => {
  render(<Panel view={view()} error={null} />);
  expect(box().placeholder).toBe(PLACEHOLDER);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
  expect(before(screen.getByRole("button", { name: "Can wait · 17" }), box())).toBe(true);
  expect(before(box(), screen.getByRole("button", { name: "Settings" }))).toBe(true);
});

test("the box is there with no view too", () => {
  render(<Panel view={null} error={null} />);
  expect(box()).toBeTruthy();
});

test("Return in the box queues the question and opens #/ask", () => {
  render(<Panel view={view()} error={null} />);
  fireEvent.change(box(), { target: { value: "  What is on today?  " } });
  fireEvent.submit(box().closest("form")!);
  expect(window.location.hash).toBe("#/ask");
  expect(takeQueued()).toEqual({ question: "What is on today?", spoken: false });
  expect(takeQueued()).toBeNull();
});

test("a printable key on the main panel goes into the box", () => {
  render(<Panel view={view()} error={null} />);
  expect(fireEvent.keyDown(document.body, { key: "d" })).toBe(false); // default prevented
  expect(document.activeElement).toBe(box());
  expect(box().value).toBe("d");
  fireEvent.keyDown(document.body, { key: "N", shiftKey: true }); // body is the target again: the box kept no keys of its own
  expect(box().value).toBe("dN");
  expect(box().selectionStart).toBe(2);
});

test("a key typed in the box itself, or in another field, is left alone", () => {
  render(<><Panel view={view()} error={null} /><input aria-label="other" /></>);
  expect(fireEvent.keyDown(box(), { key: "a" })).toBe(true);
  expect(fireEvent.keyDown(screen.getByLabelText("other"), { key: "a" })).toBe(true);
  expect(box().value).toBe("");
});

test("Space, Return, Escape, Tab and arrow keys keep their jobs", () => {
  render(<Panel view={view()} error={null} />);
  const open = screen.getByRole("button", { name: "Open" });
  for (const key of [" ", "Enter", "Escape", "Tab", "ArrowDown", "ArrowLeft"]) {
    expect(fireEvent.keyDown(open, { key })).toBe(true);
    expect(document.activeElement).toBe(open);
  }
  expect(box().value).toBe("");
});

test("a key with Command, Control or Option does not go into the box", () => {
  render(<Panel view={view()} error={null} />);
  for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
    expect(fireEvent.keyDown(document.body, { key: "c", ...mod })).toBe(true);
  }
  expect(box().value).toBe("");
  expect(document.activeElement).not.toBe(box());
});

test("an input method composing text does not go into the box", () => {
  render(<Panel view={view()} error={null} />);
  fireEvent.keyDown(document.body, { key: "k", isComposing: true });
  expect(box().value).toBe("");
});

test("an inert box submits nothing", () => {
  render(<AskBox placeholder="Ask" onAsk={onAsk} inert />);
  expect(screen.getByRole("textbox").getAttribute("aria-disabled")).toBe("true");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
  fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  expect(onAsk).not.toHaveBeenCalled();
});
