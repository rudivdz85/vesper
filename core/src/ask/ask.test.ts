import { expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { items, messages } from "../db/schema";
import { testDb } from "../db/testing";
import { createEvents, type VesperEvent } from "../events";
import { DRAFT_CAP, type DraftResult } from "../drafts/draft";
import { mask } from "../mask";
import { createFakeModel } from "../model/fake";
import type { AskStep, AskStepInput, ModelResult } from "../model/types";
import { dto } from "../rank";
import { APPS, type App } from "../apps/apps";
import { AppError, AppNotLinked, appSentences, type AppClient, type AppTool, type ConfirmResult, type PreparedChange, type RunResult } from "../apps/client";
import { ASK_SENTENCES, AskBusy, CHANGE_SENTENCES, ChangeStale, createAsker } from "./ask";
import { maskJson } from "./mask-json";

const MIN = 60_000;
const NOW = new Date("2026-12-17T19:30:00+02:00"); // the tests run in Africa/Johannesburg
const MAILBOX = "00000000-0000-4000-8000-000000000001";
const LOCAL = ["search_mail", "read_mail", "calendar", "tasks", "draft_reply"];
const { DOWN: TRUTH_DOWN, NOT_LINKED: TRUTH_NOT_LINKED } = appSentences(APPS[0]!);
const EXAMPLE: App = { id: "example", name: "Example", home: "Example", urlSetting: "truthUrl" };
const EVENTS: AppTool = { name: "events", description: "List events.", input_schema: { type: "object" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let seq = 0;
function seedMail(db: Db, title: string, text = "Hello there."): string {
  const n = ++seq;
  const id = `mail:${MAILBOX}:${n.toString(16).padStart(16, "0")}`;
  db.insert(items).values({ id, kind: "mail", source_id: `mail:${MAILBOX}`, area: "Events", title, from_name: "Sam Okafor", from_address: "sam@example.test", last_activity_at: NOW.getTime() - n * MIN, state: "open" }).run();
  db.insert(messages).values({ item_id: id, mailbox_id: MAILBOX, uid: n, message_id: `<${n}@example.test>`, from_name: null, from_address: "sam@example.test", subject: title, received_at: NOW.getTime() - n * MIN, text, attachments: [], flags: [], spam: 0 }).run();
  return id;
}

type Step = ModelResult<AskStep> | Promise<ModelResult<AskStep>> | ((i: AskStepInput) => ModelResult<AskStep>);
const answer = (text: string, mailItemIds: string[] = []): ModelResult<AskStep> =>
  ({ ok: true, value: { stop: "end_turn", content: [{ type: "text", text: JSON.stringify({ answer: text, mailItemIds }) }], answer: { answer: text, mailItemIds } } });
let useSeq = 0;
const use = (...calls: [string, unknown][]): ModelResult<AskStep> => ({
  ok: true,
  value: { stop: "tool_use", content: [{ type: "thinking", thinking: "Look it up.", signature: "sig" }, ...calls.map(([name, input]) => ({ type: "tool_use", id: `toolu_${++useSeq}`, name, input }))] },
});
const deferred = () => {
  let resolve!: (r: ModelResult<AskStep>) => void;
  return { promise: new Promise<ModelResult<AskStep>>((r) => { resolve = r; }), resolve };
};

function fakeApp(app: App, o: { tools?: AppTool[] | Error; run?: (name: string, input: unknown) => string | RunResult | Error; confirm?: (name: string, input: unknown) => ConfirmResult | Error | Promise<ConfirmResult> } = {}) {
  const calls = { list: 0, run: [] as [string, unknown][], confirm: [] as [string, unknown][] };
  const client: AppClient = {
    app,
    link: async () => "key",
    async listTools() { calls.list++; if (o.tools instanceof Error) throw o.tools; return o.tools ?? []; },
    async runTool(name, input) { calls.run.push([name, input]); const r = o.run?.(name, input) ?? "{}"; if (r instanceof Error) throw r; return typeof r === "string" ? { content: r } : r; },
    async confirm(name, input) { calls.confirm.push([name, input]); const r = await (o.confirm?.(name, input) ?? { done: "Done." }); if (r instanceof Error) throw r; return r; },
  };
  return Object.assign(client, { calls });
}

function setup(o: { steps?: Step[]; truth?: ReturnType<typeof fakeApp>; apps?: AppClient[]; db?: Db; timeoutMs?: number; draft?: (id: string, instructions?: string) => DraftResult } = {}) {
  const db = o.db ?? testDb();
  const steps = [...(o.steps ?? [])];
  // The fake adopts a returned promise, so a step can be late or never come.
  const model = createFakeModel({ askStep: (i) => { const s = steps.shift() ?? answer("Fake answer."); return (typeof s === "function" ? s(i) : s) as ModelResult<AskStep>; } });
  const truth = o.truth ?? fakeApp(APPS[0]!);
  const events = createEvents();
  const seen: VesperEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const clock = { now: NOW };
  const drafted: [string, string | undefined][] = [];
  const draft = async (id: string, instructions?: string) => { drafted.push([id, instructions]); return o.draft?.(id, instructions) ?? { ok: true as const, body: "Hi Sam, Thursday works." }; };
  const asker = createAsker({ db, model, apps: o.apps ?? [truth], events, draft, now: () => clock.now, timeoutMs: o.timeoutMs });
  return { db, model, truth, events, seen, clock, asker, drafted };
}

type Block = { type: string; [k: string]: unknown };
type Msg = { role: string; content: Block[] };
const msgs = (i: AskStepInput) => i.messages as Msg[];
const results = (i: AskStepInput) => msgs(i).at(-1)!.content;
const userText = (i: AskStepInput) => msgs(i).at(-1)!.content.map((b) => b.text);
const said = (s: ModelResult<AskStep>): Msg => ({ role: "assistant", content: (s as { value: AskStep }).value.content as Block[] });

test("a question with no tool use returns the answer and no sources", async () => {
  const { asker, model } = setup({ steps: [answer("Nothing is due today.")] });
  const turn = await asker.ask("What is due today?");
  expect(turn).toEqual({ question: "What is due today?", answer: "Nothing is due today.", sources: [], items: [], drafted: [] });
  const first = model.calls.askStep[0]!;
  expect(first.tools.map((t) => t.name)).toEqual(LOCAL);
  expect(first.tools[0]).not.toHaveProperty("run");
  expect(msgs(first)).toEqual([{ role: "user", content: [
    { type: "text", text: "Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg." },
    { type: "text", text: "What is due today?" },
  ] }]);
  expect(asker.state()).toEqual({ turns: [turn], pending: null });
});

test("tool calls run, their results reach the model masked", async () => {
  const db = testDb();
  const id = seedMail(db, "Deposit", "Please pay into account 62123456789.");
  const step = use(["search_mail", { text: "deposit" }]);
  const { asker, model } = setup({ db, steps: [step, answer("Sam asked for the deposit.")] });
  expect((await asker.ask("What did Sam ask?")).sources).toEqual(["mail"]);
  const second = model.calls.askStep[1]!;
  expect(msgs(second)[1]).toEqual(said(step)); // unchanged, thinking included
  const [result] = results(second);
  expect(result).toMatchObject({ type: "tool_result", tool_use_id: `toolu_${useSeq}` });
  expect(result).not.toHaveProperty("is_error");
  expect(result!.content).toContain("[ACCOUNT NUMBER]");
  expect(result!.content).not.toContain("62123456789");
  expect(result!.content).toContain(id); // the id survives masking
});

test("the question is masked before the model sees it", async () => {
  const { asker, model } = setup();
  await asker.ask("Who paid into account 62123456789?");
  expect(userText(model.calls.askStep[0]!)[1]).toBe("Who paid into account [ACCOUNT NUMBER]?");
});

test("truth tools are offered with the truth_ prefix and run without it", async () => {
  const body = JSON.stringify({ events: [{ name: "Example Night", sold: 482 }] });
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS], run: () => body });
  const { asker, model } = setup({ truth, steps: [use(["truth_events", { when: "week" }]), answer("482 sold.")] });
  expect((await asker.ask("How many sold?")).sources).toEqual(["truth"]);
  expect(model.calls.askStep[0]!.tools.at(-1)).toEqual({ ...EVENTS, name: "truth_events" });
  expect(truth.calls.run).toEqual([["events", { when: "week" }]]);
  expect(results(model.calls.askStep[1]!)[0]!.content).toBe(maskJson(body));
});

test("sources come from the tools that ran, in fixed order", async () => {
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS], run: (_, input) => ((input as { down?: boolean }).down ? new AppError(TRUTH_DOWN) : "{}") });
  const { asker, model } = setup({ truth, steps: [
    use(["truth_events", {}], ["calendar", {}]), use(["tasks", {}], ["search_mail", { text: "x" }]), answer("All four."),
    // Results that are errors do not count: a local error object, Truth down, and a tool that does not exist.
    use(["read_mail", { itemId: `mail:${MAILBOX}:ffffffffffffffff` }], ["truth_events", { down: true }], ["nope", {}]), answer("None."),
  ] });
  expect((await asker.ask("Everything?")).sources).toEqual(["mail", "calendar", "tasks", "truth"]);
  expect((await asker.ask("And now?")).sources).toEqual([]);
  const [read, down, nope] = results(model.calls.askStep.at(-1)!);
  expect(read).not.toHaveProperty("is_error");
  expect(down).toMatchObject({ content: TRUTH_DOWN, is_error: true });
  expect(nope).toMatchObject({ content: JSON.stringify({ error: "No tool called nope." }), is_error: true });
});

test("mail items: only ids a mail tool returned and that exist, at most 3", async () => {
  const db = testDb();
  const [a, b, c, d, e] = ["Gig A", "Gig B", "Gig C", "Gig D", "Gig E"].map((t) => seedMail(db, t));
  const other = seedMail(db, "Invoice");
  const { asker } = setup({ db, steps: [
    use(["search_mail", { text: "gig" }]),
    () => { db.delete(items).where(eq(items.id, a!)).run(); return answer("Four gigs.", [other, a!, b!, b!, "mail:nope", c!, d!]); },
    use(["read_mail", { itemId: other }]), answer("The invoice.", [e!, other]),
  ] });
  const row = (id: string) => dto(db.select().from(items).where(eq(items.id, id)).get()!);
  expect((await asker.ask("Which gigs?")).items).toEqual([row(b!), row(c!), row(d!)]);
  expect((await asker.ask("And the invoice?")).items).toEqual([row(e!), row(other)]); // e came from the first question's search
});

test("a failed question leaves the conversation usable", async () => {
  const { asker, model } = setup({ steps: [answer("First."), use(["tasks", {}]), { ok: false, reason: "error" }, answer("Third.")] });
  await asker.ask("One?");
  expect(await asker.ask("Two?")).toEqual({ question: "Two?", answer: ASK_SENTENCES.MODEL_FAILED, sources: [], items: [], drafted: [], failed: true });
  expect((await asker.ask("Three?")).answer).toBe("Third.");
  const next = model.calls.askStep[3]!;
  expect(JSON.stringify(next.messages)).not.toContain("tool_use"); // no orphan tool_use from the failed question
  expect(msgs(next)).toHaveLength(1);
  expect(userText(next)[1]).toBe("Three?");
});

test("after a failed question the next one starts a new conversation", async () => {
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const { asker, model } = setup({ truth, steps: [answer("First."), { ok: false, reason: "error" }, answer("Third.")] });
  await asker.ask("One?");
  expect((await asker.ask("Two?")).answer).toBe(ASK_SENTENCES.MODEL_FAILED);
  const third = await asker.ask("Three?");
  expect(msgs(model.calls.askStep[2]!)).toEqual([{ role: "user", content: [
    { type: "text", text: "Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg." },
    { type: "text", text: "Three?" },
  ] }]);
  expect(truth.calls.list).toBe(2);
  expect(asker.state().turns).toEqual([third]);
});

test("refused, spend_cap and no_key give REFUSED, CAP and NO_KEY", async () => {
  const { asker } = setup({ steps: [
    { ok: false, reason: "refused" }, { ok: false, reason: "spend_cap" }, { ok: false, reason: "error", detail: "no_key" }, { ok: false, reason: "invalid" },
  ] });
  const answers = [];
  for (const q of ["a", "b", "c", "d"]) answers.push((await asker.ask(q)).answer);
  expect(answers).toEqual([ASK_SENTENCES.REFUSED, ASK_SENTENCES.CAP, ASK_SENTENCES.NO_KEY, ASK_SENTENCES.MODEL_FAILED]);
});

test("a failure turn has failed: true and an answered turn has no failed property", async () => {
  const { asker } = setup({ steps: [answer("Fine."), { ok: false, reason: "refused" }] });
  expect(Object.hasOwn(await asker.ask("One?"), "failed")).toBe(false);
  expect(await asker.ask("Two?")).toMatchObject({ answer: ASK_SENTENCES.REFUSED, failed: true });
});

test("more than 8 rounds gives TOO_MANY", async () => {
  const { asker, model } = setup({ steps: Array.from({ length: 9 }, () => use(["tasks", {}])) });
  expect(await asker.ask("Loop?")).toMatchObject({ answer: ASK_SENTENCES.TOO_MANY, sources: [] });
  expect(model.calls.askStep).toHaveLength(8);
});

test("a step that never answers gives TIMEOUT", async () => {
  const { asker } = setup({ timeoutMs: 50, steps: [new Promise(() => {})] });
  expect(await asker.ask("Slow?")).toEqual({ question: "Slow?", answer: ASK_SENTENCES.TIMEOUT, sources: [], items: [], drafted: [], failed: true });
  expect(asker.state().pending).toBeNull();
});

test("a late step after a timeout does not touch the conversation", async () => {
  const late = sleep(100).then(() => use(["tasks", {}]));
  const { asker, model } = setup({ timeoutMs: 50, steps: [late, answer("Fast.")] });
  expect((await asker.ask("Slow?")).answer).toBe(ASK_SENTENCES.TIMEOUT);
  await sleep(100); // the late step has resolved
  expect((await asker.ask("Fast?")).answer).toBe("Fast.");
  expect(model.calls.askStep).toHaveLength(2); // the stale loop asked nothing more
  expect(msgs(model.calls.askStep[1]!)).toHaveLength(1);
  expect(userText(model.calls.askStep[1]!)[1]).toBe("Fast?");
});

test("a second question while one runs throws AskBusy and the first completes", async () => {
  const step = deferred();
  const { asker } = setup({ steps: [step.promise] });
  const first = asker.ask("First?");
  const busy = asker.ask("Second?");
  await expect(busy).rejects.toBeInstanceOf(AskBusy);
  await expect(busy).rejects.toThrow(ASK_SENTENCES.BUSY);
  expect(asker.state().pending).toBe("First?");
  step.resolve(answer("Done."));
  expect((await first).answer).toBe("Done.");
  expect(asker.state().turns.map((t) => t.question)).toEqual(["First?"]);
});

test("a tool result over 20000 characters is cut with the note", async () => {
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS], run: () => "x".repeat(25_000) });
  const { asker, model } = setup({ truth, steps: [use(["truth_events", {}]), answer("Long.")] });
  await asker.ask("Long?");
  expect(results(model.calls.askStep[1]!)[0]!.content).toBe(`${"x".repeat(20_000)}[cut: the result was too long]`);
});

test("a long JSON result is masked before it is cut, so its ids survive", async () => {
  const id = "12345678-1234-4123-8123-123456789012";
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS], run: () => JSON.stringify({ id, rows: "x".repeat(25_000) }) });
  const { asker, model } = setup({ truth, steps: [use(["truth_events", {}]), answer("Long.")] });
  await asker.ask("Long?");
  const content = results(model.calls.askStep[1]!)[0]!.content as string;
  expect(content).toStartWith(`{"id":"${id}"`);
  expect(content).toEndWith("[cut: the result was too long]");
  expect(content).toHaveLength(20_000 + "[cut: the result was too long]".length);
});

test("a non-JSON truth result is masked as text", async () => {
  const text = "Paid into account 62123456789 on Friday.";
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS], run: () => text });
  const { asker, model } = setup({ truth, steps: [use(["truth_events", {}]), answer("Paid.")] });
  expect((await asker.ask("Paid?")).sources).toEqual(["truth"]);
  expect(results(model.calls.askStep[1]!)[0]!.content).toBe(mask(text));
});

test("truth not linked when listing: local tools still work and the question's user message names TRUTH_NOT_LINKED", async () => {
  const truth = fakeApp(APPS[0]!, { tools: new AppNotLinked(TRUTH_NOT_LINKED) });
  const { asker, model } = setup({ truth, steps: [use(["tasks", {}]), answer("No tasks.")] });
  expect((await asker.ask("Tasks?")).sources).toEqual(["tasks"]);
  const first = model.calls.askStep[0]!;
  expect(first.tools.map((t) => t.name)).toEqual(LOCAL);
  expect(userText(first)[0]).toBe(`Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. ${TRUTH_NOT_LINKED}`);
});

test("a conversation whose Truth listing failed lists again each question, and once it succeeds a new conversation starts with Truth's tools", async () => {
  const o: { tools: AppTool[] | Error } = { tools: new AppNotLinked(TRUTH_NOT_LINKED) };
  const truth = fakeApp(APPS[0]!, o);
  const { asker, model, clock } = setup({ truth });
  await asker.ask("One?");
  clock.now = new Date(NOW.getTime() + MIN);
  await asker.ask("Two?"); // still not linked: the same conversation, the same tools
  const [first, second] = model.calls.askStep;
  expect(truth.calls.list).toBe(2);
  expect(second!.tools).toEqual(first!.tools);
  expect(msgs(second!)).toHaveLength(3);
  expect(userText(second!)[0]).toBe(`Now: 2026-12-17T19:31:00+02:00, Africa/Johannesburg. ${TRUTH_NOT_LINKED}`);

  o.tools = [EVENTS]; // the owner links Truth
  clock.now = new Date(NOW.getTime() + 2 * MIN);
  const third = await asker.ask("Three?");
  const step = model.calls.askStep[2]!;
  expect(truth.calls.list).toBe(3);
  expect(step.tools.map((t) => t.name)).toEqual([...LOCAL, "truth_events"]);
  expect(msgs(step)).toEqual([{ role: "user", content: [
    { type: "text", text: "Now: 2026-12-17T19:32:00+02:00, Africa/Johannesburg." },
    { type: "text", text: "Three?" },
  ] }]);
  expect(asker.state().turns).toEqual([third]);

  // Listed once with success, the new conversation does not list again.
  clock.now = new Date(NOW.getTime() + 3 * MIN);
  await asker.ask("Four?");
  expect(truth.calls.list).toBe(3);
  expect(model.calls.askStep[3]!.tools).toEqual(step.tools);
  expect(msgs(model.calls.askStep[3]!)).toHaveLength(3);
});

test.each([
  ["Your verification code", "482913", "482913"],
  ["Your PIN", "4829", "4829"],
  ["Account number", "62345678", "62345678"],
  ["Your new password", "It is Tr0ub4dor3x.", "Tr0ub4dor3x"],
])("mail whose keyword is only in its subject (%s) reaches the model masked", async (subject, text, secret) => {
  const db = testDb();
  const id = seedMail(db, subject, text);
  const { asker, model } = setup({ db, steps: [use(["search_mail", { from: "sam" }], ["read_mail", { itemId: id }]), answer("Done.")] });
  await asker.ask("Anything new?");
  const [found, read] = results(model.calls.askStep[1]!).map((b) => b.content as string);
  expect(found).toContain(id);
  expect(read).toContain(subject);
  expect(found).not.toContain(secret);
  expect(read).not.toContain(secret);
});

test("a subject code whose keyword is only in the body is masked in both mail tools", async () => {
  const db = testDb();
  const id = seedMail(db, "482913", "Enter this verification code to sign in.");
  const { asker, model } = setup({ db, steps: [use(["search_mail", { from: "sam" }], ["read_mail", { itemId: id }]), answer("Done.")] });
  await asker.ask("Anything new?");
  for (const r of results(model.calls.askStep[1]!)) {
    expect(r.content).not.toContain("482913");
    expect(r.content).toContain("[CODE]");
  }
});

test("the search excerpt is masked with the newest message's own subject, not only the thread title", async () => {
  const db = testDb();
  const id = seedMail(db, "Login", "It is Tr0ub4dor3x.");
  db.update(messages).set({ subject: "Your new password" }).where(eq(messages.item_id, id)).run();
  const { asker, model } = setup({ db, steps: [use(["search_mail", { from: "sam" }]), answer("Done.")] });
  await asker.ask("Anything new?");
  expect(results(model.calls.askStep[1]!)[0]!.content).not.toContain("Tr0ub4dor3x");
});

test("a long number across the excerpt's cut is masked whole, not cut in half", async () => {
  const db = testDb();
  const text = `${"Hello there. ".repeat(22)}See ref 123456789012 below.`; // the number starts at 294, the cut is at 300
  seedMail(db, "Hi", text);
  const { asker, model } = setup({ db, steps: [use(["search_mail", { from: "sam" }]), answer("Done.")] });
  await asker.ask("Anything new?");
  const content = results(model.calls.askStep[1]!)[0]!.content as string;
  expect(content).toContain("See ref [NUMBE");
  expect(content).not.toContain("123456");
});

test("a 401 on a truth tool call gives an is_error TRUTH_NOT_LINKED result and the same tools stay offered for the rest of the conversation", async () => {
  const sales: AppTool = { name: "sales", description: "Ticket sales.", input_schema: { type: "object" } };
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS, sales], run: (name) => (name === "events" ? new AppNotLinked(TRUTH_NOT_LINKED) : new AppError("The Truth address must start with https://.")) });
  const { asker, model } = setup({ truth, steps: [use(["truth_events", {}], ["truth_sales", {}]), answer("Not linked."), answer("Again.")] });
  expect((await asker.ask("Events?")).sources).toEqual([]);
  expect(results(model.calls.askStep[1]!)).toMatchObject([
    { type: "tool_result", content: TRUTH_NOT_LINKED, is_error: true },
    { type: "tool_result", content: TRUTH_DOWN, is_error: true },
  ]);
  await asker.ask("Events now?");
  expect(model.calls.askStep[2]!.tools).toEqual(model.calls.askStep[0]!.tools);
  expect(model.calls.askStep[2]!.tools.map((t) => t.name)).toEqual([...LOCAL, "truth_events", "truth_sales"]);
  expect(truth.calls.list).toBe(1);
});

test("with two apps, one that cannot be listed leaves the other and names itself in the note", async () => {
  const example = fakeApp(EXAMPLE, { tools: new AppError("I could not reach Example.") });
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const { asker, model } = setup({ apps: [example, truth], steps: [use(["truth_events", {}]), answer("Done.")] });
  expect((await asker.ask("Events?")).sources).toEqual(["truth"]);
  const first = model.calls.askStep[0]!;
  expect(first.tools.map((t) => t.name)).toEqual([...LOCAL, "truth_events"]);
  expect(userText(first)[0]).toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. I could not reach Example.");
  expect(truth.calls.run).toEqual([["events", {}]]);
  expect(example.calls.run).toEqual([]);
});

test("the missing rule is per app: only a missing app is listed again, and once it answers a new conversation starts", async () => {
  const o: { tools: AppTool[] | Error } = { tools: new AppError("I could not reach Example.") };
  const example = fakeApp(EXAMPLE, o);
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const { asker, model, clock } = setup({ apps: [truth, example] });
  await asker.ask("One?");
  clock.now = new Date(NOW.getTime() + MIN);
  await asker.ask("Two?"); // Example still missing: the same conversation and tools; only Example is listed again
  expect([truth.calls.list, example.calls.list]).toEqual([1, 2]);
  expect(userText(model.calls.askStep[1]!)[0]).toBe("Now: 2026-12-17T19:31:00+02:00, Africa/Johannesburg. I could not reach Example.");
  expect(model.calls.askStep[1]!.tools).toEqual(model.calls.askStep[0]!.tools);
  expect(msgs(model.calls.askStep[1]!)).toHaveLength(3);

  o.tools = [{ ...EVENTS, name: "shows" }]; // Example comes back
  clock.now = new Date(NOW.getTime() + 2 * MIN);
  await asker.ask("Three?");
  const step = model.calls.askStep[2]!;
  expect(step.tools.map((t) => t.name)).toEqual([...LOCAL, "truth_events", "example_shows"]);
  expect(msgs(step)).toHaveLength(1);
  clock.now = new Date(NOW.getTime() + 3 * MIN);
  await asker.ask("Four?");
  expect([truth.calls.list, example.calls.list]).toEqual([1, 3]);
  expect(msgs(model.calls.askStep[3]!)).toHaveLength(3);
});

test("sources list the apps after mail, calendar and tasks, in app list order", async () => {
  const example = fakeApp(EXAMPLE, { tools: [EVENTS] });
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const { asker } = setup({ apps: [truth, example], steps: [use(["example_events", {}], ["truth_events", {}], ["tasks", {}]), answer("All.")] });
  expect((await asker.ask("All?")).sources).toEqual(["tasks", "truth", "example"]);
});

test("with Truth and Dynasty, one down leaves the other and names itself in the note, either way round", async () => {
  const [truthApp, dynastyApp] = APPS as [App, App];
  for (const [down, up, tool] of [[dynastyApp, truthApp, "truth_events"], [truthApp, dynastyApp, "dynasty_events"]] as const) {
    const apps = [fakeApp(truthApp, { tools: down === truthApp ? new AppError(appSentences(truthApp).DOWN) : [EVENTS] }), fakeApp(dynastyApp, { tools: down === dynastyApp ? new AppError(appSentences(dynastyApp).DOWN) : [EVENTS] })];
    const { asker, model } = setup({ apps, steps: [use([tool, {}]), answer("Done.")] });
    expect((await asker.ask("Events?")).sources).toEqual([up.id]);
    expect(model.calls.askStep[0]!.tools.map((t) => t.name)).toEqual([...LOCAL, tool]);
    expect(userText(model.calls.askStep[0]!)[0]).toBe(`Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. I could not reach ${down.name}.`);
  }
});

test("sources list mail, calendar, tasks, truth and dynasty in that order", async () => {
  const apps = [fakeApp(APPS[0]!, { tools: [EVENTS] }), fakeApp(APPS[1]!, { tools: [EVENTS] })];
  const { asker } = setup({ apps, steps: [use(["dynasty_events", {}], ["truth_events", {}], ["tasks", {}], ["search_mail", { text: "x" }], ["calendar", {}]), answer("All.")] });
  expect((await asker.ask("All?")).sources).toEqual(["mail", "calendar", "tasks", "truth", "dynasty"]);
});

test("follow-ups send the same tools and keep earlier messages unchanged", async () => {
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const last = answer("One task.");
  const { asker, model, clock } = setup({ truth, steps: [use(["tasks", {}]), last, answer("Still one.")] });
  await asker.ask("Tasks?");
  clock.now = new Date(NOW.getTime() + 5 * MIN);
  await asker.ask("Still?");
  const [, round2, follow] = model.calls.askStep;
  expect(msgs(follow!).slice(0, 3)).toEqual(msgs(round2!));
  expect(msgs(follow!)[3]).toEqual(said(last));
  expect(userText(follow!)).toEqual(["Now: 2026-12-17T19:35:00+02:00, Africa/Johannesburg.", "Still?"]);
  expect(follow!.tools).toEqual(model.calls.askStep[0]!.tools);
  expect(truth.calls.list).toBe(1);
});

test("15 minutes after the last question a new conversation starts", async () => {
  const truth = fakeApp(APPS[0]!, { tools: [EVENTS] });
  const { asker, model, clock } = setup({ truth });
  await asker.ask("One?");
  clock.now = new Date(NOW.getTime() + 15 * MIN - 1);
  await asker.ask("Two?");
  expect(msgs(model.calls.askStep[1]!)).toHaveLength(3);
  clock.now = new Date(clock.now.getTime() + 15 * MIN); // 15 minutes after the second, not the first
  await asker.ask("Three?");
  expect(msgs(model.calls.askStep[2]!)).toHaveLength(1);
  expect(asker.state().turns.map((t) => t.question)).toEqual(["Three?"]);
  expect(truth.calls.list).toBe(2);
});

test("state() shows pending while a question runs", async () => {
  const step = deferred();
  const { asker } = setup({ steps: [step.promise] });
  const running = asker.ask("Running?");
  expect(asker.state()).toEqual({ turns: [], pending: "Running?" });
  step.resolve(answer("Done."));
  const turn = await running;
  expect(asker.state()).toEqual({ turns: [turn], pending: null });
});

test("every finished question emits the ask event", async () => {
  const { asker, events, seen } = setup({ steps: [answer("Yes."), { ok: false, reason: "refused" }] });
  const states: ReturnType<typeof asker.state>[] = [];
  events.subscribe(() => states.push(asker.state()));
  await asker.ask("One?");
  await asker.ask("Two?");
  expect(seen).toEqual([{ type: "ask" }, { type: "ask" }]);
  expect(states.map((s) => [s.pending, s.turns.length])).toEqual([[null, 1], [null, 2]]); // emitted once the turn is stored
});

test("each question logs its time and how many model calls it took, never the question or the answer", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { asker, db } = setup({ steps: [use(["search_mail", { text: "Venue" }]), answer("Sam sent it.")] });
    seedMail(db, "Venue quote");
    await asker.ask("Did Sam send the venue quote?");
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^vesper-core: ask answered in \d+ ms after 2 model calls$/)]);
    log.mockClear();
    const failing = setup({ steps: [{ ok: false, reason: "error", detail: "500" }] });
    await failing.asker.ask("Did Sam send the venue quote?");
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^vesper-core: ask failed in \d+ ms after 1 model call$/)]);
  } finally {
    log.mockRestore();
  }
});

test("draft_reply drafts the open mail and the turn says so", async () => {
  const db = testDb();
  const open = seedMail(db, "Sound check");
  const { asker, model, drafted, seen } = setup({ db, steps: [use(["draft_reply", { itemId: open, instructions: "make it shorter" }]), answer("Shorter, and it still offers Thursday.")] });
  const turn = await asker.ask("make it shorter", open);
  expect(drafted).toEqual([[open, "make it shorter"]]);
  expect(turn).toMatchObject({ drafted: [open], sources: ["mail"], items: [dto(db.select().from(items).where(eq(items.id, open)).get()!)] });
  expect(results(model.calls.askStep[1]!)[0]).toMatchObject({ type: "tool_result", content: JSON.stringify({ itemId: open, draft: "Hi Sam, Thursday works." }) });
  expect(results(model.calls.askStep[1]!)[0]).not.toHaveProperty("is_error");
  expect(seen.filter((e) => e.type === "view")).toHaveLength(1); // rows show Draft ready without waiting for a fetch
});

test("draft_reply drafts a mail the conversation has read, and no view event comes when nothing was drafted", async () => {
  const db = testDb();
  const id = seedMail(db, "Sound check");
  const { asker, drafted, seen } = setup({ db, steps: [use(["search_mail", { text: "sound" }]), use(["draft_reply", { itemId: id }]), answer("Done.")] });
  expect((await asker.ask("Reply to the sound check mail")).drafted).toEqual([id]);
  expect(drafted).toEqual([[id, undefined]]);
  const quiet = setup({ steps: [answer("Nothing.")] });
  expect((await quiet.asker.ask("Hi?")).drafted).toEqual([]);
  expect(quiet.seen.filter((e) => e.type === "view")).toHaveLength(0);
  expect(seen.filter((e) => e.type === "view")).toHaveLength(1);
});

test("draft_reply refuses an id the conversation has not seen", async () => {
  const db = testDb();
  const id = seedMail(db, "Sound check");
  const task = "todohd:t-1";
  db.insert(items).values({ id: task, kind: "task", source_id: "todohd", area: "Studio", title: "Water the plants", last_activity_at: 1, state: "open" }).run();
  const { asker, model, drafted } = setup({ db, steps: [use(["draft_reply", { itemId: id }], ["draft_reply", { itemId: task }]), answer("I could not.")] });
  const turn = await asker.ask("Reply to it");
  expect(drafted).toEqual([]);
  expect(turn).toMatchObject({ drafted: [], sources: [] });
  for (const r of results(model.calls.askStep[1]!)) expect(r).toMatchObject({ is_error: true, content: expect.stringContaining("error") });
});

test("draft_reply refuses a seen id that is not a mail item, and bad input", async () => {
  const db = testDb();
  const open = seedMail(db, "Sound check");
  const { asker, model, drafted } = setup({ db, steps: [use(
    ["draft_reply", { itemId: open, instructions: "x".repeat(2001) }], ["draft_reply", {}], ["draft_reply", { itemId: open, extra: 1 }],
  ), answer("No.")] });
  await asker.ask("Reply", open);
  expect(drafted).toEqual([]);
  for (const r of results(model.calls.askStep[1]!)) expect(r).toMatchObject({ is_error: true });
  const schema = model.calls.askStep[0]!.tools.find((t) => t.name === "draft_reply")!.input_schema as { properties: { instructions: { maxLength: number } } };
  expect(schema.properties.instructions.maxLength).toBe(2000);
});

test("a failed draft is an error result with its sentence", async () => {
  const db = testDb();
  const open = seedMail(db, "Sound check");
  const { asker, model, seen } = setup({ db, draft: () => ({ ok: false, sentence: DRAFT_CAP }), steps: [use(["draft_reply", { itemId: open }]), answer(DRAFT_CAP)] });
  const turn = await asker.ask("Reply to this", open);
  const [r] = results(model.calls.askStep[1]!);
  expect(r).toMatchObject({ is_error: true });
  expect(r!.content).toContain(DRAFT_CAP);
  expect(turn).toMatchObject({ drafted: [], sources: [] });
  expect(seen.filter((e) => e.type === "view")).toHaveLength(0);
});

test("the open mail is named in the question, with its subject masked", async () => {
  const db = testDb();
  const open = seedMail(db, "Deposit to 4111 1111 1111 1111");
  const { asker, model } = setup({ db, steps: [use(["draft_reply", { itemId: open }]), answer("Done.")] });
  await asker.ask("Reply to this", open);
  const [now] = userText(model.calls.askStep[0]!);
  expect(now).toContain(`The owner has this mail open: itemId ${open}, subject ${JSON.stringify("Deposit to [CARD NUMBER]")}.`);
  expect(now).not.toContain("4111");
  expect(model.calls.askStep[1]).toBeDefined(); // the open mail counted as seen: the draft ran
});

test("an open item that is unknown or a task is ignored", async () => {
  const db = testDb();
  const task = "todohd:t-1";
  db.insert(items).values({ id: task, kind: "task", source_id: "todohd", area: "Studio", title: "Water the plants", last_activity_at: 1, state: "open" }).run();
  for (const id of ["mail:nope", task]) {
    const { asker, model, drafted } = setup({ db, steps: [use(["draft_reply", { itemId: id }]), answer("No.")] });
    const turn = await asker.ask("Reply to this", id);
    expect(userText(model.calls.askStep[0]!)[0]).toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg.");
    expect(drafted).toEqual([]);
    expect(turn.drafted).toEqual([]);
  }
});

test("draft_reply counts toward the eight rounds", async () => {
  const db = testDb();
  const open = seedMail(db, "Sound check");
  const { asker, model } = setup({ db, steps: Array.from({ length: 9 }, () => use(["draft_reply", { itemId: open }])) });
  expect(await asker.ask("Again?", open)).toMatchObject({ answer: ASK_SENTENCES.TOO_MANY, failed: true, drafted: [] });
  expect(model.calls.askStep).toHaveLength(8);
});

test("one question drafts at most three mails, and the fourth draft_reply is an error result", async () => {
  const db = testDb();
  const ids = ["Gig A", "Gig B", "Gig C", "Gig D"].map((t) => seedMail(db, t));
  const { asker, model, drafted } = setup({ db, steps: [use(["search_mail", { text: "gig" }]), use(...ids.map((id): [string, unknown] => ["draft_reply", { itemId: id }])), answer("Drafted three.")] });
  await asker.ask("Reply to every gig mail");
  expect(drafted.map(([id]) => id)).toEqual(ids.slice(0, 3));
  const out = results(model.calls.askStep[2]!);
  expect(out.slice(0, 3).every((r) => !("is_error" in r))).toBe(true);
  expect(out[3]).toMatchObject({ is_error: true, content: JSON.stringify({ error: "I can write at most three drafts for one question." }) });
});

test("a second draft_reply for the same mail in one round is an error result, and the draft runs once", async () => {
  const db = testDb();
  const open = seedMail(db, "Sound check");
  const { asker, model, drafted } = setup({ db, steps: [use(["draft_reply", { itemId: open }], ["draft_reply", { itemId: open, instructions: "shorter" }]), answer("Drafted.")] });
  expect((await asker.ask("Reply to this", open)).drafted).toEqual([open]);
  expect(drafted).toEqual([[open, undefined]]);
  const [first, second] = results(model.calls.askStep[1]!);
  expect(first).not.toHaveProperty("is_error");
  expect(second).toMatchObject({ is_error: true, content: JSON.stringify({ error: "That mail is already being drafted." }) });
});

test("the drafted mail's row comes first, whatever the brain lists", async () => {
  const db = testDb();
  const [a, b, c] = ["Gig A", "Gig B", "Gig C"].map((t) => seedMail(db, t));
  const open = seedMail(db, "Sound check");
  const { asker } = setup({ db, steps: [use(["search_mail", { text: "gig" }]), use(["draft_reply", { itemId: open }]), answer("Drafted.", [a!, b!, c!])] });
  const turn = await asker.ask("Reply to the sound check", open);
  expect(turn.items.map((i) => i.id)).toEqual([open, a, b]);
});

// Prepared changes: the owner confirms; the model never can.
const DYNASTY = APPS[1]!;
const { UNKNOWN_DONE: DYNASTY_UNKNOWN_DONE, NOT_LINKED: DYNASTY_NOT_LINKED } = appSentences(DYNASTY);
const ASSIGN: AppTool = { name: "assign_task", description: "Assign a team task.", input_schema: { type: "object" } };
const CHANGE: PreparedChange = { sentence: "Assign the Thandi Mokoena task to Sam Okafor.", action: "Assign task", input: { taskId: "secret-task-77", assignee: "sam" } };
const PREPARED_NOTE = "Nothing is done until the owner confirms.";
const dynasty = (o: Parameters<typeof fakeApp>[1] = {}) => fakeApp(DYNASTY, { tools: [ASSIGN], run: () => ({ change: CHANGE }), confirm: () => ({ done: "Assigned to Sam Okafor." }), ...o });
const prepare = (...more: Step[]): Step[] => [use(["dynasty_assign_task", { who: "Sam" }]), answer("It is ready for you to confirm."), ...more];
const changeOf = (asker: { state(): { turns: { change?: { id: string } }[] } }, n = 0) => asker.state().turns[n]!.change!;
const rowCounts = (db: Db) => {
  const raw = (db as unknown as { $client: import("bun:sqlite").Database }).$client;
  const names = raw.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  return Object.fromEntries(names.map(({ name }) => [name, raw.query<{ n: number }, []>(`SELECT count(*) AS n FROM "${name}"`).get()!.n]));
};

test("a prepared change is held, masked to the model, and on the turn as waiting", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: prepare() });
  const turn = await asker.ask("Give the Thandi task to Sam");
  expect(turn.change).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/), app: "dynasty", sentence: CHANGE.sentence, action: "Assign task", state: "waiting" });
  expect(turn.sources).toEqual(["dynasty"]);
  expect(d.calls.run).toEqual([["assign_task", { who: "Sam" }]]);
  const [result] = results(model.calls.askStep[1]!);
  expect(result).toMatchObject({ type: "tool_result", content: maskJson(JSON.stringify({ prepared: CHANGE.sentence, note: PREPARED_NOTE })) });
  expect(result).not.toHaveProperty("is_error");
  expect(JSON.stringify(model.calls.askStep)).not.toContain("secret-task-77"); // the checked input never reaches the model
  expect(d.calls.confirm).toEqual([]);
  expect(asker.state().turns[0]).toEqual(turn);
});

test("the sentence reaching the model is masked", async () => {
  const sentence = "Assign the task and pay into account 62123456789.";
  const { asker, model } = setup({ apps: [dynasty({ run: () => ({ change: { ...CHANGE, sentence } }) })], steps: prepare() });
  await asker.ask("Do it");
  const content = String(results(model.calls.askStep[1]!)[0]!.content);
  expect(content).toContain("[ACCOUNT NUMBER]");
  expect(content).not.toContain("62123456789");
});

test("a model tool call is never sent as a confirm", async () => {
  const d = dynasty();
  const { asker } = setup({ apps: [d], steps: [
    use(["dynasty_assign_task", { confirm: true, who: "Sam" }]), answer("Ready."),
    use(["dynasty_assign_task", { who: "Sam" }], ["dynasty_assign_task", { confirm: true }]), answer("Ready again."),
    answer("A third."), answer("A fourth."),
  ] });
  for (const q of ["One", "Two", "Three", "Four"]) await asker.ask(q);
  expect(d.calls.run.length).toBe(3);
  expect(d.calls.confirm).toEqual([]);
});

test("a second change in one question is refused to the model", async () => {
  const other = { ...CHANGE, sentence: "Assign the Lerato Dlamini task to Sam Okafor.", input: { taskId: "t2" } };
  const d = dynasty({ run: (_, input) => ({ change: (input as { n: number }).n === 1 ? CHANGE : other }) });
  const { asker, model } = setup({ apps: [d], steps: [use(["dynasty_assign_task", { n: 1 }], ["dynasty_assign_task", { n: 2 }]), answer("One is ready.")] });
  const turn = await asker.ask("Two tasks");
  const [first, second] = results(model.calls.askStep[1]!);
  expect(first).not.toHaveProperty("is_error");
  expect(second).toMatchObject({ content: JSON.stringify({ error: "Only one change can wait at a time." }), is_error: true });
  expect(second!.tool_use_id).not.toBe(first!.tool_use_id);
  expect(turn.change).toMatchObject({ sentence: CHANGE.sentence, state: "waiting" });
  await asker.ask("yes");
  expect(d.calls.confirm).toEqual([["assign_task", CHANGE.input]]);
});

test("a later question's change replaces the waiting one", async () => {
  const other = { ...CHANGE, sentence: "Assign the Lerato Dlamini task to Sam Okafor.", input: { taskId: "t2" } };
  let n = 0;
  const d = dynasty({ run: () => ({ change: ++n === 1 ? CHANGE : other }) });
  const { asker } = setup({ apps: [d], steps: [...prepare(), ...prepare()] });
  await asker.ask("First");
  const old = { ...changeOf(asker) };
  await asker.ask("Second");
  const [t1, t2] = asker.state().turns;
  expect(t1!.change).toMatchObject({ id: old.id, state: "replaced" });
  expect(t2!.change).toMatchObject({ sentence: other.sentence, state: "waiting" });
  await expect(asker.decide(old.id, true)).rejects.toBeInstanceOf(ChangeStale);
  await asker.decide(t2!.change!.id, true);
  expect(d.calls.confirm).toEqual([["assign_task", other.input]]);
});

test("spoken or typed yes confirms the newest turn's change without a model call", async () => {
  const d = dynasty();
  const { asker, model, seen } = setup({ apps: [d], steps: prepare() });
  await asker.ask("Give it to Sam");
  const calls = model.calls.askStep.length;
  seen.length = 0;
  const turn = await asker.ask("Yes, please.");
  expect(turn).toEqual({ question: "Yes, please.", answer: "Assigned to Sam Okafor.", sources: ["dynasty"], items: [], drafted: [] });
  expect(model.calls.askStep.length).toBe(calls);
  expect(d.calls.confirm).toEqual([["assign_task", CHANGE.input]]); // the stored, checked input
  expect(asker.state().turns.map((t) => t.change?.state)).toEqual(["done", undefined]);
  expect(seen).toEqual([{ type: "ask" }]);
  // typed with the button's own words
  const e = setup({ apps: [dynasty()], steps: prepare() });
  await e.asker.ask("Give it to Sam");
  expect((await e.asker.ask("assign task")).answer).toBe("Assigned to Sam Okafor.");
});

test("no leaves it", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: prepare() });
  await asker.ask("Give it to Sam");
  const calls = model.calls.askStep.length;
  const turn = await asker.ask("Not now");
  expect(turn).toEqual({ question: "Not now", answer: "I left it. Nothing was changed.", sources: [], items: [], drafted: [] });
  expect(model.calls.askStep.length).toBe(calls);
  expect(d.calls.confirm).toEqual([]);
  expect(asker.state().turns[0]!.change!.state).toBe("left");
});

test("yes after another question has been asked is an ordinary question", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: [...prepare(), answer("Two events."), answer("Nothing to confirm.")] });
  await asker.ask("Give it to Sam");
  await asker.ask("How many events?");
  const calls = model.calls.askStep.length;
  expect((await asker.ask("yes")).answer).toBe("Nothing to confirm.");
  expect(model.calls.askStep.length).toBe(calls + 1);
  expect(d.calls.confirm).toEqual([]);
  // the buttons still work
  expect(asker.state().turns[0]!.change!.state).toBe("waiting");
  expect((await asker.decide(changeOf(asker).id, true)).answer).toBe("Assigned to Sam Okafor.");
});

test("a phrase that merely starts with yes is an ordinary question", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: [...prepare(), answer("Four hundred.")] });
  await asker.ask("Give it to Sam");
  const calls = model.calls.askStep.length;
  await asker.ask("yes, and how many tickets");
  expect(model.calls.askStep.length).toBe(calls + 1);
  expect(d.calls.confirm).toEqual([]);
});

test("decide confirms and leaves by id; an old id throws ChangeStale; a second decide on the same change throws ChangeStale", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: [...prepare(), ...prepare()] });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  await expect(asker.decide("not-an-id", true)).rejects.toThrow(CHANGE_SENTENCES.STALE);
  const calls = model.calls.askStep.length;
  const turn = await asker.decide(id, true);
  expect(turn).toEqual({ question: "Assign task", answer: "Assigned to Sam Okafor.", sources: ["dynasty"], items: [], drafted: [] });
  expect(model.calls.askStep.length).toBe(calls);
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(ChangeStale);
  await expect(asker.decide(id, false)).rejects.toBeInstanceOf(ChangeStale);
  expect(d.calls.confirm).toHaveLength(1);
  // leave by id
  await asker.ask("And again");
  const left = await asker.decide(changeOf(asker, 2).id, false);
  expect(left).toEqual({ question: "Not now", answer: CHANGE_SENTENCES.LEFT, sources: [], items: [], drafted: [] });
  expect(asker.state().turns[2]!.change!.state).toBe("left");
  expect(d.calls.confirm).toHaveLength(1);
});

test("a spoken yes and a button press together confirm once", async () => {
  const d = dynasty();
  const { asker } = setup({ apps: [d], steps: prepare() });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  await asker.ask("yes");
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(ChangeStale);
  expect(d.calls.confirm).toHaveLength(1);
});

test("a refused confirm shows the app's sentence; a failing confirm shows UNKNOWN_DONE", async () => {
  const cases: [Parameters<typeof dynasty>[0], string, string[]][] = [
    [{ confirm: () => ({ refused: "Sam is on leave." }) }, "Sam is on leave.", ["dynasty"]],
    [{ confirm: () => new AppError(DYNASTY_UNKNOWN_DONE) }, DYNASTY_UNKNOWN_DONE, []],
    [{ confirm: () => new AppNotLinked(DYNASTY_NOT_LINKED) }, DYNASTY_NOT_LINKED, []],
    [{ confirm: () => new Error("secret detail") }, DYNASTY_UNKNOWN_DONE, []],
  ];
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const [o, sentence, sources] of cases) {
      const { asker } = setup({ apps: [dynasty(o)], steps: prepare() });
      await asker.ask("Give it to Sam");
      expect(await asker.decide(changeOf(asker).id, true)).toEqual({ question: "Assign task", answer: sentence, sources, items: [], drafted: [], failed: true });
      expect(asker.state().turns[0]!.change!.state).toBe("failed");
    }
  } finally { log.mockRestore(); }
});

test("the next question's note says what happened", async () => {
  const note = async (o: Parameters<typeof dynasty>[0], act: (a: { ask(q: string): Promise<unknown> }) => Promise<unknown>) => {
    const { asker, model } = setup({ apps: [dynasty(o)], steps: [...prepare(), answer("Fine.")] });
    await asker.ask("Give it to Sam");
    await act(asker);
    await asker.ask("What next?");
    return userText(model.calls.askStep.at(-1)!)[0];
  };
  expect(await note({ confirm: () => ({ done: "Assigned to Sam Okafor. Pay account 62123456789." }) }, (a) => a.ask("yes")))
    .toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. The owner confirmed the prepared change. Dynasty said: Assigned to Sam Okafor. Pay account [ACCOUNT NUMBER].");
  expect(await note({}, (a) => a.ask("no"))).toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. The owner left the prepared change.");
  expect(await note({ confirm: () => ({ refused: "Sam is on leave." }) }, (a) => a.ask("yes")))
    .toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. The owner confirmed the prepared change. Dynasty said: Sam is on leave.");
  expect(await note({ confirm: () => new AppError(DYNASTY_UNKNOWN_DONE) }, (a) => a.ask("yes")))
    .toBe(`Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg. The owner confirmed the prepared change. ${DYNASTY_UNKNOWN_DONE}`);
});

test("the note is given once, and the tools are not edited", async () => {
  const { asker, model } = setup({ apps: [dynasty()], steps: [...prepare(), answer("Fine."), answer("Again.")] });
  await asker.ask("Give it to Sam");
  await asker.ask("yes");
  await asker.ask("Next?");
  await asker.ask("And?");
  const [next, and] = model.calls.askStep.slice(-2);
  expect(userText(next!)[0]).toContain("The owner confirmed the prepared change.");
  expect(userText(and!)[0]).toBe("Now: 2026-12-17T19:30:00+02:00, Africa/Johannesburg.");
  expect(and!.tools).toEqual(model.calls.askStep[0]!.tools);
});

test("a question that fails after preparing keeps no change", async () => {
  const d = dynasty();
  const { asker, model } = setup({ apps: [d], steps: [use(["dynasty_assign_task", {}]), { ok: false, reason: "error" }, answer("Fresh.")] });
  const turn = await asker.ask("Give it to Sam");
  expect(turn).toEqual({ question: "Give it to Sam", answer: ASK_SENTENCES.MODEL_FAILED, sources: [], items: [], drafted: [], failed: true });
  expect(Object.hasOwn(turn, "change")).toBe(false);
  expect((await asker.ask("yes")).answer).toBe("Fresh."); // a new conversation: an ordinary question
  expect(model.calls.askStep).toHaveLength(3);
  expect(d.calls.confirm).toEqual([]);
});

test("a question that fails drops the change that was already waiting", async () => {
  const d = dynasty();
  const { asker } = setup({ apps: [d], steps: [...prepare(), { ok: false, reason: "refused" }] });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  await asker.ask("Something else");
  expect(asker.state().turns[0]!.change!.state).toBe("replaced");
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(ChangeStale);
  expect(d.calls.confirm).toEqual([]);
});

test("a change does not outlive its conversation: 15 minutes later nothing confirms", async () => {
  const d = dynasty();
  const { asker, clock, model } = setup({ apps: [d], steps: [...prepare(), answer("Ordinary.")] });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  clock.now = new Date(NOW.getTime() + 15 * MIN);
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(ChangeStale);
  expect((await asker.ask("yes")).answer).toBe("Ordinary.");
  expect(d.calls.confirm).toEqual([]);
  expect(model.calls.askStep).toHaveLength(3);
});

test("state() reports a waiting change as replaced once its conversation is 15 minutes old, and a later yes is an ordinary question", async () => {
  const d = dynasty();
  const { asker, clock } = setup({ apps: [d], steps: [...prepare(), answer("Ordinary.")] });
  await asker.ask("Give it to Sam");
  clock.now = new Date(NOW.getTime() + 15 * MIN - 1);
  expect(asker.state().turns[0]!.change!.state).toBe("waiting");
  clock.now = new Date(NOW.getTime() + 15 * MIN);
  expect(asker.state().turns[0]!.change!.state).toBe("replaced");
  expect((await asker.ask("yes")).answer).toBe("Ordinary.");
  expect(d.calls.confirm).toEqual([]);
});

test("nothing about a change reaches the database", async () => {
  const db = testDb();
  const before = rowCounts(db);
  const { asker } = setup({ db, apps: [dynasty()], steps: [...prepare(), ...prepare()] });
  await asker.ask("Give it to Sam");
  expect(rowCounts(db)).toEqual(before);
  await asker.ask("yes");
  await asker.ask("Again");
  await asker.decide(changeOf(asker, 2).id, false);
  expect(rowCounts(db)).toEqual(before);
});

test("state returns copies, so a later decision does not change a turn already held", async () => {
  const { asker } = setup({ apps: [dynasty()], steps: prepare() });
  const asked = await asker.ask("Give it to Sam");
  const held = asker.state().turns[0]!;
  await asker.ask("yes");
  expect(held.change!.state).toBe("waiting");
  expect(asked.change!.state).toBe("waiting");
  expect(asker.state().turns[0]!.change!.state).toBe("done");
  held.change!.state = "left"; // a caller's edit changes nothing inside
  expect(asker.state().turns[0]!.change!.state).toBe("done");
});

test("while a question runs, ask and decide throw AskBusy and confirm nothing", async () => {
  const d = dynasty();
  const step = deferred();
  const { asker } = setup({ apps: [d], steps: [...prepare(), step.promise] });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  const running = asker.ask("Something else");
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(AskBusy);
  await expect(asker.ask("yes")).rejects.toBeInstanceOf(AskBusy);
  expect(d.calls.confirm).toEqual([]);
  step.resolve(answer("Done."));
  await running;
});

test("while a confirmation runs, a second decision or question throws AskBusy and the app is called once", async () => {
  const gate = Promise.withResolvers<ConfirmResult>();
  const d = dynasty({ confirm: () => gate.promise });
  const { asker } = setup({ apps: [d], steps: prepare() });
  await asker.ask("Give it to Sam");
  const id = changeOf(asker).id;
  const first = asker.decide(id, true);
  expect(asker.state().pending).toBe("Assign task");
  await expect(asker.decide(id, true)).rejects.toBeInstanceOf(AskBusy);
  await expect(asker.ask("yes")).rejects.toBeInstanceOf(AskBusy);
  gate.resolve({ done: "Assigned." });
  expect((await first).answer).toBe("Assigned.");
  expect(d.calls.confirm).toHaveLength(1);
  expect(asker.state().pending).toBeNull();
});
