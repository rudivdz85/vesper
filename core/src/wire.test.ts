import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { briefs, drafts, items, jobs, mailboxes, messages, reviews, sources } from "./db/schema";
import { testDb } from "./db/testing";
import { createEvents, type VesperEvent } from "./events";
import type { OpenSession } from "./mail/collect";
import type { Secrets } from "./secrets";
import { fakeSession } from "./mail/fake-session";
import { createFakeModel } from "./model/fake";
import type { TodoClient, TodoTask } from "./tasks/types";
import { createSecrets } from "./secrets";
import { putSettings } from "./settings";
import { wire } from "./wire";

const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const ms = (s: string) => at(s).getTime();
const mail = (date: Date, subject = "Hello") => Buffer.from([
  "From: Sam Okafor <sam@example.test>", "To: Jo Mensah <jo@example.test>", `Subject: ${subject}`, `Date: ${date.toUTCString()}`,
  `Message-ID: <${subject.replaceAll(" ", "-")}@example.test>`, "Content-Type: text/plain; charset=utf-8", "", "Body text.",
].join("\r\n"));

const noTasks: TodoClient = { fetchTasks: async () => ({ open: [], completed: [] }), addTask: async () => ({ id: "x" }), completeTask: async () => "ok" };
const aTask: TodoTask = { id: "a", content: "Water the plants", project: "Home", priority: 4, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null };

function setup(o: { todo?: TodoClient; boxes?: string[]; open?: OpenSession; secrets?: Record<string, string>; holder?: Secrets; collectTimeoutMs?: number; model?: ReturnType<typeof createFakeModel>; now?: () => Date } = {}) {
  const db = testDb();
  for (const id of o.boxes ?? ["m1", "m2"]) {
    db.insert(mailboxes).values({ id, address: `${id}@example.test`, label: id, area: "Home", kind: "password", added_at: 0 }).run();
  }
  const events = createEvents();
  const seen: VesperEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const model = o.model ?? createFakeModel();
  const secrets = o.holder ?? createSecrets(o.secrets ?? { "mail:m1": "pw-one", "mail:m2": "pw-two" });
  const w = wire({
    db, model, events, secrets, todo: o.todo ?? noTasks, now: o.now ?? (() => at("10:00")), collectTimeoutMs: o.collectTimeoutMs,
    open: o.open ?? (async () => { throw new Error("no server"); }),
  });
  return { db, model, seen, secrets, tick: w.tick };
}
const source = (db: ReturnType<typeof testDb>, id: string) => db.select().from(sources).where(eq(sources.id, id)).get();
const briefKinds = (db: ReturnType<typeof testDb>) => db.select().from(briefs).all().map((b) => b.kind);
// One mailbox that reads, and an AI key: what a brief needs before it runs.
const ready = (o: Parameters<typeof setup>[0] = {}) => setup({ boxes: ["m1"], open: fakeSession().open, secrets: { "mail:m1": "pw", anthropic: "k" }, ...o });

test("with every mailbox failing the tick still completes and nothing interrupts", async () => {
  const { db, seen, tick } = setup();
  await tick(at("10:00"));
  for (const id of ["mail:m1", "mail:m2"]) {
    expect(source(db, id)!.failing_since).toBe(ms("10:00"));
    expect(source(db, id)!.last_error).toBe("no server");
  }
  expect(seen.some((e) => e.type === "interrupt")).toBe(false);
  expect(seen).toContainEqual({ type: "view" });
});

test("a mailbox that hangs does not stop the other mailbox, the sort or the view event", async () => {
  const fake = fakeSession();
  fake.add(mail(at("09:55")), at("09:55"));
  const open: OpenSession = (box, secret) => (box.id === "m1" ? new Promise(() => {}) : fake.open(box, secret));
  const { db, seen, tick } = setup({ open, collectTimeoutMs: 20 });
  await tick(at("10:00"));
  expect(source(db, "mail:m1")!.last_error).toBe("timeout");
  expect(source(db, "mail:m1")!.failing_since).toBe(ms("10:00"));
  expect(source(db, "mail:m2")!.failing_since).toBeNull();
  const stored = db.select().from(items).where(eq(items.source_id, "mail:m2")).all();
  expect(stored).toHaveLength(1);
  expect(stored[0]!.sort_kind).not.toBeNull(); // sorted after the collection
  expect(seen).toContainEqual({ type: "view" });
});

test("a mailbox with no secret is marked failed without opening a session", async () => {
  let opened = 0;
  const { db, tick } = setup({ boxes: ["m1"], secrets: {}, open: async () => { opened++; throw new Error("unreachable"); } });
  await tick(at("10:00"));
  expect(opened).toBe(0);
  expect(source(db, "mail:m1")!.last_error).toBe("no secret");
  expect(source(db, "mail:m1")!.failing_since).toBe(ms("10:00"));
});

test("newly sorted urgent mail interrupts, from the ids the sorter returned", async () => {
  const fake = fakeSession();
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "m1", area: "Home", kind: "password", added_at: 0 }).run();
  putSettings(db, { setupCompletedAt: ms("2026-12-01 08:00") });
  const events = createEvents();
  const seen: VesperEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const model = createFakeModel({
    sort: (inputs) => ({ ok: true, value: inputs.map((i) => ({ itemId: i.itemId, kind: "needs_reply", urgency: "now", area: i.area, summary: "Reply today", nextStep: "Reply.", confidence: 0.9 })) }),
  });
  const { tick } = wire({ db, model, events, secrets: createSecrets({ "mail:m1": "pw" }), open: fake.open, todo: noTasks, now: () => at("2026-12-14 10:00") });
  await tick(at("2026-12-14 09:00")); // first read: sets the cursor on an empty inbox
  fake.add(mail(at("2026-12-14 09:58"), "Urgent thing"), at("2026-12-14 09:58"));
  await tick(at("2026-12-14 10:00"));
  expect(seen.filter((e) => e.type === "interrupt")).toEqual([
    { type: "interrupt", itemId: expect.any(String), title: "Sam Okafor", body: "Reply today" },
  ]);
});

test("the morning brief does nothing once the evening time has passed", async () => {
  const { db, model, seen, tick } = ready();
  await tick(at("19:00"));
  expect(briefKinds(db)).toEqual(["evening"]);
  expect(model.calls.brief.map((b) => b.kind)).toEqual(["evening"]);
  expect(seen).toContainEqual({ type: "brief", kind: "evening" });
  expect(seen.filter((e) => e.type === "view").length).toBeGreaterThanOrEqual(2); // mail and the evening brief
});

test("the morning brief runs in the morning, and the jobs use the settings times", async () => {
  const { db, tick } = ready();
  await tick(at("07:30"));
  expect(briefKinds(db)).toEqual(["morning"]);
  putSettings(db, { eveningBrief: "20:00" });
  await tick(at("19:00"));
  expect(briefKinds(db)).toEqual(["morning"]); // evening not due yet
  await tick(at("20:00"));
  expect(briefKinds(db)).toEqual(["morning", "evening"]);
});

test("a mailbox whose earlier collect is still pending is not opened again and is marked timeout again", async () => {
  let opened = 0, giveUp!: (e: Error) => void;
  const open: OpenSession = () => { opened++; return new Promise((_, reject) => { giveUp = reject; }); };
  const { db, tick } = setup({ boxes: ["m1"], open, collectTimeoutMs: 20 });
  await tick(at("10:00"));
  expect(opened).toBe(1);
  db.update(sources).set({ last_error: "something else" }).where(eq(sources.id, "mail:m1")).run();
  await tick(at("10:05"));
  expect(opened).toBe(1);
  expect(source(db, "mail:m1")!.last_error).toBe("timeout");
  giveUp(new Error("late")); // the abandoned collect finally settles
  await new Promise((r) => setTimeout(r, 0));
  await tick(at("10:10"));
  expect(opened).toBe(2);
});

test("a collect that rejects still lets the sort and the view event happen", async () => {
  const fake = fakeSession();
  fake.add(mail(at("09:55")), at("09:55"));
  // The secrets holder itself fails for m1, so its collect step rejects instead of marking a failure.
  const real = createSecrets({ "mail:m2": "pw-two" });
  const holder: Secrets = { ...real, get: (k) => { if (k === "mail:m1") throw new Error("holder broke"); return real.get(k); } };
  const { db, seen, tick } = setup({ open: fake.open, holder });
  await tick(at("10:00"));
  expect(db.select().from(items).where(eq(items.source_id, "mail:m2")).all()[0]!.sort_kind).not.toBeNull();
  expect(seen).toContainEqual({ type: "view" });
});

test("retention registered at 03:00 clears old text through tick", async () => {
  const { db, tick } = setup({ boxes: [] });
  db.insert(items).values({ id: "i", kind: "mail", source_id: "mail:x", title: "S", summary: "kept", last_activity_at: 1 }).run();
  db.insert(messages).values({
    item_id: "i", mailbox_id: "x", uid: 1, message_id: "<i@example.test>", from_address: "sam@example.test", subject: "S",
    received_at: ms("2026-12-14 03:00") - 91 * 86_400_000, text: "Body", attachments: [], flags: [],
  }).run();
  await tick(at("02:59"));
  expect(db.select().from(messages).get()!.text).toBe("Body");
  await tick(at("03:00"));
  expect(db.select().from(messages).get()!.text).toBeNull();
});

test("a changed mailFetchMinutes changes the next interval", async () => {
  const { db, tick } = setup({ boxes: [] });
  const next = () => db.select().from(jobs).where(eq(jobs.name, "mail")).get()!.next_run;
  await tick(at("10:00"));
  expect(next()).toBe(ms("10:05"));
  putSettings(db, { mailFetchMinutes: 30 });
  await tick(at("10:05"));
  expect(next()).toBe(ms("10:35"));
  await tick(at("10:20")); // not due: the interval is now 30 minutes
  expect(next()).toBe(ms("10:35"));
});

test("the tasks job reads TodoHD every 5 minutes and sends a view event only when something changed", async () => {
  let open = [aTask];
  const todo = { ...noTasks, fetchTasks: async () => ({ open, completed: [] }) };
  const { db, seen, tick } = setup({ boxes: [], todo });
  const views = () => seen.filter((e) => e.type === "view").length;
  await tick(at("10:00"));
  expect(db.select().from(items).all().map((i) => i.id)).toEqual(["task:a"]);
  expect(source(db, "todohd")!.last_ok_at).toBe(ms("10:00"));
  expect(db.select().from(jobs).where(eq(jobs.name, "tasks")).get()!.next_run).toBe(ms("10:05"));
  const first = views(); // the mail job's, and the tasks job's for the new item
  await tick(at("10:05")); // nothing changed in TodoHD: only the mail job's event
  expect(views() - first).toBe(1);
  open = [];
  await tick(at("10:10")); // the task is gone: the mail job's event and the tasks job's
  expect(views() - first).toBe(3);
  expect(db.select().from(items).all()[0]!.state).toBe("done");
});

test("the tasks job asks with the time the request is sent, not the time the tick began", async () => {
  const todo = { ...noTasks, fetchTasks: async () => ({ open: [aTask], completed: [] }) };
  const { db, tick } = setup({ boxes: [], todo }); // the job's clock reads 10:00
  await tick(at("09:00"));
  db.update(items).set({ state: "done", state_changed_at: ms("09:58") }).where(eq(items.id, "task:a")).run();
  await tick(at("09:56")); // the tick began at 09:56; the request left at 10:00, after the 09:58 Done: a browser tab undid it in TodoHD
  expect(db.select().from(items).get()!.state).toBe("open");
});

// A tick every minute from one time to another, as the scheduler ticks while the Mac is awake.
const minutes = (from: string, to: string) => Array.from({ length: (ms(to) - ms(from)) / 60_000 + 1 }, (_, i) => new Date(ms(from) + i * 60_000));
const briefRun = (db: ReturnType<typeof testDb>, name = "brief.morning") => db.select().from(jobs).where(eq(jobs.name, name)).get()?.last_run ?? null;

test("the brief does not run, and is not recorded as run, without an AI key or without a mailbox", async () => {
  const noBox = setup({ boxes: [], secrets: { anthropic: "k" } });
  await noBox.tick(at("07:00"));
  expect([briefKinds(noBox.db), briefRun(noBox.db), noBox.model.calls.brief.length]).toEqual([[], null, 0]);
  const noKey = ready({ secrets: { "mail:m1": "pw" } });
  await noKey.tick(at("07:00"));
  expect([briefKinds(noKey.db), briefRun(noKey.db)]).toEqual([[], null]);
  noKey.secrets.set("anthropic", "k");
  await noKey.tick(at("07:01"));
  expect(briefKinds(noKey.db)).toEqual(["morning"]);
});

test("the brief waits while the mail job is still running from an earlier tick", async () => {
  const fake = fakeSession();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { db, model, tick } = ready({ open: async (box, secret) => { await gate; return fake.open(box, secret); } });
  const first = tick(at("07:00")); // the mail job hangs on the server
  await tick(at("07:01")); // mail is skipped as running; the brief must not overtake it
  expect([briefKinds(db), model.calls.brief.length]).toEqual([[], 0]);
  release();
  await first;
  expect(briefKinds(db)).toEqual(["morning"]);
});

test("the brief waits for a fresh read from at least one mailbox, then after 30 minutes runs with what there is", async () => {
  const broken = setup({ boxes: ["m1"], secrets: { "mail:m1": "pw", anthropic: "k" } }); // every open fails
  for (const t of minutes("07:00", "07:29")) await broken.tick(t);
  expect(briefKinds(broken.db)).toEqual([]);
  await broken.tick(at("07:30"));
  expect(briefKinds(broken.db)).toEqual(["morning"]);

  const fake = fakeSession();
  const oneBroken = setup({ secrets: { "mail:m1": "pw", "mail:m2": "pw", anthropic: "k" }, open: (box, secret) => (box.id === "m1" ? Promise.reject(new Error("down")) : fake.open(box, secret)) });
  await oneBroken.tick(at("07:00"));
  expect(briefKinds(oneBroken.db)).toEqual(["morning"]); // one broken mailbox holds nothing up
});

test("after a wake the brief waits for the mail job's read, not an old one", async () => {
  const fake = fakeSession();
  let up = true;
  const { db, tick } = ready({ open: (box, secret) => (up ? fake.open(box, secret) : Promise.reject(new Error("no network"))) });
  await tick(at("06:00")); // read an hour before, then the lid closes
  up = false;
  await tick(at("07:00"));
  expect(briefKinds(db)).toEqual([]);
  up = true;
  await tick(at("07:05"));
  expect(briefKinds(db)).toEqual(["morning"]);
});

test("a model error stores nothing and is tried again at most every 5 minutes; after 30 minutes the fallback is stored", async () => {
  const model = createFakeModel({ brief: () => ({ ok: false, reason: "error" }) });
  const { db, tick } = ready({ model });
  for (const t of minutes("07:00", "07:29")) await tick(t);
  expect(model.calls.brief.length).toBe(6); // 07:00, 07:05, 07:10, 07:15, 07:20 and 07:25
  expect(briefKinds(db)).toEqual([]);
  expect(briefRun(db)).toBeNull();
  await tick(at("07:30"));
  expect(briefKinds(db)).toEqual(["morning"]);
  expect(db.select().from(briefs).get()!.summary).toBe("I could not write a summary this time.");
  expect(briefRun(db)).toBe(ms("07:30"));
});

test("the other jobs keep running while the brief waits", async () => {
  let reads = 0;
  const todo = { ...noTasks, fetchTasks: async () => { reads++; return { open: [], completed: [] }; } };
  const { db, tick } = setup({ boxes: ["m1"], secrets: { "mail:m1": "pw", anthropic: "k" }, todo });
  await tick(at("07:00"));
  await tick(at("07:05"));
  expect(reads).toBe(2);
  expect(briefKinds(db)).toEqual([]);
});

test("the brief is stamped with the clock when its candidates are read, not the tick's start", async () => {
  const { db, tick } = ready({ now: () => at("07:02") });
  await tick(at("07:00"));
  expect(db.select().from(briefs).get()!.created_at).toBe(ms("07:02"));
});

test("time asleep does not count towards the 30 minutes: a short wake before a sleep still gives a real brief", async () => {
  const fake = fakeSession();
  let up = false;
  const model = createFakeModel({ brief: () => (up ? { ok: true, value: { summary: "Here is what is open.", firstItemId: null, needsYou: [] } } : { ok: false, reason: "error" }) });
  const { db, tick } = ready({ model, open: (box, secret) => (up ? fake.open(box, secret) : Promise.reject(new Error("no network"))) });
  await tick(at("07:05")); // awake for a minute with no network, then asleep
  await tick(at("08:30")); // the lid opens and Wi-Fi needs a few seconds
  expect(briefKinds(db)).toEqual([]);
  up = true;
  for (const t of minutes("08:31", "08:35")) await tick(t);
  expect(db.select().from(briefs).all().map((b) => b.summary)).toEqual(["Here is what is open."]);
});

test("a model that is down all morning, with slow calls, still ends at 30 minutes with one fallback", async () => {
  let clock = at("07:00");
  const model = createFakeModel({ brief: () => { clock = new Date(clock.getTime() + 3 * 60_000); return { ok: false, reason: "error" }; } });
  const { db, tick } = ready({ model, now: () => clock });
  // While a call runs the brief job is skipped, so the next tick that reaches it comes when the call has ended.
  for (let t = at("07:00"); t <= at("08:00") && briefKinds(db).length === 0;) {
    clock = t;
    await tick(t);
    t = clock > t ? clock : new Date(t.getTime() + 60_000);
  }
  expect(db.select().from(briefs).all().map((b) => b.summary)).toEqual(["I could not write a summary this time."]);
  expect(clock.getTime()).toBeLessThanOrEqual(ms("07:36")); // the last try began by 07:33
});

test("a brief that runs across midnight is stored for the tick's day, not the next", async () => {
  const { db, tick } = ready({ now: () => at("2026-12-15 00:00") });
  await tick(at("23:59"));
  expect(db.select().from(briefs).all().map((b) => [b.kind, b.for_date])).toEqual([["evening", "2026-12-14"]]);
});

test("the drafts job runs after the mail read in the same tick, and waits while mail is running", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { db, model, seen, tick } = ready({ open: async () => { await gate; throw new Error("no server"); } });
  db.update(mailboxes).set({ sent_read_at: 1 }).run();
  db.insert(items).values({ id: "a", kind: "mail", source_id: "mail:m1", title: "A", last_activity_at: ms("09:00"), sort_kind: "needs_reply", urgency: "now", confidence: 0.9, sorted_at: ms("09:00") }).run();
  db.insert(messages).values({ item_id: "a", mailbox_id: "m1", uid: 1, message_id: "a@example.test", from_address: "sam@example.test", subject: "A", received_at: ms("09:00"), text: "Can you?", attachments: [], flags: [] }).run();
  const first = tick(at("10:00")); // the mail job hangs on the server, then fails and leaves the seeded mail alone
  await tick(at("10:01")); // mail is skipped as running; drafts waits and is not recorded as run
  expect(model.calls.draft).toEqual([]);
  expect(db.select().from(jobs).all().map((j) => j.name)).not.toContain("drafts");
  release();
  await first;
  expect(db.select().from(drafts).all().map((d) => [d.item_id, d.body])).toEqual([["a", "Fake draft."]]);
  expect(db.select().from(jobs).all().map((j) => j.name)).toContain("drafts");
  expect(seen.at(-1)).toEqual({ type: "view" });
});

test("a brief makes the drafts job due, so it runs in the same tick without waiting for the next mail read", async () => {
  const { db, model, tick } = ready();
  putSettings(db, { morningBrief: "10:02" });
  await tick(at("10:00")); // mail and drafts run; drafts is next due at 10:05
  db.update(mailboxes).set({ sent_read_at: 1 }).run();
  db.insert(items).values({ id: "a", kind: "mail", source_id: "mail:m1", title: "A", last_activity_at: ms("09:00"), sort_kind: "needs_reply", urgency: "now", confidence: 0.9, sorted_at: ms("09:00") }).run();
  db.insert(messages).values({ item_id: "a", mailbox_id: "m1", uid: 1, message_id: "a@example.test", from_address: "sam@example.test", subject: "A", received_at: ms("09:00"), text: "Can you?", attachments: [], flags: [] }).run();
  await tick(at("10:02")); // mail is not due; the brief is
  expect(briefKinds(db)).toEqual(["morning"]);
  expect(db.select().from(drafts).all().map((d) => [d.item_id, d.body])).toEqual([["a", "Fake draft."]]);
  expect(db.select().from(jobs).where(eq(jobs.name, "drafts")).get()!.next_run).toBe(ms("10:07"));
});

const SUNDAY = "2026-12-20"; // a Sunday
const reviewDates = (db: ReturnType<typeof testDb>) => db.select().from(reviews).all().map((r) => r.for_date);
const storeEvening = (db: ReturnType<typeof testDb>, date: string) =>
  db.insert(briefs).values({ kind: "evening", for_date: date, summary: "Evening.", needs_you: [], created_at: 0 }).run();

test("the review runs once on Sunday after the evening brief is stored", async () => {
  const { db, tick } = ready({ now: () => at(`${SUNDAY} 19:00`) });
  await tick(at(`${SUNDAY} 19:00`)); // the brief is written first in the tick, then the review
  expect(briefKinds(db)).toEqual(["evening"]);
  expect(reviewDates(db)).toEqual([SUNDAY]);
  await tick(at(`${SUNDAY} 19:30`));
  expect(reviewDates(db)).toEqual([SUNDAY]);
});

test("the review sends its own view event when it stores a review", async () => {
  const { db, seen, tick } = setup({ now: () => at(`${SUNDAY} 19:00`) }); // no AI key: the brief is not what sends the event
  await tick(at(`${SUNDAY} 18:59`)); // mail runs; the evening time has not come
  storeEvening(db, SUNDAY);
  const views = () => seen.filter((e) => e.type === "view").length;
  const before = views();
  await tick(at(`${SUNDAY} 19:00`)); // only the review is due
  expect(reviewDates(db)).toEqual([SUNDAY]);
  expect(views()).toBe(before + 1);
});

test("the review waits while the Sunday evening brief is not stored, then runs", async () => {
  const { db, tick } = setup({ now: () => at(`${SUNDAY} 19:00`) }); // no AI key: the brief cannot run
  await tick(at(`${SUNDAY} 19:00`));
  expect(reviewDates(db)).toEqual([]);
  expect(db.select().from(jobs).all().map((j) => j.name)).not.toContain("review");
  storeEvening(db, "2026-12-13"); // last week's brief does not count
  await tick(at(`${SUNDAY} 19:01`));
  expect(reviewDates(db)).toEqual([]);
  storeEvening(db, SUNDAY);
  await tick(at(`${SUNDAY} 19:02`));
  expect(reviewDates(db)).toEqual([SUNDAY]);
});

test("on any other day the review does nothing", async () => {
  const { db, tick } = ready({ now: () => at("2026-12-21 19:00") });
  await tick(at("2026-12-21 19:00")); // a Monday
  expect(briefKinds(db)).toEqual(["evening"]);
  expect(reviewDates(db)).toEqual([]);
  expect(db.select().from(jobs).all().map((j) => j.name)).toContain("review");
});

test("a Sunday without an evening brief gets no review on the Monday after", async () => {
  const { db, tick } = setup({ now: () => at(`${SUNDAY} 19:00`) }); // no AI key: the brief never runs
  await tick(at(`${SUNDAY} 19:00`));
  await tick(at("2026-12-21 19:00"));
  expect(reviewDates(db)).toEqual([]);
});

test("a restart on Sunday evening does not run a second review", async () => {
  const db = testDb();
  storeEvening(db, SUNDAY);
  const mk = () => wire({ db, model: createFakeModel(), events: createEvents(), secrets: createSecrets({}), todo: noTasks,
    open: async () => { throw new Error("no server"); }, now: () => at(`${SUNDAY} 19:00`) });
  await mk().tick(at(`${SUNDAY} 19:00`));
  db.delete(jobs).where(eq(jobs.name, "review")).run(); // the job looks due again: only runReview's own day guard stops a second one
  await mk().tick(at(`${SUNDAY} 19:01`));
  expect(reviewDates(db)).toEqual([SUNDAY]);
});
