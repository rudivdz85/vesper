import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ItemDto, ReviewDto, ViewDto } from "./types";

vi.mock("./api", () => ({
  messageOf: (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again."),
  api: { answerRule: vi.fn(), act: vi.fn(), settings: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { closePanel: vi.fn(), openExternal: vi.fn(), voices: vi.fn(async () => []) } }));
vi.mock("./motion", async (real) => ({ ...(await real<typeof import("./motion")>()), enter: vi.fn(), exit: vi.fn(async () => {}) }));
import { api } from "./api";
import { enter, exit } from "./motion";
import { Panel } from "./Panel";
import { Review } from "./Review";

const QUESTION = "Mail from newsletters@example.test can wait?";
const EVIDENCE = "You ignored 4 of these. Tested on 60 past mails: fixes 4, breaks none.";
const review: ReviewDto = {
  lines: ["Mistakes: 6 in 120 mails: 4 shown that did not need you, 2 hidden that did."],
  suggestions: [
    { id: 7, question: QUESTION, evidence: EVIDENCE },
    { id: 8, question: "Invoices from Atlas need you today?", evidence: "You marked 2 of these as needing you. Tested on 60 past mails: fixes 2, breaks none." },
  ],
};
const at = (h: number, m: number) => new Date(2026, 11, 20, h, m).toISOString();
const mail = (id: string): ItemDto => ({
  id, kind: "mail", area: "Harbour", title: `Supplier queries invoice ${id}`, from: "Supplier", fromAddress: "supplier@example.test",
  line: "They need an answer before 12:00.", urgency: "today", unsorted: false,
});
const view = (over: Partial<ViewDto> = {}): ViewDto => ({
  now: at(19, 5), alerts: [], summary: null, first: mail("m0"), today: [], needsYou: [mail("m1")], handledCount: 41, canWaitCount: 17,
  sources: [], iconState: "needs_you", review: null, ...over,
});
const status = () => screen.getByRole("status");
const yes = () => screen.getAllByRole("button", { name: "Yes" })[0]!;
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("the review shows its lines and each suggestion with Yes and No", () => {
  render(<Review review={review} />);
  expect(screen.getByRole("heading", { name: "What I learned this week" })).toBeTruthy();
  expect(screen.getByText(review.lines[0]!)).toBeTruthy();
  expect(screen.getByText(EVIDENCE)).toBeTruthy();
  // Each Yes and No is described by its own question, so the two Yes buttons can be told apart.
  expect(screen.getByRole("button", { name: "Yes", description: QUESTION })).toBeTruthy();
  expect(screen.getByRole("button", { name: "No", description: QUESTION })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Yes" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "No" })).toHaveLength(2);
  expect(status().textContent).toBe("");
});

test('Yes sends yes and says "Added. You can remove it in Settings."', async () => {
  let answer!: (v: { ok: true }) => void;
  vi.mocked(api.answerRule).mockReturnValue(new Promise((r) => { answer = r; }));
  render(<Review review={review} />);
  fireEvent.click(yes());
  expect(yes().getAttribute("aria-disabled")).toBe("true"); // inert while sent
  fireEvent.click(yes());
  expect(api.answerRule).toHaveBeenCalledTimes(1);
  expect(api.answerRule).toHaveBeenCalledWith(7, "yes");
  await act(async () => answer({ ok: true }));
  expect(status().textContent).toBe("Added. You can remove it in Settings.");
  expect(exit).toHaveBeenCalledWith(screen.getByText(QUESTION).closest("li"));
  fireEvent.click(yes()); // answered: stays inert until the reload takes it away
  expect(api.answerRule).toHaveBeenCalledTimes(1);
});

test('No says "I will not suggest it again."', async () => {
  vi.mocked(api.answerRule).mockResolvedValue({ ok: true });
  render(<Review review={review} />);
  fireEvent.click(screen.getByRole("button", { name: "No", description: QUESTION }));
  await waitFor(() => expect(status().textContent).toBe("I will not suggest it again."));
  expect(api.answerRule).toHaveBeenCalledWith(7, "no");
});

test("a refused answer shows the core's sentence", async () => {
  vi.mocked(api.answerRule).mockResolvedValue({ error: "This suggestion is no longer open." });
  render(<Review review={review} />);
  fireEvent.click(yes());
  await waitFor(() => expect(status().textContent).toBe("This suggestion is no longer open."));
  expect(exit).not.toHaveBeenCalled();
  expect(yes().getAttribute("aria-disabled")).toBeNull();
});

test("the panel shows no review section when review is null", () => {
  render(<Panel view={view()} error={null} />);
  expect(screen.queryByRole("heading", { name: "What I learned this week" })).toBeNull();
  cleanup();
  render(<Panel view={view({ review })} error={null} />);
  const label = screen.getByRole("heading", { name: "What I learned this week" });
  expect(before(screen.getByRole("heading", { name: "Needs you · 1" }), label)).toBe(true);
  expect(before(label, screen.getByRole("button", { name: "Handled · 41" }))).toBe(true);
});

test("Yes and No are not filled buttons and First keeps focus when the panel opens", () => {
  render(<Panel view={view({ review })} error={null} />);
  for (const b of [...screen.getAllByRole("button", { name: "Yes" }), ...screen.getAllByRole("button", { name: "No" })]) {
    expect(b.className).toBe("btn");
  }
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
});

test("the review enters when it arrives while the panel is open, not on first load", () => {
  const { rerender } = render(<Panel view={view({ review })} error={null} />);
  expect(enter).not.toHaveBeenCalled();
  rerender(<Panel view={view()} error={null} />);
  rerender(<Panel view={view({ review })} error={null} />);
  expect(enter).toHaveBeenCalledWith(screen.getByRole("heading", { name: "What I learned this week" }).parentElement);
});

test("the sentence stays when the last answer empties the review", async () => {
  vi.mocked(api.answerRule).mockResolvedValue({ ok: true });
  const last = { ...review, suggestions: review.suggestions.slice(0, 1) };
  const { rerender } = render(<Panel view={view({ review: last })} error={null} />);
  fireEvent.click(yes());
  const said = () => screen.getAllByRole("status").map((s) => s.textContent);
  await waitFor(() => expect(said()).toContain("Added. You can remove it in Settings."));
  rerender(<Panel view={view()} error={null} />); // the core's reload: no open suggestion and the review over 12 h old
  expect(screen.queryByRole("heading", { name: "What I learned this week" })).toBeNull();
  expect(said()).toContain("Added. You can remove it in Settings.");
});

test("after an answer focus moves to the next open Yes, else the one before, else stays", async () => {
  vi.mocked(api.answerRule).mockResolvedValue({ ok: true });
  render(<Review review={review} />);
  const yesses = screen.getAllByRole("button", { name: "Yes" });
  const focus = vi.spyOn(yesses[1]!, "focus");
  fireEvent.click(yesses[0]!);
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(document.activeElement).toBe(yesses[1]);
  yesses[0]!.focus();
  const first = vi.spyOn(yesses[0]!, "focus");
  fireEvent.click(yesses[1]!); // the last one: the one before is answered, so nothing is open
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(2));
  expect(first).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(yesses[0]);
});

test("answering the last suggestion focuses the one before it", async () => {
  vi.mocked(api.answerRule).mockResolvedValue({ ok: true });
  render(<Review review={review} />);
  const yesses = screen.getAllByRole("button", { name: "Yes" });
  const first = vi.spyOn(yesses[0]!, "focus");
  fireEvent.click(yesses[1]!);
  await waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
  expect(first).toHaveBeenCalledWith({ preventScroll: true });
});
