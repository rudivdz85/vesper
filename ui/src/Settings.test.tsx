import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Mailbox, Settings as SettingsDto, Writing } from "./types";

vi.mock("./api", async (real) => ({
  ...(await real<typeof import("./api")>()),
  api: { settings: vi.fn(), saveSettings: vi.fn(), mailboxes: vi.fn(), addMailbox: vi.fn(), removeMailbox: vi.fn(), startSignIn: vi.fn(), signInResult: vi.fn(), completeSetup: vi.fn(), linkApp: vi.fn(), writing: vi.fn(), saveRules: vi.fn(), learnedRules: vi.fn() },
}));
vi.mock("./bridge", () => ({ bridge: { saveSecret: vi.fn(), deleteSecret: vi.fn(), openExternal: vi.fn(), voices: vi.fn(), voiceStatus: vi.fn(), recordVoiceSample: vi.fn(), saveVoice: vi.fn(), removeVoice: vi.fn() } }));
import { api } from "./api";
import { bridge } from "./bridge";
import { drafts } from "./Form";
import { Settings } from "./Settings";

const settings = (over: Partial<SettingsDto> = {}): SettingsDto => ({
  morningBrief: "07:00", eveningBrief: "18:00", interruptFrom: "09:00", interruptUntil: "19:00",
  interruptsPerDay: 4, spendCapZar: 1500, usdToZar: 16.6, quietStartDays: 3, mailFetchMinutes: 5,
  retentionDays: 90, firstReadDays: 7, firstReadMax: 200, areas: ["Harbour", "Atlas"], priorities: "Atlas ships first.",
  setupCompletedAt: null, todohdUrl: "", truthUrl: "", dynastyUrl: "", googleClientId: "", microsoftClientId: "",
  voice: "sabine", speakAnswers: true, speakNotifications: true, listenForWakePhrase: false, ...over,
});
const mailbox = (id: string, over: Partial<Mailbox> = {}): Mailbox => ({
  id, address: `${id}@example.test`, label: "Harbour desk", area: "Harbour", kind: "password", host: "imap.example.test", port: 993,
  added_at: 1, cursor_uid: null, uid_validity: null, ...over,
});
const writing = (id: string, over: Partial<Writing> = {}): Writing => ({ mailboxId: id, label: "Harbour desk", note: null, noteAt: null, rules: "", enoughMail: true, ...over });
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};
// Everything the page holds: its markup, and the values typed into fields, which the markup never shows.
const inPage = () => document.documentElement.outerHTML + [...document.querySelectorAll("input, textarea")].map((e) => (e as HTMLInputElement).value).join("\n");
const section = (name: string) => screen.getByRole("heading", { level: 2, name }).closest("section")!;
// A field by its label, inside one section when two sections use the same label.
const field = (name: string, inSection = "") => (inSection ? within(section(inSection)) : screen).getByLabelText(name) as HTMLInputElement;
const type = (name: string, value: string, inSection = "") => fireEvent.change(field(name, inSection), { target: { value } });

const fillMailbox = () => {
  type("Address", "desk@example.test", "Mailboxes");
  type("Label", "Harbour desk");
  type("Area", "Harbour");
  type("Server", "imap.example.test");
  type("Password", "pw-made-up");
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true })); // Reduce Motion on: jsdom cannot animate
  vi.clearAllMocks();
  drafts.clear(); // unsaved text lives for the whole app, so each test starts without any
  vi.mocked(api.settings).mockResolvedValue(settings());
  vi.mocked(api.mailboxes).mockResolvedValue([]);
  vi.mocked(api.writing).mockResolvedValue([]);
  vi.mocked(api.learnedRules).mockResolvedValue([]);
  vi.mocked(api.saveRules).mockResolvedValue();
  vi.mocked(api.saveSettings).mockImplementation(async (patch) => settings(patch));
  vi.mocked(api.removeMailbox).mockResolvedValue();
  vi.mocked(bridge.saveSecret).mockResolvedValue();
  vi.mocked(bridge.deleteSecret).mockResolvedValue();
  vi.mocked(bridge.voices).mockResolvedValue([]);
  vi.mocked(bridge.voiceStatus).mockResolvedValue({ registered: false, problem: null });
  vi.mocked(bridge.recordVoiceSample).mockResolvedValue();
  vi.mocked(bridge.saveVoice).mockResolvedValue();
  vi.mocked(bridge.removeVoice).mockResolvedValue();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

test("voiceSectionAfterDynasty", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent))
    .toEqual(["AI key", "Mailboxes", "Areas", "What matters now", "Rules I learned", "How you write", "Times", "TodoHD", "Truth", "Dynasty", "Voice", "Setup"]);
});

test("the password goes to the bridge and never to the API", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  expect(field("Port").value).toBe("993");
  fillMailbox();
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));

  await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", "pw-made-up"));
  expect(api.addMailbox).toHaveBeenCalledWith({
    address: "desk@example.test", label: "Harbour desk", area: "Harbour", kind: "password", host: "imap.example.test", port: 993,
  });
  expect(vi.mocked(api.addMailbox).mock.calls[0]![0]).not.toHaveProperty("password");
  expect(JSON.stringify(vi.mocked(api.addMailbox).mock.calls)).not.toContain("pw-made-up");
  expect(vi.mocked(api.addMailbox).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(bridge.saveSecret).mock.invocationCallOrder[0]!);
  expect(await within(section("Mailboxes")).findByText("m1@example.test")).toBeTruthy();
});

test("a bad time is refused in plain words", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Times" });
  type("Morning brief", "7am");
  fireEvent.click(screen.getByRole("button", { name: "Save times" }));
  expect(await within(section("Times")).findByText("Use 24-hour time, like 07:00.")).toBeTruthy();
  expect(api.saveSettings).not.toHaveBeenCalled();
});

test.each(["Morning brief", "Evening brief", "Interruptions allowed from", "Interruptions allowed until"])(
  "a bad %s is refused, nothing is saved, and the sentence goes once the form is edited", async (label) => {
    render(<Settings onBack={() => {}} />);
    await screen.findByRole("heading", { level: 2, name: "Times" });
    type(label, "24:00");
    fireEvent.click(screen.getByRole("button", { name: "Save times" }));
    expect(await within(section("Times")).findByText("Use 24-hour time, like 07:00.")).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(within(section("Times")).queryByText("Saved.")).toBeNull();

    type(label, "07:00");
    expect(within(section("Times")).queryByText("Use 24-hour time, like 07:00.")).toBeNull();
  });

test("good times and the daily cap are saved together", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Times" });
  type("Morning brief", "06:30");
  type("Interruptions per day", "2");
  fireEvent.click(screen.getByRole("button", { name: "Save times" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({
    morningBrief: "06:30", eveningBrief: "18:00", interruptFrom: "09:00", interruptUntil: "19:00", interruptsPerDay: 2,
  }));
});

test("the AI key is not shown again after saving", async () => {
  const save = deferred();
  vi.mocked(bridge.saveSecret).mockReturnValue(save.promise);
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Key", "test-key-made-up");
  const button = screen.getByRole("button", { name: "Save key" });
  fireEvent.click(button);
  expect(bridge.saveSecret).toHaveBeenCalledWith("anthropic", "test-key-made-up");
  expect(button.getAttribute("aria-disabled")).toBe("true"); // in flight
  fireEvent.click(button);
  expect(bridge.saveSecret).toHaveBeenCalledTimes(1);

  save.resolve();
  await waitFor(() => expect(field("Key").value).toBe(""));
  expect(button.getAttribute("aria-disabled")).toBeNull();
  expect(field("Key").value).toBe("");
  expect(inPage()).not.toContain("test-key-made-up");
  expect(api.saveSettings).not.toHaveBeenCalled();
});

test("a key the bridge refuses stays in its field and the sentence shows beside it", async () => {
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Key", "test-key-made-up");
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  expect(await within(section("AI key")).findByText("I could not save this. Nothing was changed.")).toBeTruthy();
  expect(field("Key").value).toBe("test-key-made-up");
});

test("no secret value is left in the page after saving", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "TodoHD" });
  type("Token", "token-made-up");
  fireEvent.click(screen.getByRole("button", { name: "Save token" }));
  await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith("todohd", "token-made-up"));
  await waitFor(() => expect(field("Token").value).toBe(""));
  expect(api.saveSettings).not.toHaveBeenCalled(); // the token never goes with the settings

  fillMailbox();
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
  await waitFor(() => expect(field("Password").value).toBe(""));
  expect(field("Token").value).toBe("");
  const page = inPage();
  for (const secret of ["token-made-up", "pw-made-up"]) {
    expect(page).not.toContain(secret);
    expect([...drafts.values()]).not.toContain(secret);
  }
  for (const f of ["Key", "Password", "Token"]) {
    expect(field(f).type).toBe("password");
    expect(field(f).getAttribute("autocomplete")).toBe("off");
  }
});

test("a blank AI key or token is refused by the field; a padded one is trimmed", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "TodoHD" });
  for (const [label, button, key, inSection] of [["Key", "Save key", "anthropic", "AI key"], ["Token", "Save token", "todohd", "TodoHD"]] as const) {
    type(label, "   ");
    fireEvent.click(screen.getByRole("button", { name: button }));
    await Promise.resolve();
    expect(bridge.saveSecret).not.toHaveBeenCalled();
    expect(within(section(inSection)).queryByText("Saved.")).toBeNull();

    type(label, "  made-up-value  ");
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith(key, "made-up-value"));
    vi.mocked(bridge.saveSecret).mockClear();
  }
});

test("an empty mailbox password is refused; a padded one is sent as typed", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  fillMailbox();
  type("Password", "");
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
  await Promise.resolve();
  expect(api.addMailbox).not.toHaveBeenCalled();

  type("Password", " pw made up ");
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
  await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", " pw made up "));
});

test("the mailbox is removed again when its password cannot be saved", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("The Keychain refused this. It works until Vesper restarts, then the old value returns."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  fillMailbox();
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));

  expect(await within(section("Mailboxes")).findByText(/^The Keychain refused this\./)).toBeTruthy();
  expect(api.removeMailbox).toHaveBeenCalledWith("m1");
  expect(screen.queryByText("m1@example.test")).toBeNull();
});

test("when the password and then the removal both fail, the row stays and says so", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  vi.mocked(api.removeMailbox).mockRejectedValue(new Error("I could not reach the Vesper core."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  fillMailbox();
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));

  expect(await within(section("Mailboxes")).findByText("I added the mailbox but could not save its password. Remove it and add it again.")).toBeTruthy();
  expect(screen.queryByText("I could not save this. Nothing was changed.")).toBeNull();
  expect(screen.getByText("m1@example.test")).toBeTruthy();
  expect(within(section("Mailboxes")).queryByText("Saved.")).toBeNull();
});

const QUESTION = "This removes the mailbox and its mail from Vesper. Nothing changes in the mailbox itself.";
const mailboxRow = async (address: string) => (await screen.findByText(address)).closest("li")!;

test("removing a mailbox asks first; Keep calls nothing", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1"), mailbox("m2", { area: "Atlas", label: "Atlas office" })]);
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  fireEvent.click(within(row).getByRole("button", { name: "Remove m1@example.test" }));

  expect(within(row).getByText(QUESTION)).toBeTruthy();
  const keep = within(row).getByRole("button", { name: "Keep" });
  expect(document.activeElement).toBe(keep);
  const described = (b: HTMLElement) => document.getElementById(b.getAttribute("aria-describedby") ?? "")?.textContent;
  expect(described(keep)).toBe(QUESTION);
  expect(described(within(row).getByRole("button", { name: "Remove" }))).toBe(QUESTION);
  fireEvent.click(keep);
  expect(within(row).queryByText(QUESTION)).toBeNull();
  expect(document.activeElement).toBe(within(row).getByRole("button", { name: "Remove m1@example.test" }));
  expect(bridge.deleteSecret).not.toHaveBeenCalled();
  expect(api.removeMailbox).not.toHaveBeenCalled();
});

test("two mailboxes with the same address are told apart", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1", { address: "desk@example.test" }), mailbox("m2", { address: "desk@example.test", area: "Atlas" })]);
  render(<Settings onBack={() => {}} />);
  const [first, second] = (await screen.findAllByText("desk@example.test")).map((t) => t.closest("li")!);
  fireEvent.click(within(first!).getByRole("button", { name: "Remove desk@example.test" }));
  expect(screen.getAllByText(QUESTION)).toHaveLength(1);
  expect(within(second!).queryByText(QUESTION)).toBeNull();
  fireEvent.click(within(first!).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.getAllByText("desk@example.test")).toHaveLength(1));
  expect(api.removeMailbox).toHaveBeenCalledTimes(1);
  expect(api.removeMailbox).toHaveBeenCalledWith("m1");
  expect(within(second!).getByText("Atlas")).toBeTruthy();
});

test("Escape while the question shows answers Keep and does not leave Settings", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1")]);
  const leave = vi.fn();
  render(<Settings onBack={() => {}} />);
  window.addEventListener("keydown", leave); // where App's Escape handler listens
  try {
    const row = await mailboxRow("m1@example.test");
    fireEvent.click(within(row).getByRole("button", { name: "Remove m1@example.test" }));
    fireEvent.keyDown(within(row).getByRole("button", { name: "Keep" }), { key: "Escape" });
    expect(within(row).queryByText(QUESTION)).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" }); // with no question showing, Escape leaves as before
    expect(leave).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("keydown", leave);
  }
  expect(api.removeMailbox).not.toHaveBeenCalled();
});

test("removing a mailbox deletes its secret, then the mailbox", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1"), mailbox("m2", { area: "Atlas", label: "Atlas office" })]);
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  fireEvent.click(within(row).getByRole("button", { name: "Remove m1@example.test" }));
  fireEvent.click(within(row).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(api.removeMailbox).toHaveBeenCalledWith("m1"));
  expect(bridge.deleteSecret).toHaveBeenCalledWith("mail:m1");
  expect(vi.mocked(bridge.deleteSecret).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.removeMailbox).mock.invocationCallOrder[0]!);
  await waitFor(() => expect(screen.queryByText("m1@example.test")).toBeNull());
  expect(screen.getByText("m2@example.test")).toBeTruthy();

  const leave = vi.fn(); // the question has gone with the row, so Escape leaves Settings again
  window.addEventListener("keydown", leave);
  fireEvent.keyDown(document.body, { key: "Escape" });
  window.removeEventListener("keydown", leave);
  expect(leave).toHaveBeenCalledTimes(1);
});

test("when its secret cannot be deleted, the mailbox stays and the sentence shows", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1")]);
  vi.mocked(bridge.deleteSecret).mockRejectedValue(new Error("I could not remove this from the Keychain. Nothing was changed."));
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  fireEvent.click(within(row).getByRole("button", { name: "Remove m1@example.test" }));
  fireEvent.click(within(row).getByRole("button", { name: "Remove" }));

  expect(await within(section("Mailboxes")).findByText("I could not remove this from the Keychain. Nothing was changed.")).toBeTruthy();
  expect(api.removeMailbox).not.toHaveBeenCalled();
  expect(screen.getByText("m1@example.test")).toBeTruthy();
});

test("a saved settings form says Saved. until it is edited again", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Times" });
  expect(within(section("Times")).getByRole("status").textContent).toBe("");
  type("Evening brief", "18:30");
  fireEvent.click(screen.getByRole("button", { name: "Save times" }));
  await waitFor(() => expect(within(section("Times")).getByRole("status").textContent).toBe("Saved."));
  expect(within(section("AI key")).queryByText("Saved.")).toBeNull(); // only beside the form that saved

  type("Evening brief", "18:45");
  expect(within(section("Times")).queryByText("Saved.")).toBeNull();
});

test("a saved secret says Saved. and a failed save does not", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "TodoHD" });
  type("Token", "token-made-up");
  fireEvent.click(screen.getByRole("button", { name: "Save token" }));
  expect(await within(section("TodoHD")).findByText("Saved.")).toBeTruthy();

  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  type("Key", "test-key-made-up");
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  expect(await within(section("AI key")).findByText("I could not save this. Nothing was changed.")).toBeTruthy();
  expect(within(section("AI key")).queryByText("Saved.")).toBeNull();
});

test("an edit made while a save is in flight does not hide that save's failure", async () => {
  let fail!: (e: Error) => void;
  vi.mocked(api.saveSettings).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Monthly AI spend cap", "900");
  fireEvent.click(screen.getByRole("button", { name: "Save cap" }));
  type("Monthly AI spend cap", "950"); // typed while the request runs
  await act(async () => fail(new Error("I could not reach the Vesper core.")));
  expect(within(section("AI key")).getByText("I could not reach the Vesper core.")).toBeTruthy();
  type("Monthly AI spend cap", "960"); // an edit after the outcome still hides it
  expect(within(section("AI key")).queryByText("I could not reach the Vesper core.")).toBeNull();
});

test("an edit made while a save is in flight is not reported as saved and stays a draft", async () => {
  const answer = deferred();
  vi.mocked(api.saveSettings).mockReturnValue(answer.promise.then(() => settings({ spendCapZar: 900 })));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Monthly AI spend cap", "900");
  fireEvent.click(screen.getByRole("button", { name: "Save cap" }));
  type("Monthly AI spend cap", "950"); // typed while 900 is being saved
  await act(async () => answer.resolve());

  expect(api.saveSettings).toHaveBeenCalledWith({ spendCapZar: 900 });
  expect(within(section("AI key")).queryByText("Saved.")).toBeNull();
  expect(field("Monthly AI spend cap").value).toBe("950");
  expect(drafts.get("cap")).toBe("950"); // still there when Settings opens again
});

test("a second submit refused while the first save runs does not stop an edit from being noticed", async () => {
  const answer = deferred();
  vi.mocked(api.saveSettings).mockReturnValue(answer.promise.then(() => settings({ spendCapZar: 900 })));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Monthly AI spend cap", "900");
  const button = screen.getByRole("button", { name: "Save cap" });
  fireEvent.click(button);
  fireEvent.click(button); // refused: a save is running
  fireEvent.submit(button.closest("form")!); // Return, refused too
  type("Monthly AI spend cap", "950");
  await act(async () => answer.resolve());

  expect(api.saveSettings).toHaveBeenCalledTimes(1);
  expect(within(section("AI key")).queryByText("Saved.")).toBeNull();
  expect(field("Monthly AI spend cap").value).toBe("950");
  expect(drafts.get("cap")).toBe("950");
});

test("a secret typed while the previous one is being saved is not wiped, not sent and not reported as saved", async () => {
  const save = deferred();
  vi.mocked(bridge.saveSecret).mockReturnValue(save.promise);
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "AI key" });
  type("Key", "test-key-made-up");
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  type("Key", "newer-key-made-up"); // typed while the bridge saves the first
  await act(async () => save.resolve());

  expect(bridge.saveSecret).toHaveBeenCalledTimes(1);
  expect(bridge.saveSecret).toHaveBeenCalledWith("anthropic", "test-key-made-up");
  expect(field("Key").value).toBe("newer-key-made-up");
  expect(within(section("AI key")).queryByText("Saved.")).toBeNull();
  expect([...drafts.values()]).not.toContain("newer-key-made-up");
});

test("a mailbox label or server of only spaces is refused by the field", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1"));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  for (const label of ["Label", "Server"]) {
    fillMailbox();
    type(label, "   ");
    fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
    await Promise.resolve();
    expect(api.addMailbox).not.toHaveBeenCalled();
  }
});

// Sign-in. The running sign-in outlives the form, so every test here drives its flow to an end.
const WAITING = "Waiting for you to sign in in your browser.";
const URL_ = "https://login.example.test/authorize?state=f1";
const TOKEN = "refresh-made-up";
const tick = (ms = 2000) => act(() => vi.advanceTimersByTimeAsync(ms));
// waitFor and findBy hang under a fake setTimeout (Testing Library waits on one), so these tests settle promises this way.
const flush = () => tick(0);
// The two kinds each have a "Client id"; the one for the kind not chosen is hidden.
const shown = (label: string) => screen.getAllByLabelText(label).find((e) => !e.closest("[hidden]")) as HTMLInputElement;
const choose = (kind: string) => fireEvent.change(screen.getByLabelText("Kind"), { target: { value: kind } });
const startSignIn = async (kind: "microsoft" | "google", clientId = "cid") => {
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); // the polling; waitFor keeps its own interval
  choose(kind);
  type("Address", "desk@example.test", "Mailboxes");
  type("Label", "Harbour desk");
  type("Area", "Harbour");
  fireEvent.change(shown("Client id"), { target: { value: ` ${clientId} ` } });
};
const add = () => fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
const order = (...fns: unknown[]) => fns.map((f) => (f as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
const signedIn = mailbox("m1", { kind: "microsoft", host: null, port: null });

beforeEach(() => {
  vi.mocked(api.startSignIn).mockResolvedValue({ flowId: "f1", url: URL_ });
  vi.mocked(api.signInResult).mockResolvedValue({ status: "pending" });
});

test("Google and Microsoft sign-in are offered and ask only for what they need", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ microsoftClientId: "ms-cid", googleClientId: "g-cid" }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  const options = within(screen.getByLabelText("Kind")).getAllByRole("option") as HTMLOptionElement[];
  expect(options.map((o) => [o.textContent, o.disabled])).toEqual([
    ["Address and password", false], ["Google sign-in", false], ["Microsoft sign-in", false],
  ]);
  expect(screen.queryByText(/Arrives in a later step/)).toBeNull();
  const hidden = (label: string) => screen.getAllByLabelText(label).every((e) => e.closest("[hidden]"));

  choose("microsoft");
  expect(["Server", "Port", "Password", "Client secret"].every(hidden)).toBe(true);
  expect(shown("Client id").value).toBe("ms-cid");
  choose("google");
  expect(["Server", "Port", "Password"].every(hidden)).toBe(true);
  expect(shown("Client id").value).toBe("g-cid");
  expect(shown("Client secret").type).toBe("password");
  expect(shown("Client secret").value).toBe("");
  choose("password");
  expect(hidden("Client id")).toBe(true);
  expect(shown("Server")).toBeTruthy();
});

test("Microsoft sign-in: saves a changed client id, starts, opens the browser, waits, adds the mailbox, stores its token", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ microsoftClientId: "old-cid" }));
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  vi.mocked(api.addMailbox).mockResolvedValue(signedIn);
  render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();

  await flush();
  expect(bridge.openExternal).toHaveBeenCalledWith(URL_);
  expect(api.saveSettings).toHaveBeenCalledWith({ microsoftClientId: "cid" });
  expect(api.startSignIn).toHaveBeenCalledWith("microsoft", "desk@example.test");
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe(WAITING);
  expect(api.signInResult).not.toHaveBeenCalled();

  await tick();
  expect(api.signInResult).toHaveBeenCalledWith("f1");
  expect(api.addMailbox).not.toHaveBeenCalled();
  await tick();
  await flush();
  expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", TOKEN);
  expect(api.signInResult).toHaveBeenCalledTimes(2);
  expect(api.addMailbox).toHaveBeenCalledWith({ address: "desk@example.test", label: "Harbour desk", area: "Harbour", kind: "microsoft", host: null, port: null });
  const o = order(api.saveSettings, api.startSignIn, bridge.openExternal, api.signInResult, api.addMailbox, bridge.saveSecret);
  expect(o).toEqual([...o].sort((a, b) => a! - b!));
  expect(bridge.saveSecret).toHaveBeenCalledTimes(1);

  await flush();
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("Saved.");
  expect(within(section("Mailboxes")).getByText("m1@example.test")).toBeTruthy();
  // The token went only to the bridge: not to the API, the page, the draft store or a URL.
  expect(JSON.stringify([vi.mocked(api.addMailbox).mock.calls, vi.mocked(api.saveSettings).mock.calls])).not.toContain(TOKEN);
  expect(inPage()).not.toContain(TOKEN);
  expect([...drafts.values()].join("\n")).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  expect(document.body.innerHTML).not.toContain(URL_);
  await tick(10_000);
  expect(api.signInResult).toHaveBeenCalledTimes(2); // polling has stopped
});

test("Google sign-in sends the client secret only to the bridge, trimmed, and keeps an unchanged client id as it is", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ googleClientId: "cid" }));
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  vi.mocked(api.addMailbox).mockResolvedValue({ ...signedIn, kind: "google" });
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  fireEvent.change(shown("Client secret"), { target: { value: " secret-made-up " } });
  add();

  await flush();
  expect(bridge.openExternal).toHaveBeenCalledWith(URL_);
  expect(bridge.saveSecret).toHaveBeenCalledWith("google_client_secret", "secret-made-up");
  const [secret, start] = order(bridge.saveSecret, api.startSignIn);
  expect(secret).toBeLessThan(start!);
  expect(api.saveSettings).not.toHaveBeenCalled();
  expect(api.startSignIn).toHaveBeenCalledWith("google", "desk@example.test");
  await tick();
  await flush();
  expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", TOKEN);
  expect(api.addMailbox).toHaveBeenCalledWith({ address: "desk@example.test", label: "Harbour desk", area: "Harbour", kind: "google", host: null, port: null });
  await flush();
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("Saved.");
  expect(JSON.stringify([vi.mocked(api.startSignIn).mock.calls, vi.mocked(api.addMailbox).mock.calls])).not.toContain("secret-made-up");
  expect(field("Client secret").value).toBe(""); // the form is back on the password kind, so this field is hidden
  expect(inPage()).not.toContain("secret-made-up");
  expect([...drafts.values()].join("\n")).not.toContain("secret-made-up");
});

test("a failed sign-in shows its sentence and adds nothing; an empty client secret means the stored one", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ googleClientId: "cid" }));
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  await tick();

  await flush();
  expect(within(section("Mailboxes")).getByText("Sign-in was cancelled or refused. Try again.")).toBeTruthy();
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("");
  expect(api.addMailbox).not.toHaveBeenCalled();
  expect(bridge.saveSecret).not.toHaveBeenCalled();
  await tick(10_000);
  expect(api.signInResult).toHaveBeenCalledTimes(1);
});

test("the Google client secret field is emptied once the bridge has saved it, even when the start then fails", async () => {
  vi.mocked(api.startSignIn).mockRejectedValue(new Error("I could not reach the Vesper core."));
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  fireEvent.change(shown("Client secret"), { target: { value: "secret-made-up" } });
  add();
  await flush();

  expect(within(section("Mailboxes")).getByText("I could not reach the Vesper core.")).toBeTruthy();
  expect(bridge.saveSecret).toHaveBeenCalledWith("google_client_secret", "secret-made-up");
  expect(shown("Client secret").value).toBe("");
  expect(inPage()).not.toContain("secret-made-up");
});

test("Google with a changed client id and a typed secret saves the id as a setting and the secret to the bridge, then starts", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ googleClientId: "old-cid" }));
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  fireEvent.change(shown("Client secret"), { target: { value: "secret-made-up" } });
  add();
  await flush();

  expect(api.saveSettings).toHaveBeenCalledTimes(1);
  expect(api.saveSettings).toHaveBeenCalledWith({ googleClientId: "cid" });
  expect(bridge.saveSecret).toHaveBeenCalledTimes(1);
  expect(bridge.saveSecret).toHaveBeenCalledWith("google_client_secret", "secret-made-up");
  const [setting, secret, start] = order(api.saveSettings, bridge.saveSecret, api.startSignIn);
  expect(setting).toBeLessThan(secret!);
  expect(secret).toBeLessThan(start!);
  expect(JSON.stringify([vi.mocked(api.saveSettings).mock.calls, vi.mocked(api.startSignIn).mock.calls])).not.toContain("secret-made-up");
  await tick();
  expect(within(section("Mailboxes")).getByText("Sign-in was cancelled or refused. Try again.")).toBeTruthy();
});

test("a refused start shows the core's sentence and opens nothing", async () => {
  vi.mocked(api.startSignIn).mockRejectedValue(new Error("The Google client secret is not stored."));
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  add();
  await flush();
  expect(within(section("Mailboxes")).getByText("The Google client secret is not stored.")).toBeTruthy();
  expect(bridge.openExternal).not.toHaveBeenCalled();
  expect(api.signInResult).not.toHaveBeenCalled();
});

test("a poll that fails stops the polling and shows its sentence", async () => {
  vi.mocked(api.signInResult).mockRejectedValueOnce(new Error("I could not find that sign-in."));
  render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  await tick();
  await flush();
  expect(within(section("Mailboxes")).getByText("I could not find that sign-in.")).toBeTruthy();
  await tick(10_000);
  expect(api.signInResult).toHaveBeenCalledTimes(1);
  expect(api.addMailbox).not.toHaveBeenCalled();
});

test("when the token cannot be saved, the signed-in mailbox is removed again", async () => {
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  vi.mocked(api.addMailbox).mockResolvedValue(signedIn);
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  await tick();

  await flush();
  expect(within(section("Mailboxes")).getByText("I could not save this. Nothing was changed.")).toBeTruthy();
  expect(api.removeMailbox).toHaveBeenCalledWith("m1");
  expect(screen.queryByText("m1@example.test")).toBeNull();
  expect(inPage()).not.toContain(TOKEN);
});

test("when the token and then the removal both fail, the row stays and says so", async () => {
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  vi.mocked(api.addMailbox).mockResolvedValue(signedIn);
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  vi.mocked(api.removeMailbox).mockRejectedValue(new Error("I could not reach the Vesper core."));
  render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  await tick();

  await flush();
  expect(within(section("Mailboxes")).getByText("I added the mailbox but could not save its sign-in. Remove it and add it again.")).toBeTruthy();
  expect(screen.getByText("m1@example.test")).toBeTruthy();
  expect(within(section("Mailboxes")).queryByText("Saved.")).toBeNull();
});

test("only one sign-in runs at a time: the start control is inert while one waits", async () => {
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "failed", error: "Sign-in took longer than 10 minutes. Try again." });
  render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  const button = screen.getByRole("button", { name: "Add mailbox" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  add();
  fireEvent.submit(button.closest("form")!); // Return in a field
  await tick(0);
  expect(api.startSignIn).toHaveBeenCalledTimes(1);

  await tick();
  await tick();
  await flush();
  expect(within(section("Mailboxes")).getByText("Sign-in took longer than 10 minutes. Try again.")).toBeTruthy();
  expect(button.getAttribute("aria-disabled")).toBeNull();
});

test("a sign-in runs on when Settings closes, and Settings shows how it ended when it opens again", async () => {
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  vi.mocked(api.addMailbox).mockResolvedValue(signedIn);
  const first = render(<Settings onBack={() => {}} />);
  await startSignIn("microsoft");
  add();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalled();
  first.unmount(); // Back, Escape or the panel closing while the browser is in front

  await tick();
  const second = render(<Settings onBack={() => {}} />); // opened again while the browser still waits
  await flush();
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe(WAITING);
  expect(screen.getByRole("button", { name: "Add mailbox" }).getAttribute("aria-disabled")).toBe("true");
  expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("microsoft");
  second.unmount();

  await tick();
  await flush();
  expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", TOKEN);
  expect(api.addMailbox).toHaveBeenCalledTimes(1);
  expect(api.signInResult).toHaveBeenCalledTimes(2);

  vi.mocked(api.mailboxes).mockResolvedValue([signedIn]);
  render(<Settings onBack={() => {}} />);
  await flush();
  expect(within(section("Mailboxes")).getByText("m1@example.test")).toBeTruthy();
  await flush();
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("Saved.");
  expect(screen.getByRole("button", { name: "Add mailbox" }).getAttribute("aria-disabled")).toBeNull();
  expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("password");
  expect(inPage()).not.toContain(TOKEN);
  expect([...drafts.values()].join("\n")).not.toContain(TOKEN);
});

test("a blank or already-listed area is refused; a padded one is trimmed", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Areas" });
  type("New area", "   ");
  fireEvent.click(screen.getByRole("button", { name: "Add area" }));
  await Promise.resolve();
  expect(api.saveSettings).not.toHaveBeenCalled();

  type("New area", " Atlas ");
  fireEvent.click(screen.getByRole("button", { name: "Add area" }));
  expect(await within(section("Areas")).findByText("That area is already listed.")).toBeTruthy();
  expect(api.saveSettings).not.toHaveBeenCalled();

  type("New area", "  Studio ");
  fireEvent.click(screen.getByRole("button", { name: "Add area" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ areas: ["Harbour", "Atlas", "Studio"] }));
});

test("areas are added and removed with the settings", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Areas" });
  type("New area", "Studio");
  fireEvent.click(screen.getByRole("button", { name: "Add area" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ areas: ["Harbour", "Atlas", "Studio"] }));
  const atlas = (await within(section("Areas")).findByText("Atlas")).closest("li")!;
  fireEvent.click(within(atlas).getByRole("button", { name: "Remove Atlas" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenLastCalledWith({ areas: ["Harbour", "Studio"] }));
});

test("what matters now, the spend cap and the TodoHD address are saved as settings", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "What matters now" });
  expect(field("What matters now").value).toBe("Atlas ships first.");
  type("What matters now", "Harbour before Atlas.");
  fireEvent.click(within(section("What matters now")).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ priorities: "Harbour before Atlas." }));

  type("Monthly AI spend cap", "900");
  fireEvent.click(screen.getByRole("button", { name: "Save cap" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ spendCapZar: 900 }));

  type("Address", "https://todo.example.test", "TodoHD");
  fireEvent.click(within(section("TodoHD")).getByRole("button", { name: "Save address" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ todohdUrl: "https://todo.example.test" }));
  expect(bridge.saveSecret).not.toHaveBeenCalled();
});

test("TodoHD says whether it is connected, from the view's sources, and follows the view", async () => {
  const src = (over: object) => [{ id: "mail:a", label: "Harbour", lastOkAt: null, failing: false }, { id: "todohd", label: "TodoHD", lastOkAt: new Date(2026, 11, 14, 7, 5).toISOString(), failing: false, ...over }];
  const { rerender } = render(<Settings onBack={() => {}} sources={[{ id: "mail:a", label: "Harbour", lastOkAt: null, failing: false }]} />);
  await screen.findByRole("heading", { level: 2, name: "TodoHD" });
  expect(within(section("TodoHD")).getByText("Not read yet. Vesper reads TodoHD every 5 minutes.")).toBeTruthy();
  rerender(<Settings onBack={() => {}} sources={src({})} />);
  expect(within(section("TodoHD")).getByText("Connected. Last read at 07:05.")).toBeTruthy();
  rerender(<Settings onBack={() => {}} sources={src({ failing: true })} />);
  expect(within(section("TodoHD")).getByText("Not connected. The last read failed.")).toBeTruthy();
  expect(within(section("TodoHD")).queryByText(/Connected\./)).toBeNull();
});

// Truth. The key comes back from the core once and goes only to the bridge.
const KEY = "truth-key-made-up";
const CODE_REFUSED = "Truth did not accept that code. Get a new code in Truth.";
const KEY_NOT_SAVED = "Truth gave me a key, but I could not save it. Get a new code in Truth and link again.";
const link = (code: string, app = "Truth") => {
  type("Link code", code, app);
  fireEvent.click(within(section(app)).getByRole("button", { name: `Link ${app}` }));
};

test("Save address saves truthUrl", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ truthUrl: "https://old.example.test" }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  expect(field("Address", "Truth").value).toBe("https://old.example.test");
  expect(field("Address", "Truth").type).toBe("url");
  type("Address", " https://truth.example.test ", "Truth");
  fireEvent.click(within(section("Truth")).getByRole("button", { name: "Save address" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ truthUrl: "https://truth.example.test" }));
  expect(await within(section("Truth")).findByText("Saved.")).toBeTruthy();
});

test("Truth's Address draft does not appear in TodoHD's Address field", async () => {
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  type("Address", "https://truth.example.test", "Truth");
  first.unmount();

  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  expect(field("Address", "Truth").value).toBe("https://truth.example.test");
  expect(field("Address", "TodoHD").value).toBe("");
});

test(`Link Truth posts the code, saves the key with bridge.saveSecret("truth", key), and shows Linked.`, async () => {
  vi.mocked(api.linkApp).mockResolvedValue({ key: KEY });
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  expect(within(section("Truth")).getByText("In Truth, open Settings, then Link Vesper, and type the code here.")).toBeTruthy();
  link("123456");

  expect((await within(section("Truth")).findByText("Linked.")).getAttribute("role")).toBe("status");
  expect(api.linkApp).toHaveBeenCalledWith("truth", "123456");
  expect(bridge.saveSecret).toHaveBeenCalledWith("truth", KEY);
  const [linked, saved] = order(api.linkApp, bridge.saveSecret);
  expect(linked).toBeLessThan(saved!);
  expect(api.saveSettings).not.toHaveBeenCalled();
  expect(within(section("Truth")).queryByText("Saved.")).toBeNull();
  expect(inPage()).not.toContain(KEY);
  expect([...drafts.values()].join("\n")).not.toContain(KEY);
});

test("a refused code shows CODE_REFUSED", async () => {
  vi.mocked(api.linkApp).mockRejectedValue(new Error(CODE_REFUSED));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  link("123456");

  expect(await within(section("Truth")).findByText(CODE_REFUSED)).toBeTruthy();
  expect(bridge.saveSecret).not.toHaveBeenCalled();
  expect(within(section("Truth")).queryByText("Linked.")).toBeNull();
});

test("a failed save after a good link shows KEY_NOT_SAVED", async () => {
  vi.mocked(api.linkApp).mockResolvedValue({ key: KEY });
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  link("123456");

  expect(await within(section("Truth")).findByText(KEY_NOT_SAVED)).toBeTruthy();
  expect(bridge.saveSecret).toHaveBeenCalledWith("truth", KEY);
  expect(screen.queryByText("I could not save this. Nothing was changed.")).toBeNull();
  expect(within(section("Truth")).queryByText("Linked.")).toBeNull();
  expect(inPage()).not.toContain(KEY);
});

test("the code field takes 6 digits only and is empty after linking", async () => {
  vi.mocked(api.linkApp).mockResolvedValue({ key: KEY });
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Truth" });
  const code = field("Link code", "Truth");
  expect(code.type).toBe("text");
  expect(code.inputMode).toBe("numeric");
  expect(code.getAttribute("autocomplete")).toBe("off");
  expect(document.getElementById(code.getAttribute("aria-describedby") ?? "")?.textContent).toBe("In Truth, open Settings, then Link Vesper, and type the code here.");
  for (const bad of ["", "12345", "1234567", "12a456"]) {
    link(bad);
    await Promise.resolve();
    expect(api.linkApp).not.toHaveBeenCalled();
  }

  link("654321");
  expect((await within(section("Truth")).findByText("Linked.")).getAttribute("role")).toBe("status");
  expect(api.linkApp).toHaveBeenCalledWith("truth", "654321");
  expect(field("Link code", "Truth").value).toBe("");
  expect(drafts.has("truthCode")).toBe(false);
});

// Dynasty: the same section as Truth's, with Dynasty's own address, key and sentences.
const DYNASTY_KEY_NOT_SAVED = "Dynasty gave me a key, but I could not save it. Get a new code in Dynasty admin and link again.";
const DYNASTY_HINT = "In Dynasty admin, open Settings, then Link Vesper, and type the code here.";

test("Dynasty's Save address saves dynastyUrl", async () => {
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Dynasty" });
  type("Address", "https://dynasty.example.test", "Dynasty");
  fireEvent.click(within(section("Dynasty")).getByRole("button", { name: "Save address" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ dynastyUrl: "https://dynasty.example.test" }));
});

test(`Link Dynasty posts to /api/apps/dynasty/link and saves the key as "dynasty"`, async () => {
  vi.mocked(api.linkApp).mockResolvedValue({ key: KEY });
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Dynasty" });
  expect(within(section("Dynasty")).getByText(DYNASTY_HINT)).toBeTruthy();
  link("123456", "Dynasty");

  expect((await within(section("Dynasty")).findByText("Linked.")).getAttribute("role")).toBe("status");
  expect(api.linkApp).toHaveBeenCalledWith("dynasty", "123456");
  expect(bridge.saveSecret).toHaveBeenCalledWith("dynasty", KEY);
  expect(within(section("Truth")).queryByText("Linked.")).toBeNull();
});

test("a failed save after a good Dynasty link shows Dynasty's key-not-saved sentence", async () => {
  vi.mocked(api.linkApp).mockResolvedValue({ key: KEY });
  vi.mocked(bridge.saveSecret).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Dynasty" });
  link("123456", "Dynasty");
  expect(await within(section("Dynasty")).findByText(DYNASTY_KEY_NOT_SAVED)).toBeTruthy();
  expect(within(section("Dynasty")).queryByText("Linked.")).toBeNull();
});

test("Dynasty's Address and Link code drafts do not appear in Truth's", async () => {
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Dynasty" });
  type("Address", "https://dynasty.example.test", "Dynasty");
  type("Link code", "123456", "Dynasty");
  first.unmount();

  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Dynasty" });
  expect(field("Address", "Dynasty").value).toBe("https://dynasty.example.test");
  expect(field("Link code", "Dynasty").value).toBe("123456");
  expect(field("Address", "Truth").value).toBe("");
  expect(field("Link code", "Truth").value).toBe("");
});

// A mailbox add whose answer arrives after the owner has typed into the form again.
const addWhileTyping = async (typeMeanwhile: () => void) => {
  const answer = deferred();
  vi.mocked(api.addMailbox).mockReturnValue(answer.promise.then(() => mailbox("m1")));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  fillMailbox();
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
  typeMeanwhile();
  await act(async () => answer.resolve());
  await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", "pw-made-up"));
  await within(section("Mailboxes")).findByText("m1@example.test");
};

test("after an add, fields not edited since go back to their defaults; a password and a label typed since stay", async () => {
  await addWhileTyping(() => { type("Password", "pw-newer-made-up"); type("Label", "Quay desk"); });

  for (const name of ["Address", "Area", "Server"]) expect(field(name, "Mailboxes").value).toBe("");
  expect(field("Port").value).toBe("993");
  expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("password");
  expect(field("Password").value).toBe("pw-newer-made-up");
  expect(field("Label").value).toBe("Quay desk");
  expect(drafts.get("label")).toBe("Quay desk"); // a draft stays a draft
  expect(drafts.has("address")).toBe(false);
  expect([...drafts.values()]).not.toContain("pw-newer-made-up");
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("");

  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" })); // the address is empty again: no duplicate
  await Promise.resolve();
  expect(api.addMailbox).toHaveBeenCalledTimes(1);
});

test("a password typed during an add and then emptied again counts as no edit: the form resets and says Saved.", async () => {
  await addWhileTyping(() => { type("Password", "pw-newer-made-up"); type("Password", ""); });

  for (const name of ["Address", "Label", "Area", "Server", "Password"]) expect(field(name, "Mailboxes").value).toBe("");
  await waitFor(() => expect(within(section("Mailboxes")).getByRole("status").textContent).toBe("Saved."));
});

test("the Google client secret field is emptied once saved, unless another was typed while it was being saved", async () => {
  const stored = deferred();
  vi.mocked(bridge.saveSecret).mockReturnValue(stored.promise);
  render(<Settings onBack={() => {}} />);
  await startSignIn("google");
  fireEvent.change(shown("Client secret"), { target: { value: "secret-made-up" } });
  add();
  await flush();
  fireEvent.change(shown("Client secret"), { target: { value: "secret-newer-made-up" } }); // typed while the first is saved
  stored.resolve();
  await flush();
  expect(bridge.openExternal).toHaveBeenCalledWith(URL_); // the sign-in has started and waits
  expect(shown("Client secret").value).toBe("secret-newer-made-up");
  expect(bridge.saveSecret).toHaveBeenCalledTimes(1);

  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
  await tick();
  await flush();
  fireEvent.change(shown("Client secret"), { target: { value: "secret-made-up" } }); // a second try, saved and not retyped
  vi.mocked(bridge.saveSecret).mockResolvedValue();
  add();
  await flush();
  expect(bridge.saveSecret).toHaveBeenLastCalledWith("google_client_secret", "secret-made-up");
  expect(within(section("Mailboxes")).getByRole("status").textContent).toBe(WAITING);
  expect(shown("Client secret").value).toBe("");
  expect(inPage()).not.toContain("secret-made-up");
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
  await tick();
  await flush();
});

test("Finish setup: before, it says I will not interrupt; after, from when I can", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 15, 10, 5));
  const done = new Date(2026, 11, 15, 10, 5).getTime();
  vi.mocked(api.completeSetup).mockResolvedValue(settings({ setupCompletedAt: done }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Setup" });
  expect(within(section("Setup")).getByText("I will not interrupt you until setup is finished.")).toBeTruthy();
  fireEvent.click(within(section("Setup")).getByRole("button", { name: "Finish setup" }));

  expect(await within(section("Setup")).findByText("Setup is finished. I can interrupt you from Fri 18 Dec · 10:05.")).toBeTruthy();
  expect(api.completeSetup).toHaveBeenCalledTimes(1);
  expect(within(section("Setup")).queryByRole("button")).toBeNull();
});

test("once the quiet days have passed, Setup just says it is finished", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ setupCompletedAt: Date.now() - 4 * 86_400_000 }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Setup" });
  expect(within(section("Setup")).getByText("Setup is finished.")).toBeTruthy();
});

test("a failed Finish setup shows its sentence and leaves the button", async () => {
  vi.mocked(api.completeSetup).mockRejectedValue(new Error("I could not reach the Vesper core."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Setup" });
  fireEvent.click(within(section("Setup")).getByRole("button", { name: "Finish setup" }));
  expect(await within(section("Setup")).findByText("I could not reach the Vesper core.")).toBeTruthy();
  expect(within(section("Setup")).getByRole("button", { name: "Finish setup" })).toBeTruthy();
});

test("New password replaces a mailbox's password through the bridge and keeps the mailbox", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1")]);
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  const open = within(row).getByRole("button", { name: "New password for m1@example.test" });
  expect(open.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(open);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  fireEvent.change(within(row).getByLabelText("New password"), { target: { value: " pw-new-made-up" } });
  fireEvent.click(within(row).getByRole("button", { name: "Save password" }));

  await waitFor(() => expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", " pw-new-made-up"));
  expect(await within(row).findByText("Saved.")).toBeTruthy();
  expect((within(row).getByLabelText("New password") as HTMLInputElement).value).toBe("");
  expect(api.addMailbox).not.toHaveBeenCalled();
  expect(api.removeMailbox).not.toHaveBeenCalled();
  expect(inPage()).not.toContain("pw-new-made-up");
});

test("Sign in again stores the new token for the same mailbox and adds nothing", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1", { kind: "google", host: null, port: null })]);
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "done", refreshToken: TOKEN });
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  expect(within(row).queryByRole("button", { name: /New password/ })).toBeNull();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.click(within(row).getByRole("button", { name: "Sign in again to m1@example.test" }));

  await flush();
  expect(api.startSignIn).toHaveBeenCalledWith("google", "m1@example.test");
  expect(bridge.openExternal).toHaveBeenCalledWith(URL_);
  expect(within(row).getByRole("status").textContent).toBe("Waiting for you to sign in in your browser.");
  await tick();
  await tick();
  await flush();
  expect(bridge.saveSecret).toHaveBeenCalledWith("mail:m1", TOKEN);
  expect(within(row).getByRole("status").textContent).toBe("Saved.");
  expect(api.addMailbox).not.toHaveBeenCalled();
  expect(api.removeMailbox).not.toHaveBeenCalled();
  expect(inPage()).not.toContain(TOKEN);
  await tick(10_000);
  expect(api.signInResult).toHaveBeenCalledTimes(2);
});

test("a failed Sign in again shows its sentence and stores nothing", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1", { kind: "microsoft", host: null, port: null })]);
  vi.mocked(api.signInResult).mockResolvedValueOnce({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.click(within(row).getByRole("button", { name: "Sign in again to m1@example.test" }));
  await flush();
  await tick();
  await flush();
  expect(within(row).getByText("Sign-in was cancelled or refused. Try again.")).toBeTruthy();
  expect(within(row).getByRole("status").textContent).toBe("");
  expect(bridge.saveSecret).not.toHaveBeenCalled();
});

test("a new mailbox's area joins Areas at once", async () => {
  vi.mocked(api.addMailbox).mockResolvedValue(mailbox("m1", { area: "Studio" }));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Mailboxes" });
  fillMailbox();
  type("Area", "Studio");
  fireEvent.click(screen.getByRole("button", { name: "Add mailbox" }));
  expect(await within(section("Areas")).findByText("Studio")).toBeTruthy();
  expect(within(section("Areas")).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["HarbourRemove", "AtlasRemove", "StudioRemove"]);
});

test("after an abandoned sign-in, Sign in again starts at once, and the old attempt can no longer store anything", async () => {
  vi.mocked(api.mailboxes).mockResolvedValue([mailbox("m1", { kind: "google", host: null, port: null })]);
  vi.mocked(api.startSignIn).mockResolvedValueOnce({ flowId: "old", url: URL_ }).mockResolvedValueOnce({ flowId: "new", url: URL_ });
  let oldDone = false;
  vi.mocked(api.signInResult).mockImplementation(async (flowId) =>
    flowId === "old" ? (oldDone ? { status: "done", refreshToken: "old-token-made-up" } : { status: "pending" }) : { status: "done", refreshToken: TOKEN });
  render(<Settings onBack={() => {}} />);
  const row = await mailboxRow("m1@example.test");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const again = () => fireEvent.click(within(row).getByRole("button", { name: "Sign in again to m1@example.test" }));
  again();
  await flush();
  await tick(); // the browser was closed: the old attempt waits on
  again();
  await flush();
  expect(api.startSignIn).toHaveBeenCalledTimes(2);
  oldDone = true; // the old browser tab is finished after all
  await tick();
  await flush();
  await tick();
  await flush();
  expect(vi.mocked(bridge.saveSecret).mock.calls).toEqual([["mail:m1", TOKEN]]);
  expect(within(row).getByRole("status").textContent).toBe("Saved.");
});

// The Voice section: its select, its two boxes and its button.
const voiceSelect = () => within(section("Voice")).getByLabelText("Voice") as HTMLSelectElement;
const voiceOptions = () => [...voiceSelect().options].map((o) => [o.textContent, o.value]);
const answers = () => within(section("Voice")).getByLabelText("Speak answers") as HTMLInputElement;
const notifications = () => within(section("Voice")).getByLabelText("Speak notifications") as HTMLInputElement;
const openVoice = async () => { render(<Settings onBack={() => {}} />); await screen.findByRole("heading", { level: 2, name: "Voice" }); };
const MAREN = { id: "maren", name: "Maren" };
const SABINE = { id: "sabine", name: "Sabine" };

test("voiceListsGenesisThenTheMac", async () => {
  vi.mocked(bridge.voices).mockResolvedValue([SABINE, MAREN]);
  await openVoice();
  await waitFor(() => expect(voiceOptions()).toEqual([["Sabine", "sabine"], ["Maren", "maren"], ["The Mac's voice", ""]]));
  expect(voiceSelect().value).toBe("sabine");
});

test("savedVoiceKeptWhenGenesisIsDown", async () => {
  await openVoice();
  expect(voiceOptions()).toEqual([["sabine", "sabine"], ["The Mac's voice", ""]]);
  expect(voiceSelect().value).toBe("sabine");
});

test("the Mac's voice, saved, is not listed twice and adds no empty option", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ voice: "" }));
  await openVoice();
  expect(voiceOptions()).toEqual([["The Mac's voice", ""]]);
  expect(voiceSelect().value).toBe("");
});

test("a saved voice that Genesis lists appears once, by name", async () => {
  vi.mocked(api.settings).mockResolvedValue(settings({ voice: "maren" }));
  vi.mocked(bridge.voices).mockResolvedValue([SABINE, MAREN]);
  await openVoice();
  await waitFor(() => expect(voiceOptions()).toEqual([["Sabine", "sabine"], ["Maren", "maren"], ["The Mac's voice", ""]]));
  expect(voiceSelect().value).toBe("maren");
});

test("a list that arrives after the owner has picked something keeps what was picked", async () => {
  let arrive!: (list: typeof SABINE[]) => void;
  vi.mocked(bridge.voices).mockReturnValue(new Promise((r) => { arrive = r; }));
  vi.mocked(api.settings).mockResolvedValue(settings({ voice: "maren" }));
  await openVoice();
  fireEvent.change(voiceSelect(), { target: { value: "" } });
  await act(async () => arrive([SABINE, MAREN]));
  expect(voiceOptions()).toEqual([["Sabine", "sabine"], ["Maren", "maren"], ["The Mac's voice", ""]]);
  expect(voiceSelect().value).toBe(""); // the pick, not the saved voice
});

test("a list that arrives with nothing picked keeps the saved voice", async () => {
  let arrive!: (list: typeof SABINE[]) => void;
  vi.mocked(bridge.voices).mockReturnValue(new Promise((r) => { arrive = r; }));
  vi.mocked(api.settings).mockResolvedValue(settings({ voice: "maren" }));
  await openVoice();
  expect(voiceSelect().value).toBe("maren");
  await act(async () => arrive([SABINE, MAREN]));
  expect(voiceSelect().value).toBe("maren");
});

test("savesTheThreeValues", async () => {
  await openVoice();
  fireEvent.click(notifications());
  fireEvent.change(voiceSelect(), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save voice settings" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ voice: "", speakAnswers: true, speakNotifications: false }));
  expect(await within(section("Voice")).findByText("Saved.")).toBeTruthy();
});

test("a box left unticked is sent as false, not left out", async () => {
  await openVoice();
  fireEvent.click(answers());
  fireEvent.click(screen.getByRole("button", { name: "Save voice settings" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ voice: "sabine", speakAnswers: false, speakNotifications: true }));
});

test("hintsAreExact", async () => {
  await openVoice();
  const hint = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)!.textContent;
  expect(hint(voiceSelect())).toBe("Genesis voices are used while Genesis is running on this Mac. Otherwise Vesper uses the Mac's voice.");
  expect(hint(answers())).toBe("Only answers to questions you asked by voice. Escape or Control-Option-Space stops Vesper speaking.");
  expect(hint(notifications())).toBe("Not during a calendar event, while the screen is locked, or while another app is using the microphone.");
});

test("the label toggles its box", async () => {
  await openVoice();
  fireEvent.click(within(section("Voice")).getByText("Speak answers"));
  expect(answers().checked).toBe(false);
});

test("uncheckedDraftSurvivesLeaving", async () => {
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Voice" });
  fireEvent.click(answers());
  first.unmount();
  expect(screen.queryByRole("heading", { level: 2, name: "Voice" })).toBeNull(); // the screen is gone
  await openVoice();
  expect(answers().checked).toBe(false);
  expect(notifications().checked).toBe(true);
});

test("an unsaved voice pick survives leaving Settings", async () => {
  vi.mocked(bridge.voices).mockResolvedValue([SABINE, MAREN]);
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Voice" });
  await waitFor(() => expect(voiceOptions()).toHaveLength(3));
  fireEvent.change(voiceSelect(), { target: { value: "maren" } });
  first.unmount();
  await openVoice();
  expect(voiceSelect().value).toBe("maren");
});

const NOT_HEARD = "I did not hear enough. Read the sentence again.";
const SENTENCES = [
  "Hey Vesper, what is on my calendar this afternoon?",
  "Remind me to call the plumber about the kitchen tap.",
  "The early train leaves at seven, so pack the night before.",
  "Hey Vesper, did anyone reply to my message from yesterday?",
  "Six bright orange boxes were stacked beside the window.",
];
const wakeBox = () => within(section("Voice")).getByLabelText('Listen for "Hey Vesper"') as HTMLInputElement;
const inVoice = () => within(section("Voice"));
const registered = () => vi.mocked(bridge.voiceStatus).mockResolvedValue({ registered: true, problem: null });

test("with no voice registered, the button shows, the box is disabled and both hints are exact", async () => {
  await openVoice();
  expect(await inVoice().findByRole("button", { name: "Register my voice" })).toBeTruthy();
  expect(wakeBox().disabled).toBe(true);
  const hint = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)!.textContent;
  expect(hint(wakeBox())).toBe("Vesper listens on this Mac's microphone, so the orange microphone dot stays on. Not during calls. On battery, she stops after 30 minutes away.");
  expect(inVoice().getByRole("group", { name: "Your voice" }).getAttribute("aria-describedby")).toBeTruthy();
  expect(hint(inVoice().getByRole("group", { name: "Your voice" }))).toBe("Only a registered voice can wake Vesper. The recording is used once to make a voice print, then deleted. The print stays on this Mac.");
});

test("registering reads five sentences, one at a time, then saves and shows Registered.", async () => {
  const sample = deferred();
  vi.mocked(bridge.recordVoiceSample).mockReturnValueOnce(sample.promise);
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  expect(await inVoice().findByText(SENTENCES[0]!)).toBeTruthy();
  expect(inVoice().getByText("Sentence 1 of 5.")).toBeTruthy();
  expect(inVoice().getByText("Listening.").getAttribute("role")).toBe("status");
  expect(inVoice().queryByRole("button", { name: "Register my voice" })).toBeNull();
  await act(async () => sample.resolve());
  expect(await inVoice().findByRole("button", { name: "Record again" })).toBeTruthy();
  expect(vi.mocked(bridge.recordVoiceSample).mock.calls).toEqual([[0], [1], [2], [3], [4]]);
  expect(bridge.saveVoice).toHaveBeenCalledTimes(1);
  expect(vi.mocked(bridge.saveVoice).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(bridge.recordVoiceSample).mock.invocationCallOrder[4]!);
  expect(inVoice().getByText("Registered.")).toBeTruthy();
  expect(inVoice().getByRole("button", { name: "Remove my voice" })).toBeTruthy();
  expect(wakeBox().disabled).toBe(false);
  expect(document.activeElement).toBe(inVoice().getByRole("button", { name: "Record again" }));
});

test("each sentence shows in turn", async () => {
  const gates = SENTENCES.map(() => deferred());
  vi.mocked(bridge.recordVoiceSample).mockImplementation((i) => gates[i]!.promise);
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  for (const [i, text] of SENTENCES.entries()) {
    expect(await inVoice().findByText(text)).toBeTruthy();
    expect(inVoice().getByText(`Sentence ${i + 1} of 5.`)).toBeTruthy();
    await act(async () => gates[i]!.resolve());
  }
});

test("a sentence the Mac did not hear stays, with its sentence, until the owner tries again", async () => {
  vi.mocked(bridge.recordVoiceSample).mockResolvedValueOnce().mockRejectedValueOnce(new Error(NOT_HEARD));
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  expect(await inVoice().findByText(NOT_HEARD)).toBeTruthy();
  expect(inVoice().getByText(SENTENCES[1]!)).toBeTruthy();
  expect(inVoice().getByText("Sentence 2 of 5.")).toBeTruthy();
  expect(inVoice().queryByText("Listening.")).toBeNull();
  expect(bridge.recordVoiceSample).toHaveBeenCalledTimes(2); // it does not listen again by itself
  fireEvent.click(inVoice().getByRole("button", { name: "Try again" }));
  expect(await inVoice().findByRole("button", { name: "Record again" })).toBeTruthy();
  expect(vi.mocked(bridge.recordVoiceSample).mock.calls).toEqual([[0], [1], [1], [2], [3], [4]]);
});

test("Cancel leaves registration and keeps the button; nothing is saved", async () => {
  vi.mocked(bridge.recordVoiceSample).mockRejectedValueOnce(new Error(NOT_HEARD));
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  fireEvent.click(await inVoice().findByRole("button", { name: "Cancel" }));
  expect(inVoice().getByRole("button", { name: "Register my voice" })).toBeTruthy();
  expect(inVoice().queryByText(NOT_HEARD)).toBeNull();
  expect(bridge.saveVoice).not.toHaveBeenCalled();
});

test("a save the Mac refuses shows its sentence and the last sentence", async () => {
  vi.mocked(bridge.saveVoice).mockRejectedValue(new Error("I could not save this. Nothing was changed."));
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  expect(await inVoice().findByText("I could not save this. Nothing was changed.")).toBeTruthy();
  expect(inVoice().getByText("Sentence 5 of 5.")).toBeTruthy();
  expect(inVoice().queryByText("Registered.")).toBeNull();
});

test("Remove my voice removes it, then saves the switch off", async () => {
  registered();
  vi.mocked(api.settings).mockResolvedValue(settings({ listenForWakePhrase: true }));
  await openVoice();
  await waitFor(() => expect(wakeBox().checked).toBe(true));
  fireEvent.click(await inVoice().findByRole("button", { name: "Remove my voice" }));
  expect(await inVoice().findByRole("button", { name: "Register my voice" })).toBeTruthy();
  expect(bridge.removeVoice).toHaveBeenCalledTimes(1);
  expect(api.saveSettings).toHaveBeenCalledWith({ listenForWakePhrase: false });
  expect(vi.mocked(bridge.removeVoice).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.saveSettings).mock.invocationCallOrder[0]!);
  expect(wakeBox().checked).toBe(false);
  expect(wakeBox().disabled).toBe(true);
});

test("a voice the Mac cannot remove stays, with its sentence", async () => {
  registered();
  vi.mocked(bridge.removeVoice).mockRejectedValue(new Error("I could not remove this from the Keychain. Nothing was changed."));
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Remove my voice" }));
  expect(await inVoice().findByText("I could not remove this from the Keychain. Nothing was changed.")).toBeTruthy();
  expect(inVoice().getByText("Registered.")).toBeTruthy();
  expect(api.saveSettings).not.toHaveBeenCalled();
});

test("an unsaved tick of the Hey Vesper box survives leaving Settings", async () => {
  registered();
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "Voice" });
  await waitFor(() => expect(wakeBox().disabled).toBe(false));
  fireEvent.click(wakeBox());
  first.unmount();
  await openVoice();
  await waitFor(() => expect(wakeBox().disabled).toBe(false));
  expect(wakeBox().checked).toBe(true);
});

test("focus goes to each sentence as it shows", async () => {
  const gates = SENTENCES.map(() => deferred());
  vi.mocked(bridge.recordVoiceSample).mockImplementation((i) => gates[i]!.promise);
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  let before: Element | null = null;
  for (const [i, text] of SENTENCES.entries()) {
    const shown = await inVoice().findByText(text);
    await waitFor(() => expect(document.activeElement).toBe(shown.parentElement));
    expect(inVoice().getByText(`Sentence ${i + 1} of 5.`).parentElement).toBe(shown.parentElement);
    expect(shown.parentElement).not.toBe(before); // a new element each time, so VoiceOver reads it again
    before = shown.parentElement;
    await act(async () => gates[i]!.resolve());
  }
});

test("Try again puts focus on the sentence, not the page", async () => {
  vi.mocked(bridge.recordVoiceSample).mockRejectedValueOnce(new Error(NOT_HEARD)).mockReturnValue(new Promise(() => {}));
  await openVoice();
  fireEvent.click(await inVoice().findByRole("button", { name: "Register my voice" }));
  const again = await inVoice().findByRole("button", { name: "Try again" });
  act(() => again.focus()); // a click puts focus on the button, which then goes away
  fireEvent.click(again);
  const shown = await inVoice().findByText(SENTENCES[0]!);
  await waitFor(() => expect(inVoice().queryByRole("button", { name: "Try again" })).toBeNull());
  expect(document.activeElement).toBe(shown.parentElement);
});

test("a problem shows as a status line under the switch, and nothing shows without one", async () => {
  const sentence = "Listening stopped after repeated errors. Turn this off and on to try again.";
  vi.mocked(bridge.voiceStatus).mockResolvedValue({ registered: true, problem: sentence });
  await openVoice();
  const line = await inVoice().findByText(sentence);
  expect(line.getAttribute("role")).toBe("status");
  expect(wakeBox().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("saving sends the switch from the box, and asks the Mac for its status again", async () => {
  registered();
  await openVoice();
  await waitFor(() => expect(wakeBox().disabled).toBe(false));
  fireEvent.click(wakeBox());
  vi.mocked(bridge.voiceStatus).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Save voice settings" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ voice: "sabine", speakAnswers: true, speakNotifications: true, listenForWakePhrase: true }));
  await waitFor(() => expect(bridge.voiceStatus).toHaveBeenCalledTimes(1));
});

test("with no voice registered, saving leaves the switch alone", async () => {
  await openVoice();
  await inVoice().findByRole("button", { name: "Register my voice" });
  fireEvent.click(screen.getByRole("button", { name: "Save voice settings" }));
  await waitFor(() => expect(api.saveSettings).toHaveBeenCalled());
  expect(vi.mocked(api.saveSettings).mock.calls[0]![0]).not.toHaveProperty("listenForWakePhrase");
});

const block = (label: string) => screen.getByRole("group", { name: label });
const rulesIn = (label: string) => within(block(label)).getByLabelText("Your own rules for this mailbox") as HTMLTextAreaElement;

test("How you write shows each mailbox's note and saves its rules", async () => {
  const noteAt = new Date(2026, 11, 14, 7, 5);
  vi.mocked(api.writing).mockResolvedValue([
    writing("m1", { label: "Harbour desk", note: "Short and warm.", noteAt: noteAt.toISOString(), rules: "No exclamation marks." }),
    writing("m2", { label: "Atlas office", enoughMail: false }),
    writing("m3", { label: "Dock" }),
  ]);
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "How you write" });

  const harbour = await screen.findByRole("group", { name: "Harbour desk" });
  expect(within(harbour).getByText("Short and warm.")).toBeTruthy();
  expect(within(harbour).getByText("Written Mon 14 Dec · 07:05")).toBeTruthy();
  expect(within(block("Atlas office")).getByText("Not enough sent mail to learn from yet.")).toBeTruthy();
  expect(within(harbour).queryByText("Not enough sent mail to learn from yet.")).toBeNull();
  expect(block("Dock").textContent).toBe("Dock" + "Your own rules for this mailbox" + "I never change these, and they win over my note." + "Save rules");
  expect(rulesIn("Harbour desk").value).toBe("No exclamation marks.");
  expect(rulesIn("Harbour desk").getAttribute("aria-describedby")).toBe(within(harbour).getByText("I never change these, and they win over my note.").id);

  fireEvent.change(rulesIn("Atlas office"), { target: { value: "Reply in Afrikaans." } });
  fireEvent.click(within(block("Atlas office")).getByRole("button", { name: "Save rules" }));
  await waitFor(() => expect(api.saveRules).toHaveBeenCalledWith("m2", "Reply in Afrikaans."));
  expect(await within(block("Atlas office")).findByText("Saved.")).toBeTruthy();
});

test("an old note stays under the not-enough-mail sentence", async () => {
  vi.mocked(api.writing).mockResolvedValue([writing("m1", { note: "Short and warm.", noteAt: new Date(2026, 11, 14, 7, 5).toISOString(), enoughMail: false })]);
  render(<Settings onBack={() => {}} />);
  const harbour = await screen.findByRole("group", { name: "Harbour desk" });
  expect(within(harbour).getByText("Short and warm.")).toBeTruthy();
  expect(within(harbour).getByText("Not enough sent mail to learn from yet.")).toBeTruthy();
});

test("unsaved rules are kept for their own mailbox when Settings opens again", async () => {
  vi.mocked(api.writing).mockResolvedValue([writing("m1", { label: "Harbour desk", rules: "Saved one." }), writing("m2", { label: "Atlas office", rules: "Saved two." })]);
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("group", { name: "Atlas office" });
  fireEvent.change(rulesIn("Harbour desk"), { target: { value: "Typed, not saved." } });
  first.unmount();

  render(<Settings onBack={() => {}} />);
  await screen.findByRole("group", { name: "Atlas office" });
  expect(rulesIn("Harbour desk").value).toBe("Typed, not saved.");
  expect(rulesIn("Atlas office").value).toBe("Saved two.");
});

test("rules that fail to save show the sentence, and a failed load shows its message in the section", async () => {
  vi.mocked(api.writing).mockResolvedValueOnce([writing("m1")]);
  vi.mocked(api.saveRules).mockRejectedValue(new Error("I could not find that mailbox."));
  const first = render(<Settings onBack={() => {}} />);
  await screen.findByRole("group", { name: "Harbour desk" });
  fireEvent.click(within(block("Harbour desk")).getByRole("button", { name: "Save rules" }));
  expect(await within(block("Harbour desk")).findByText("I could not find that mailbox.")).toBeTruthy();
  first.unmount();

  vi.mocked(api.writing).mockRejectedValue(new Error("The core did not answer."));
  render(<Settings onBack={() => {}} />);
  await screen.findByRole("heading", { level: 2, name: "How you write" });
  expect(await within(section("How you write")).findByText("The core did not answer.")).toBeTruthy();
});
