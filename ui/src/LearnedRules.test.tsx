import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Settings as SettingsDto } from "./types";

vi.mock("./api", async (real) => ({
  ...(await real<typeof import("./api")>()),
  api: { settings: vi.fn(), mailboxes: vi.fn(), writing: vi.fn(), learnedRules: vi.fn(), removeRule: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { voices: vi.fn(async () => []), voiceStatus: vi.fn(async () => ({ registered: false, problem: null })) } }));
import { api } from "./api";
import { Settings } from "./Settings";

const RULES = [{ id: 1, rule: "Mail from a printer is not for me." }, { id: 2, rule: "Invoices from Atlas need me." }];
const section = () => screen.getByRole("heading", { level: 2, name: "Rules I learned" }).closest("section")!;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.clearAllMocks();
  vi.mocked(api.settings).mockResolvedValue({ areas: [], priorities: "", voice: "sabine" } as unknown as SettingsDto);
  vi.mocked(api.mailboxes).mockResolvedValue([]);
  vi.mocked(api.writing).mockResolvedValue([]);
  vi.mocked(api.learnedRules).mockResolvedValue(RULES);
  vi.mocked(api.removeRule).mockResolvedValue();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("Settings lists the accepted rules after What matters now", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByText("Mail from a printer is not for me.");
  const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(titles).toHaveLength(12);
  expect(titles.indexOf("Rules I learned")).toBe(titles.indexOf("What matters now") + 1);
  expect(within(section()).getByText("Invoices from Atlas need me.")).toBeTruthy();
});

test("Remove takes a rule off", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByText("Mail from a printer is not for me.");
  fireEvent.click(within(section()).getByRole("button", { name: "Remove Mail from a printer is not for me." }));
  await waitFor(() => expect(screen.queryByText("Mail from a printer is not for me.")).toBeNull());
  expect(api.removeRule).toHaveBeenCalledWith(1);
  expect(screen.getByText("Invoices from Atlas need me.")).toBeTruthy();
});

test("with no rules it says when they come", async () => {
  vi.mocked(api.learnedRules).mockResolvedValue([]);
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Rules I learned" });
  expect(await within(section()).findByText("None yet. I suggest rules with the Sunday evening brief.")).toBeTruthy();
});

test("a failed removal shows the sentence", async () => {
  vi.mocked(api.removeRule).mockRejectedValue(new Error("I could not find that rule."));
  render(<Settings onBack={() => {}} />);
  await screen.findByText("Invoices from Atlas need me.");
  fireEvent.click(screen.getByRole("button", { name: "Remove Invoices from Atlas need me." }));
  expect(await within(section()).findByText("I could not find that rule.")).toBeTruthy();
  expect(screen.getByText("Invoices from Atlas need me.")).toBeTruthy();
});

test("a failed load shows its sentence", async () => {
  vi.mocked(api.learnedRules).mockRejectedValue(new Error("The core did not answer."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Rules I learned" });
  expect(await within(section()).findByText("The core did not answer.")).toBeTruthy();
  expect(within(section()).queryByText(/None yet/)).toBeNull();
});
