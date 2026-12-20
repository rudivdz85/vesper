import { desc, eq } from "drizzle-orm";
import { expect, test } from "bun:test";
import { nextBriefAt, runBrief } from "./brief";
import type { Db, ItemRow } from "./db/open";
import { briefs, calendar_events, corrections, items, learned_rules, messages } from "./db/schema";
import { testDb } from "./db/testing";
import { createFakeModel } from "./model/fake";
import type { BriefOutput } from "./model/types";
import { buildView } from "./rank";
import { DEFAULTS, putSettings } from "./settings";

const MIN = 60_000, HOUR = 60 * MIN;
const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const now = at("07:00");
const ACCOUNT = "12345678901";

function seedMail(db: Db, id: string, o: Partial<ItemRow> = {}) {
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:m1", area: "Events", title: `title ${id}`, from_name: "Sam Okafor", from_address: "sam@example.test",
    last_activity_at: at("06:00").getTime(), sort_kind: "needs_reply", urgency: "today", summary: `line ${id}`, confidence: 0.9, sorted_at: at("06:00").getTime(), ...o,
  }).run();
}
// a to e are equal; `top` is one level above them.
function seedSix(db: Db, top: string) {
  for (const id of ["a", "b", "c", "d", "e", "f"]) seedMail(db, id, id === top ? { urgency: "now" } : {});
}
const latestBrief = (db: Db) => db.select().from(briefs).orderBy(desc(briefs.id)).get()!;
const answer = (o: Partial<BriefOutput> = {}) => () => ({ ok: true as const, value: { summary: "S", firstItemId: null, needsYou: [], ...o } });
const n = (itemId: string) => ({ itemId, line: `model line ${itemId}` });
const setup = () => {
  const db = testDb();
  const events: unknown[] = [];
  return { db, events, emit: (e: unknown) => void events.push(e) };
};

test("once per day and kind", async () => {
  const { db, events, emit } = setup();
  const model = createFakeModel();
  seedMail(db, "a");
  await runBrief(db, model, "morning", now, emit);
  await runBrief(db, model, "morning", at("2026-12-14 09:00"), emit);
  expect(db.select().from(briefs).all()).toHaveLength(1);
  expect(model.calls.brief).toHaveLength(1);
  expect(events).toEqual([{ type: "brief", kind: "morning" }]);
  expect(latestBrief(db).for_date).toBe("2026-12-14");
  // another kind, and another day, are separate briefs
  await runBrief(db, model, "evening", at("18:00"), emit);
  await runBrief(db, model, "morning", at("2026-12-15 07:00"), emit);
  expect(db.select().from(briefs).all()).toHaveLength(3);
});

test("a second call reopens nothing", async () => {
  const { db, emit } = setup();
  await runBrief(db, createFakeModel(), "morning", now, emit);
  seedMail(db, "x", { state: "later", later_until: now.getTime() - 1 });
  await runBrief(db, createFakeModel(), "morning", now, emit);
  expect(db.select().from(items).where(eq(items.id, "x")).get()!.state).toBe("later");
});

test("later items come back", async () => {
  const { db, emit } = setup();
  seedMail(db, "due", { state: "later", later_until: now.getTime() - 1 });
  seedMail(db, "not yet", { state: "later", later_until: now.getTime() + HOUR });
  await runBrief(db, createFakeModel(), "morning", now, emit);
  const due = db.select().from(items).where(eq(items.id, "due")).get()!;
  expect([due.state, due.state_changed_at, due.later_until]).toEqual(["open", now.getTime(), null]);
  expect(db.select().from(items).where(eq(items.id, "not yet")).get()!.state).toBe("later");
});

test("the answer is checked", async () => {
  const { db, emit } = setup();
  seedSix(db, "f");
  const model = createFakeModel({ brief: answer({ firstItemId: "ghost", needsYou: [n("a"), n("a"), n("ghost"), n("b"), n("c"), n("d"), n("e"), n("f")] }) });
  await runBrief(db, model, "morning", now, emit);
  const b = latestBrief(db);
  expect(b.first_item_id).toBe("f");
  expect(b.needs_you.map((x) => x.itemId)).toEqual(["a", "b", "c", "d", "e"]);
  expect(b.needs_you[0]).toEqual(n("a"));
  expect(b.summary).toBe("S");
});

test("the first item is dropped from needs you, and a null first item is replaced", async () => {
  const { db, emit } = setup();
  seedSix(db, "a");
  const model = createFakeModel({ brief: answer({ firstItemId: null, needsYou: [n("a"), n("a"), n("ghost"), n("b"), n("c"), n("d"), n("e"), n("f")] }) });
  await runBrief(db, model, "morning", now, emit);
  const b = latestBrief(db);
  expect(b.first_item_id).toBe("a");
  expect(b.needs_you.map((x) => x.itemId)).toEqual(["b", "c", "d", "e", "f"]);
});

test("a valid first item is kept", async () => {
  const { db, emit } = setup();
  seedSix(db, "a");
  await runBrief(db, createFakeModel({ brief: answer({ firstItemId: "c", needsYou: [n("a"), n("c")] }) }), "morning", now, emit);
  expect(latestBrief(db).first_item_id).toBe("c");
  expect(latestBrief(db).needs_you.map((x) => x.itemId)).toEqual(["a"]);
});

test("no candidates gives no first item and an empty list", async () => {
  const { db, events, emit } = setup();
  await runBrief(db, createFakeModel({ brief: answer({ firstItemId: "ghost", needsYou: [n("ghost")] }) }), "morning", now, emit);
  expect([latestBrief(db).first_item_id, latestBrief(db).needs_you]).toEqual([null, []]);
  expect(events).toHaveLength(1);
});

test("a model failure still gives a brief", async () => {
  const { db, events, emit } = setup();
  seedMail(db, "a", { urgency: "now" });
  seedMail(db, "b");
  seedMail(db, "c", { summary: "the c line" });
  const expected = buildView(db, now);
  await runBrief(db, createFakeModel({ brief: () => ({ ok: false, reason: "refused" }) }), "morning", now, emit);
  const b = latestBrief(db);
  expect(b.summary).toBe("I could not write a summary this time.");
  expect(b.first_item_id).toBe(expected.first!.id);
  expect(b.needs_you).toEqual(expected.needsYou.map((i) => ({ itemId: i.id, line: i.line })));
  expect(b.needs_you.length).toBeGreaterThan(0);
  expect(b.needs_you.find((x) => x.itemId === "c")!.line).toBe("the c line");
  expect(events).toEqual([{ type: "brief", kind: "morning" }]);
});

test("the model gets 30 candidates, today's calendar and the priorities", async () => {
  const { db, emit } = setup();
  putSettings(db, { priorities: "Ship the launch." });
  for (let i = 0; i < 35; i++) seedMail(db, `m${String(i).padStart(2, "0")}`);
    db.insert(calendar_events).values([
    { id: "e1", title: "Standup", starts_at: at("09:00").getTime(), ends_at: at("10:00").getTime(), calendar: "Work", all_day: 0 },
    { id: "e2", title: "Holiday", starts_at: at("00:00").getTime(), ends_at: at("2026-12-15 00:00").getTime(), calendar: null, all_day: 1 },
    { id: "e3", title: "Tomorrow", starts_at: at("2026-12-15 09:00").getTime(), ends_at: at("2026-12-15 10:00").getTime(), calendar: "Work", all_day: 0 },
  ]).run();
  const model = createFakeModel();
  await runBrief(db, model, "morning", now, emit);
  const input = model.calls.brief[0]!;
  expect(input.candidates).toHaveLength(30);
  expect(input.candidates[0]).toEqual({ itemId: input.candidates[0]!.itemId, kind: "mail", area: "Events", title: expect.stringContaining("title"), line: expect.stringContaining("line"), urgency: "today" });
  expect(input.calendar).toEqual([{ title: "Holiday", startsAt: "all day", calendar: "" }, { title: "Standup", startsAt: "09:00", calendar: "Work" }]);
  expect(input.priorities).toBe("Ship the launch.");
  expect(input.now).toBe("Monday 2026-12-14 07:00");
  expect(input.kind).toBe("morning");
});

test("a mail candidate carries when its newest message arrived; a task carries none", async () => {
  const { db, emit } = setup();
  seedMail(db, "a", { urgency: "now" });
  for (const [uid, when] of [[1, "2026-12-11 08:15"], [2, "2026-12-12 16:40"]] as const) {
    db.insert(messages).values({
      item_id: "a", mailbox_id: "m1", uid, message_id: `<${uid}@example.test>`, from_name: "Sam Okafor", from_address: "sam@example.test",
      subject: "Hello", received_at: at(when).getTime(), text: "Hi", attachments: [], flags: [],
    }).run();
  }
  db.insert(items).values({ id: "t", kind: "task", source_id: "todohd", area: "TodoHD", title: "a task", last_activity_at: 1, state: "open",
    task_json: { id: "t", content: "a task", project: "Home", priority: 1, due: { date: "2026-12-14", time: null }, deadline: null, duration: null, blocked: false, snoozedUntil: null } }).run();
  const model = createFakeModel();
  await runBrief(db, model, "morning", now, emit);
  const [mail, task] = model.calls.brief[0]!.candidates;
  expect(mail).toMatchObject({ itemId: "a", receivedAt: "Saturday 2026-12-12 16:40" });
  expect(task!.kind).toBe("task");
  expect(task).not.toHaveProperty("receivedAt");
});

test("the evening brief gets what starts tomorrow; the morning brief gets no tomorrow", async () => {
  const { db, emit } = setup();
  db.insert(calendar_events).values([
    { id: "e1", title: "Standup", starts_at: at("09:00").getTime(), ends_at: at("10:00").getTime(), calendar: "Work", all_day: 0 },
    { id: "e2", title: "Late call", starts_at: at("23:00").getTime(), ends_at: at("2026-12-15 01:00").getTime(), calendar: "Work", all_day: 0 },
    { id: "e3", title: "Dentist", starts_at: at("2026-12-15 08:30").getTime(), ends_at: at("2026-12-15 09:00").getTime(), calendar: null, all_day: 0 },
    { id: "e4", title: "Far off", starts_at: at("2026-12-16 08:30").getTime(), ends_at: at("2026-12-16 09:00").getTime(), calendar: null, all_day: 0 },
    { id: "e5", title: "Conference", starts_at: at("2026-12-13 00:00").getTime(), ends_at: at("2026-12-16 00:00").getTime(), calendar: null, all_day: 1 },
    { id: "e6", title: "Midnight run", starts_at: at("2026-12-15 00:00").getTime(), ends_at: at("2026-12-15 00:30").getTime(), calendar: null, all_day: 0 },
  ]).run();
  const evening = createFakeModel(), morning = createFakeModel();
  await runBrief(db, evening, "evening", at("18:00"), emit);
  // Tonight's late call and the conference that began earlier stay today's; only what starts tomorrow is tomorrow's.
  expect(evening.calls.brief[0]!.calendar.map((e) => e.title)).toEqual(["Conference", "Standup", "Late call"]);
  expect(evening.calls.brief[0]!.calendarTomorrow).toEqual([
    { title: "Midnight run", startsAt: "00:00", calendar: "" },
    { title: "Dentist", startsAt: "08:30", calendar: "" },
  ]);
  await runBrief(db, morning, "morning", at("2026-12-15 07:00"), emit);
  expect(morning.calls.brief[0]!).not.toHaveProperty("calendarTomorrow");
});

test("tomorrow's calendar is masked like today's", async () => {
  const { db, emit } = setup();
  db.insert(calendar_events).values({ id: "e1", title: `Room 4 account ${ACCOUNT}`, starts_at: at("2026-12-15 09:00").getTime(), ends_at: at("2026-12-15 10:00").getTime(), calendar: `cal account ${ACCOUNT}`, all_day: 0 }).run();
  const model = createFakeModel();
  await runBrief(db, model, "evening", at("18:00"), emit);
  expect(model.calls.brief[0]!.calendarTomorrow).toEqual([{ title: "Room 4 account [ACCOUNT NUMBER]", startsAt: "09:00", calendar: "cal account [ACCOUNT NUMBER]" }]);
  expect(JSON.stringify(model.calls.brief)).not.toContain(ACCOUNT);
});

test("the evening brief is told what got done", async () => {
  const { db, emit } = setup();
  const t = (s: string) => at(s).getTime();
  seedMail(db, "d1", { title: "finished today", state: "done", state_changed_at: t("2026-12-14 09:00") });
  seedMail(db, "d2", { title: "dealt with elsewhere", state: "handled_elsewhere", state_changed_at: t("2026-12-14 11:00") });
  seedMail(db, "d3", { title: "finished yesterday", state: "done", state_changed_at: t("2026-12-13 23:59") });
  seedMail(db, "d4", { title: "set aside today", state: "later", state_changed_at: t("2026-12-14 10:00"), later_until: t("2026-12-20 10:00") });
  const evening = createFakeModel(), morning = createFakeModel();
  await runBrief(db, evening, "evening", at("18:00"), emit);
  expect(evening.calls.brief[0]!.doneToday.sort()).toEqual(["dealt with elsewhere", "finished today"]);
  expect(evening.calls.brief[0]!.kind).toBe("evening");
  await runBrief(db, morning, "morning", at("18:00"), emit);
  expect(morning.calls.brief[0]!.doneToday).toEqual([]);
});

test("nothing unmasked reaches the model", async () => {
  const { db, emit } = setup();
  const planted = (s: string) => `${s} account ${ACCOUNT}`;
  seedMail(db, "a", { title: planted("title"), summary: planted("line"), area: planted("area") });
  putSettings(db, { priorities: planted("priorities") });
  db.insert(calendar_events).values({ id: "e1", title: planted("meeting"), starts_at: at("09:00").getTime(), ends_at: at("10:00").getTime(), calendar: planted("cal"), all_day: 0 }).run();
  seedMail(db, "z", { title: planted("done"), state: "done", state_changed_at: at("2026-12-14 17:00").getTime() });
  const model = createFakeModel();
  await runBrief(db, model, "evening", at("18:00"), emit);
  const sent = JSON.stringify(model.calls.brief);
  expect(sent).toContain("[ACCOUNT NUMBER]");
  expect(sent).not.toContain(ACCOUNT);
  const input = model.calls.brief[0]!;
  expect([input.candidates[0]!.title, input.candidates[0]!.line, input.candidates[0]!.area, input.calendar[0]!.title, input.calendar[0]!.calendar, input.priorities, input.doneToday[0]])
    .toEqual(["title account [ACCOUNT NUMBER]", "line account [ACCOUNT NUMBER]", "area account [ACCOUNT NUMBER]", "meeting account [ACCOUNT NUMBER]", "cal account [ACCOUNT NUMBER]", "priorities account [ACCOUNT NUMBER]", "done account [ACCOUNT NUMBER]"]);
});

test("nothing is emitted when storing fails", async () => {
  const { db, events, emit } = setup();
  const model = createFakeModel({
    brief: () => {
      // a rival run stores the same brief while the model is thinking
      db.insert(briefs).values({ kind: "morning", for_date: "2026-12-14", summary: "rival", first_item_id: null, needs_you: [], created_at: 1 }).run();
      return { ok: true, value: { summary: "S", firstItemId: null, needsYou: [] } };
    },
  });
  await expect(runBrief(db, model, "morning", now, emit)).rejects.toThrow();
  expect(events).toEqual([]);
});

test("nextBriefAt", () => {
  expect(nextBriefAt(at("2026-12-14 06:00"), DEFAULTS)).toEqual(at("2026-12-14 07:00"));
  expect(nextBriefAt(at("2026-12-14 12:00"), DEFAULTS)).toEqual(at("2026-12-14 18:00"));
  expect(nextBriefAt(at("2026-12-14 19:00"), DEFAULTS)).toEqual(at("2026-12-15 07:00"));
  // strictly after: at a brief time the next one is the following one
  expect(nextBriefAt(at("2026-12-14 07:00"), DEFAULTS)).toEqual(at("2026-12-14 18:00"));
  expect(nextBriefAt(at("2026-12-14 18:00"), DEFAULTS)).toEqual(at("2026-12-15 07:00"));
});

test("a candidate's title and line are masked as one", async () => {
  const { db, emit } = setup();
  seedMail(db, "a", { title: "Your code", summary: "Enter the number below on the sign-in page, then 482913" + " ".repeat(60) + "55 1234" });
  const model = createFakeModel();
  await runBrief(db, model, "morning", now, emit);
  expect(model.calls.brief[0]!.candidates[0]).toMatchObject({ title: "Your code", line: "Enter the number below on the sign-in page, then [CODE]" + " ".repeat(60) + "[CODE]" });
});

test("a model error stores nothing and reports it, unless this is the last try; other failures store the fallback at once", async () => {
  const { db, events, emit } = setup();
  seedMail(db, "a");
  const failing = (reason: "error" | "refused" | "invalid" | "spend_cap") => createFakeModel({ brief: () => ({ ok: false, reason }) });
  expect(await runBrief(db, failing("error"), "morning", now, emit, false)).toBe(false);
  expect(db.select().from(briefs).all()).toEqual([]);
  expect(events).toEqual([]);
  expect(await runBrief(db, failing("error"), "morning", now, emit, true)).toBe(true);
  expect(latestBrief(db).summary).toBe("I could not write a summary this time.");
  for (const reason of ["refused", "invalid", "spend_cap"] as const) {
    const s = setup();
    seedMail(s.db, "a");
    expect(await runBrief(s.db, failing(reason), "evening", at("18:00"), s.emit, false)).toBe(true);
    expect(latestBrief(s.db).summary).toBe("I could not write a summary this time.");
  }
});

test("items the owner said did not need them are not told to the evening brief as done", async () => {
  const { db, emit } = setup();
  const t = at("2026-12-14 09:00").getTime();
  seedMail(db, "n", { title: "newsletter dismissed", state: "done", state_changed_at: t });
  db.insert(corrections).values({ item_id: "n", verdict: "not_needed", from_address: "sam@example.test", subject: "x", summary: "", created_at: t }).run();
  seedMail(db, "r", { title: "dismissed, then reopened and finished", state: "done", state_changed_at: t + 3_600_000 });
  db.insert(corrections).values({ item_id: "r", verdict: "not_needed", from_address: "sam@example.test", subject: "x", summary: "", created_at: t }).run();
  seedMail(db, "h", { title: "replied to elsewhere", state: "handled_elsewhere", state_changed_at: t });
  const model = createFakeModel();
  await runBrief(db, model, "evening", at("18:00"), emit);
  expect(model.calls.brief[0]!.doneToday.sort()).toEqual(["dismissed, then reopened and finished", "replied to elsewhere"]);
});

test("a mail the server marked as spam is never a brief candidate, even rescued, and never listed as done", async () => {
  const { db, emit } = setup();
  const spam = { sort_kind: "noise", urgency: "whenever", summary: "Your mail server marked this as spam.", confidence: 1 };
  seedMail(db, "rescued", { ...spam, pinned: 1 });
  seedMail(db, "gone", { ...spam, state: "handled_elsewhere", state_changed_at: at("17:00").getTime() });
  seedMail(db, "plain");
  for (const id of ["rescued", "gone"]) {
    db.insert(messages).values({ item_id: id, mailbox_id: "m1", uid: 1, message_id: `${id}@example.test`, from_address: "sam@example.test", subject: `***SPAM*** title ${id}`, received_at: at("06:00").getTime(), attachments: [], flags: [], spam: 1 }).run();
  }
  const model = createFakeModel();
  await runBrief(db, model, "evening", at("18:00"), emit);
  const input = model.calls.brief[0]!;
  expect(input.candidates.map((c) => c.itemId)).toEqual(["plain"]);
  expect(input.doneToday).toEqual([]);
  expect(JSON.stringify(input)).not.toMatch(/rescued|gone/);
  expect(buildView(db, at("18:00")).needsYou.map((i) => i.id)).toContain("rescued"); // still back in the panel
});

test("the brief gets the accepted rules", async () => {
  const { db, emit } = setup();
  db.insert(learned_rules).values([
    { review_id: 1, rule: "Offered rule.", evidence: "E.", status: "offered", created_at: 1 },
    { review_id: 1, rule: "Pay card 4111 1111 1111 1111 first.", evidence: "E.", status: "accepted", created_at: 1, answered_at: 2 },
  ]).run();
  seedMail(db, "a");
  const model = createFakeModel();
  await runBrief(db, model, "morning", now, emit);
  expect(model.calls.brief[0]!.rules).toEqual(["Pay card [CARD NUMBER] first."]);
});
