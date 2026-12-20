import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db, ItemRow } from "./db/open";
import { briefs, calendar_events, drafts, items, mailboxes, messages, sender_rules, sources, usage } from "./db/schema";
import { testDb } from "./db/testing";
import { markFailed } from "./health";
import { bucket, buildView, candidates, olderHandled } from "./rank";
import { putSettings } from "./settings";
import { createFakeModel } from "./model/fake";
import { sortPending } from "./sort";
import type { TodoTask } from "./tasks/types";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const now = at("12:00");
let seq = 0;

// Each seeded item is a minute newer than the one before, so a newest-first tie-break alone would reverse expectOrder.
function seedMail(db: Db, title: string, o: Partial<ItemRow> = {}) {
  const n = ++seq;
  const id = `mail:m1:${n}`;
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:m1", area: "Events", title, from_name: "Sam Okafor", from_address: "sam@example.test",
    last_activity_at: at("09:00").getTime() + n * MIN, sort_kind: "needs_reply", urgency: "today", confidence: 0.9, sorted_at: at("09:00").getTime(), ...o,
  }).run();
  return id;
}
function seedTask(db: Db, title: string, task: Partial<TodoTask> = {}, o: Partial<ItemRow> = {}) {
  const n = ++seq;
  const t: TodoTask = { id: `t${n}`, content: title, project: "Admin", priority: 4, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null, ...task };
  const id = `todohd:${t.id}`;
  db.insert(items).values({ id, kind: "task", source_id: "todohd", area: "Events", title, last_activity_at: at("09:00").getTime() + n * MIN, task_json: t, ...o }).run();
  return id;
}
const today = { date: "2026-12-14", time: null };
const titles = (list: { title: string }[]) => list.map((i) => i.title);
const view = (db: Db, when = now) => buildView(db, when);

const SEEDS: Record<string, (db: Db) => void> = {
  "now reply": (db) => seedMail(db, "now reply", { urgency: "now" }),
  "today reply": (db) => seedMail(db, "today reply"),
  "this_week reply": (db) => seedMail(db, "this_week reply", { urgency: "this_week" }),
  "today action": (db) => seedMail(db, "today action", { sort_kind: "needs_action" }),
  "always_show sender, today": (db) => {
    db.insert(sender_rules).values({ address: "lee@example.test", rule: "always_show" }).run();
    seedMail(db, "always_show sender, today", { from_address: "lee@example.test" });
  },
  "other sender, today": (db) => seedMail(db, "other sender, today"),
  "task with deadline today": (db) => seedTask(db, "task with deadline today", { deadline: "2026-12-14" }),
  "task with do-date today": (db) => seedTask(db, "task with do-date today", { due: today }),
  "P1 task due today": (db) => seedTask(db, "P1 task due today", { priority: 1, due: today }),
  "P4 task due today": (db) => seedTask(db, "P4 task due today", { priority: 4, due: today }),
  "higher-priority area": (db) => seedMail(db, "higher-priority area", { area: "Studio" }),
  "lower-priority area": (db) => seedMail(db, "lower-priority area", { area: "Events" }),
};
function expectOrder(labels: string[]) {
  const db = testDb();
  putSettings(db, { areas: ["Studio", "Events"] });
  for (const label of labels) SEEDS[label]!(db);
  expect(titles(candidates(db, now))).toEqual(labels);
}
const SETUP = "Setup is not finished, so I will not interrupt you. Finish it in Settings.";
const brief = (db: Db, createdAt: Date, first: string | null, needsYou: string[] = [], summary = "Two things today.") =>
  db.insert(briefs).values({ kind: "morning", for_date: "2026-12-14", summary, first_item_id: first, needs_you: needsYou.map((itemId) => ({ itemId, line: "x" })), created_at: createdAt.getTime() }).run();

test("empty", () => expect(buildView(testDb(), now)).toMatchObject({ first: null, needsYou: [], handledCount: 0, canWaitCount: 0, iconState: "idle", alerts: ["No mailboxes yet. Add one in Settings.", SETUP] }));

test("orderings", () => {
  expectOrder(["now reply", "today reply", "this_week reply"]); // urgency
  expectOrder(["today reply", "today action"]); // a reply outranks an action at equal urgency
  expectOrder(["always_show sender, today", "other sender, today"]);
  expectOrder(["task with deadline today", "task with do-date today"]);
  expectOrder(["P1 task due today", "P4 task due today"]);
  expectOrder(["higher-priority area", "lower-priority area"]); // area order comes from settings.areas
});

test("limits", () => {
  const db = testDb();
  for (let i = 0; i < 12; i++) seedMail(db, `reply ${i}`);
  const all = titles(candidates(db, now));
  const v = view(db);
  expect(all).toHaveLength(12);
  expect(v.first?.title).toBe(all[0]!);
  expect(titles(v.needsYou)).toEqual(all.slice(1, 6));
  expect(v.canWaitCount).toBe(6);
  expect(titles(bucket(db, "can_wait", now))).toEqual(all.slice(6));
});

test("this_week and whenever never enter needsYou", () => {
  const db = testDb();
  const lead = seedMail(db, "today lead", { urgency: "now" });
  const week = seedMail(db, "this week", { urgency: "this_week" });
  seedMail(db, "whenever", { urgency: "whenever" });
  seedMail(db, "today other");
  brief(db, at("07:00"), lead, [week]); // even a brief's pick cannot put it there
  const v = view(db);
  expect(v.first?.title).toBe("today lead");
  expect(titles(v.needsYou)).toEqual(["today other"]);
  expect(v.canWaitCount).toBe(2);
  expect(titles(bucket(db, "can_wait", now))).toEqual(["this week", "whenever"]);
});

test("unsorted mail, pinned items and tasks enter needsYou whatever their urgency", () => {
  const db = testDb();
  seedMail(db, "lead", { urgency: "now" });
  seedMail(db, "unsorted", { sort_kind: null, urgency: null, confidence: null });
  seedMail(db, "pinned whenever", { urgency: "whenever", pinned: 1 });
  seedTask(db, "task", { due: today });
  expect(titles(view(db).needsYou).sort()).toEqual(["pinned whenever", "task", "unsorted"]);
});

test("blocked and snoozed tasks are not candidates", () => {
  const db = testDb();
  seedTask(db, "blocked", { due: today, blocked: true });
  seedTask(db, "snoozed", { due: today, snoozedUntil: new Date(now.getTime() + HOUR).toISOString() });
  seedTask(db, "snooze over", { due: today, snoozedUntil: new Date(now.getTime() - HOUR).toISOString() });
  seedTask(db, "free", { due: today });
  expect(titles(candidates(db, now)).sort()).toEqual(["free", "snooze over"]);
});

test("a task is a candidate from its do-date, or from two days before its deadline", () => {
  const db = testDb();
  seedTask(db, "due yesterday", { due: { date: "2026-12-13", time: null } });
  seedTask(db, "due tomorrow", { due: { date: "2026-12-15", time: null } });
  seedTask(db, "deadline in two days", { deadline: "2026-12-16" });
  seedTask(db, "deadline in three days", { deadline: "2026-12-17" });
  seedTask(db, "deadline passed", { deadline: "2026-12-10" });
  seedTask(db, "no dates");
  expect(titles(candidates(db, now)).sort()).toEqual(["deadline in two days", "deadline passed", "due yesterday"]);
});

test("only open items are candidates; pinned and always_show make any open item one", () => {
  const db = testDb();
  db.insert(sender_rules).values({ address: "lee@example.test", rule: "always_show" }).run();
  seedMail(db, "info from always_show", { sort_kind: "info", from_address: "Lee@Example.test" });
  seedMail(db, "pinned noise", { sort_kind: "noise", pinned: 1 });
  seedTask(db, "pinned task without dates", {}, { pinned: 1 });
  seedMail(db, "open with stale later_until", { later_until: now.getTime() + DAY });
  seedMail(db, "later", { state: "later" });
  seedMail(db, "done", { state: "done", state_changed_at: now.getTime() });
  seedMail(db, "pinned but done", { state: "done", pinned: 1 });
  expect(titles(candidates(db, now)).sort()).toEqual(["info from always_show", "open with stale later_until", "pinned noise", "pinned task without dates"]);
});

test("info and noise are handled, low confidence is shown", () => {
  const db = testDb();
  seedMail(db, "info sure", { sort_kind: "info", confidence: 0.9 });
  seedMail(db, "noise sure", { sort_kind: "noise", confidence: 0.9 });
  seedMail(db, "info unsure", { sort_kind: "info", confidence: 0.5 });
  expect(candidates(db, now)).toEqual([expect.objectContaining({ title: "info unsure", unsorted: true })]);
  expect(titles(bucket(db, "handled", now)).sort()).toEqual(["info sure", "noise sure"]);
  expect(view(db).handledCount).toBe(2);
});

test("handled also holds items done or handled elsewhere in the last 24 hours", () => {
  const db = testDb();
  seedMail(db, "done an hour ago", { state: "done", state_changed_at: now.getTime() - HOUR });
  seedMail(db, "replied elsewhere", { state: "handled_elsewhere", state_changed_at: now.getTime() - 23 * HOUR });
  seedTask(db, "task done", {}, { state: "done", state_changed_at: now.getTime() - 2 * HOUR });
  seedMail(db, "done two days ago", { state: "done", state_changed_at: now.getTime() - 2 * DAY });
  seedMail(db, "later", { state: "later", state_changed_at: now.getTime() - HOUR });
  expect(titles(bucket(db, "handled", now)).sort()).toEqual(["done an hour ago", "replied elsewhere", "task done"]);
  expect(view(db).handledCount).toBe(3);
});

test("a brief's pick stays first until a new 'now' mail arrives", () => {
  const db = testDb();
  const pick = seedMail(db, "brief's pick", { urgency: "this_week" });
  const second = seedMail(db, "brief's second", { urgency: "whenever" });
  seedMail(db, "earlier now mail", { urgency: "now", last_activity_at: at("06:00").getTime(), sorted_at: at("06:00").getTime() });
  seedMail(db, "today mail");
  brief(db, at("07:00"), pick, [second, "mail:gone"]);
  expect(titles(candidates(db, now))).toEqual(["brief's pick", "brief's second", "earlier now mail", "today mail"]);
  expect(view(db).summary).toBe("Two things today.");

  seedMail(db, "new now mail", { urgency: "now", last_activity_at: at("11:00").getTime() });
  expect(titles(candidates(db, now))).toEqual(["new now mail", "brief's pick", "brief's second", "earlier now mail", "today mail"]);

  // At 12 hours the brief no longer holds the order or the summary.
  const late = at("19:00");
  expect(titles(candidates(db, late))).toEqual(["new now mail", "earlier now mail", "today mail", "brief's pick", "brief's second"]);
  expect(view(db, late).summary).toBeNull();
});

test("a brief's pick that is no longer a candidate is skipped", () => {
  const db = testDb();
  const gone = seedMail(db, "done since", { state: "done" });
  seedMail(db, "low");
  const top = seedMail(db, "top", { urgency: "now", last_activity_at: at("06:00").getTime() });
  brief(db, at("07:00"), gone, [top]);
  expect(titles(candidates(db, now))).toEqual(["top", "low"]);
});

test("icon", () => {
  const db = testDb();
  const id = seedMail(db, "urgent", { urgency: "now" });
  expect(view(db).iconState).toBe("needs_you");
  db.update(items).set({ seen_at: now.getTime() }).where(eq(items.id, id)).run();
  expect(view(db).iconState).toBe("idle");
  db.update(items).set({ seen_at: null }).where(eq(items.id, id)).run();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", added_at: 0 }).run();
  markFailed(db, "mail:m1", "auth", at("11:00"));
  expect(view(db).iconState).toBe("source_failing");
});

test("alerts: source sentences first, then setup, key and spend in that order", () => {
  const db = testDb();
  db.insert(sources).values({ id: "mail:m9", label: "Harbour", last_ok_at: at("10:00").getTime(), last_error: "no secret", failing_since: at("11:00").getTime() }).run();
  db.insert(usage).values({ model: "claude-haiku-5-5", input_tokens: 1, output_tokens: 1, cost_usd: 100, at: at("08:00").getTime() }).run();
  expect(buildView(db, now, { hasAiKey: false }).alerts).toEqual([
    "I have not been able to read the Harbour mailbox since 11:00. Sign in again.",
    "No mailboxes yet. Add one in Settings.",
    "I have no AI key. Add one in Settings.",
    SETUP,
    "I have reached this month's AI spend limit of R1500, so I have stopped sorting and summarising. I am still collecting.",
  ]);
  db.insert(mailboxes).values({ id: "m9", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", added_at: 0 }).run();
  db.delete(usage).run();
  db.update(sources).set({ failing_since: null }).run();
  putSettings(db, { setupCompletedAt: at("09:00").getTime() });
  db.insert(sources).values({ id: "calendar", label: "calendar", last_ok_at: at("11:30").getTime() }).run();
  expect(view(db).alerts).toEqual([]);
});

test("sources list every row, mailboxes by label, then TodoHD, then calendar", () => {
  const db = testDb();
  db.insert(sources).values([
    { id: "calendar", label: "calendar", last_ok_at: at("11:50").getTime() },
    { id: "todohd", label: "TodoHD", last_ok_at: null, failing_since: at("11:00").getTime() },
    { id: "mail:m2", label: "Zebra", last_ok_at: at("11:55").getTime() },
    { id: "mail:m1", label: "Anchor", last_ok_at: at("11:56").getTime() },
  ]).run();
  expect(view(db).sources).toEqual([
    { id: "mail:m1", label: "Anchor", lastOkAt: at("11:56").toISOString(), failing: false },
    { id: "mail:m2", label: "Zebra", lastOkAt: at("11:55").toISOString(), failing: false },
    { id: "todohd", label: "TodoHD", lastOkAt: null, failing: true },
    { id: "calendar", label: "calendar", lastOkAt: at("11:50").toISOString(), failing: false },
  ]);
});

test("today holds the events that overlap today, in start order", () => {
  const db = testDb();
  const ev = (id: string, from: string, to: string, o: { calendar?: string | null; all_day?: number } = {}) =>
    db.insert(calendar_events).values({ id, title: id, starts_at: at(from).getTime(), ends_at: at(to).getTime(), calendar: "Work", ...o }).run();
  ev("Review", "14:30", "15:00");
  ev("Ops call", "10:00", "10:30", { calendar: null });
  ev("Overnight", "2026-12-13 22:00", "2026-12-14 01:00");
  ev("All day", "2026-12-14 00:00", "2026-12-15 00:00", { all_day: 1 });
  ev("Yesterday all day", "2026-12-13 00:00", "2026-12-14 00:00", { all_day: 1 });
  ev("Tomorrow", "2026-12-15 09:00", "2026-12-15 10:00");
  const v = view(db);
  expect(v.today.map((e) => e.title)).toEqual(["Overnight", "All day", "Ops call", "Review"]);
  expect(v.today[1]).toEqual({ title: "All day", startsAt: at("00:00").toISOString(), calendar: "Work", allDay: true });
  expect(v.today[2]!.calendar).toBe("");
  expect(v.now).toBe(now.toISOString());
});

test("item fields: mail line falls back to the subject, a task line is project and due", () => {
  const db = testDb();
  seedMail(db, "Load-in on Saturday", { urgency: "now", summary: "Crew wants a time", from_name: "", from_address: "crew@example.test" });
  seedMail(db, "Invoice query", { summary: null });
  seedTask(db, "Book the van", { project: "Logistics", due: { date: "2026-12-14", time: "09:30" } });
  seedTask(db, "File receipts", { deadline: "2026-12-14" });
  const byTitle = Object.fromEntries(candidates(db, now).map((c) => [c.title, c]));
  expect(byTitle["Load-in on Saturday"]).toEqual({
    id: expect.any(String), kind: "mail", area: "Events", title: "Load-in on Saturday", from: "crew@example.test", fromAddress: "crew@example.test",
    line: "Crew wants a time", urgency: "now", unsorted: false,
  });
  expect(byTitle["Invoice query"]).toMatchObject({ from: "Sam Okafor", line: "Invoice query" });
  expect(byTitle["Book the van"]).toMatchObject({ kind: "task", from: null, fromAddress: null, line: "Logistics · 2026-12-14 09:30", urgency: null, unsorted: false });
  expect(byTitle["File receipts"]!.line).toBe("Admin");
});

test("an empty or blank subject is shown as (No subject), in the title and in the line it falls back to", () => {
  const db = testDb();
  const a = seedMail(db, "", { summary: null });
  const b = seedMail(db, "   ", { summary: "Crew wants a time" });
  const byId = Object.fromEntries(candidates(db, now).map((c) => [c.id, c]));
  const [blank, spaces] = [byId[a], byId[b]];
  expect(blank).toMatchObject({ title: "(No subject)", line: "(No subject)" });
  expect(spaces).toMatchObject({ title: "(No subject)", line: "Crew wants a time" });
  // Only the view changes: the stored title stays as it came.
  expect(db.select().from(items).all().map((r) => r.title).sort()).toEqual(["", "   "]);
});

test("until setup is finished the view says interruptions are off, without changing the icon", () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", added_at: 0 }).run();
  expect(view(db)).toMatchObject({ alerts: [SETUP], iconState: "idle" });
  putSettings(db, { setupCompletedAt: at("09:00").getTime() });
  expect(view(db).alerts).not.toContain(SETUP);
});

test("once setup is finished, a calendar never received is said", () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", added_at: 0 }).run();
  const CALENDAR = "I have not received your calendar. Allow Vesper under Calendars in System Settings, Privacy & Security.";
  expect(view(db).alerts).not.toContain(CALENDAR);
  putSettings(db, { setupCompletedAt: at("09:00").getTime() });
  expect(view(db)).toMatchObject({ alerts: [CALENDAR], iconState: "idle" });
  db.insert(sources).values({ id: "calendar", label: "calendar", last_ok_at: at("11:59").getTime() }).run();
  expect(view(db).alerts).toEqual([]);
});

test("an urgent mail sorted after the brief goes to the top, whatever its own date", () => {
  const db = testDb();
  const pick = seedMail(db, "brief's pick");
  brief(db, at("07:00"), pick);
  seedMail(db, "dated 06:59, read 07:01", { urgency: "now", last_activity_at: at("06:59").getTime(), sorted_at: at("07:01").getTime() });
  expect(titles(candidates(db, now)).slice(0, 2)).toEqual(["dated 06:59, read 07:01", "brief's pick"]);
});

test("information and noise count as handled for 24 hours after sorting; older ones load 100 at a time", () => {
  const db = testDb();
  seedMail(db, "info today", { sort_kind: "info", sorted_at: now.getTime() - 23 * HOUR });
  for (let i = 0; i < 150; i++) seedMail(db, `old info ${i}`, { sort_kind: "noise", sorted_at: now.getTime() - 2 * DAY, last_activity_at: now.getTime() - 2 * DAY - i * MIN });
  seedMail(db, "done long ago", { state: "done", state_changed_at: now.getTime() - 3 * DAY, last_activity_at: now.getTime() - 9 * DAY });
  seedMail(db, "old but unsure", { sort_kind: "info", confidence: 0.4, sorted_at: now.getTime() - 2 * DAY });
  expect(titles(bucket(db, "handled", now))).toEqual(["info today"]);
  expect(view(db).handledCount).toBe(1);
  const first = olderHandled(db, now, 0), second = olderHandled(db, now, 100);
  expect([first.items.length, first.more, second.items.length, second.more]).toEqual([100, true, 51, false]);
  expect(first.items[0]!.title).toBe("old info 0");
  expect(second.items.at(-1)!.title).toBe("done long ago");
  expect(titles([...first.items, ...second.items])).not.toContain("old but unsure"); // a candidate, shown elsewhere
});

test("a sender set to always show passes the Needs you filter, inside the five", () => {
  const db = testDb();
  db.insert(sender_rules).values({ address: "lee@example.test", rule: "always_show" }).run();
  seedMail(db, "first", { urgency: "now" });
  seedMail(db, "from lee, sorted as information", { from_address: "Lee@example.test", sort_kind: "info", urgency: "whenever" });
  expect(titles(view(db).needsYou)).toEqual(["from lee, sorted as information"]);
  for (let i = 0; i < 6; i++) seedMail(db, `lee ${i}`, { from_address: "lee@example.test", sort_kind: "info", urgency: "whenever" });
  expect(view(db).needsYou).toHaveLength(5);
});

test("the AI's health row is not a source in the view", () => {
  const db = testDb();
  db.insert(sources).values([{ id: "ai", label: "AI", last_ok_at: at("11:00").getTime() }, { id: "calendar", label: "calendar", last_ok_at: at("11:50").getTime() }]).run();
  expect(view(db).sources.map((x) => x.id)).toEqual(["calendar"]);
});

const SPAM_SORT = { sort_kind: "noise", urgency: "whenever", summary: "Your mail server marked this as spam.", next_step: "", confidence: 1 } as const;
let uid = 0;
const marked = (db: Db, itemId: string, received = at("09:00").getTime()) => db.insert(messages).values({
  item_id: itemId, mailbox_id: "m1", uid: ++uid, message_id: `spam-${uid}@example.test`, from_address: "lee@example.test",
  subject: "***SPAM*** Payment failed", received_at: received, attachments: [], flags: [], spam: 1,
}).run();

test("a mail the server marked as spam is never a candidate, not even from an always_show sender, and stays in Handled", () => {
  const db = testDb();
  db.insert(sender_rules).values({ address: "lee@example.test", rule: "always_show" }).run();
  const from = { from_address: "lee@example.test" };
  marked(db, seedMail(db, "marked, not sorted yet", { ...from, sort_kind: null, urgency: null, confidence: null, sorted_at: null }));
  marked(db, seedMail(db, "marked, sorted today", { ...from, ...SPAM_SORT, sorted_at: now.getTime() - HOUR }));
  marked(db, seedMail(db, "marked, sorted two days ago", { ...from, ...SPAM_SORT, sorted_at: now.getTime() - 2 * DAY }));
  seedMail(db, "information from lee", { ...from, sort_kind: "info", urgency: "whenever" });
  expect(titles(candidates(db, now))).toEqual(["information from lee"]);
  expect(view(db)).toMatchObject({ first: { title: "information from lee" }, needsYou: [], canWaitCount: 0 });
  expect(titles(bucket(db, "handled", now))).toEqual(["marked, sorted today"]);
  expect(titles(olderHandled(db, now, 0).items)).toEqual(["marked, sorted two days ago"]);
});

test("'This needed me' brings a marked mail back, and it stays back when a later read sees the mark again", async () => {
  const db = testDb();
  const id = seedMail(db, "rescued", { ...SPAM_SORT, sorted_at: now.getTime() - HOUR, pinned: 1 });
  marked(db, id);
  expect(titles(candidates(db, now))).toEqual(["rescued"]);
  // A later read: a new marked message re-opens the sorting, as collect does.
  marked(db, id, at("11:00").getTime());
  db.update(items).set({ sort_kind: null, urgency: null, summary: null, next_step: null, confidence: null, sorted_at: null }).where(eq(items.id, id)).run();
  const model = createFakeModel();
  await sortPending(db, model, now);
  expect(model.calls.sort).toHaveLength(0);
  expect(titles(candidates(db, now))).toEqual(["rescued"]);
  expect(view(db).first?.title).toBe("rescued");
});

test("rows with a current draft say so", () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", added_at: 0 }).run();
  const withMsg = (id: string, n: number) => db.insert(messages).values({
    item_id: id, mailbox_id: "m1", uid: n, message_id: `m${n}@example.test`, from_address: "sam@example.test", from_name: "Sam Okafor",
    subject: "Load-in", received_at: at("09:00").getTime(), text: "Hello", attachments: [], flags: [],
  }).run();
  const ready = seedMail(db, "ready", { urgency: "now" });
  const put = seedMail(db, "put");
  const older = seedMail(db, "older");
  const none = seedMail(db, "none");
  const waits = seedMail(db, "waits", { urgency: "whenever" });
  const done = seedMail(db, "done", { state: "done", state_changed_at: now.getTime() - HOUR });
  const needs = [ready, put, older, none, waits, done];
  needs.forEach((id, i) => withMsg(id, i + 1));
  const draft = (item_id: string, n: number, o: Partial<typeof drafts.$inferInsert> = {}) =>
    db.insert(drafts).values({ item_id, answers_message_id: `m${n}@example.test`, body: "Yes.", written_at: 1, ...o }).run();
  draft(ready, 1);
  draft(put, 2, { put_at: 5 });
  draft(older, 99);
  draft(waits, 5);
  draft(done, 6);
  const v = view(db);
  expect(v.first).toMatchObject({ id: ready, draftReady: true });
  const rows = [v.first!, ...v.needsYou];
  expect(rows.filter((r) => r.draftReady).map((r) => r.id)).toEqual([ready]);
  // Absent, not false.
  for (const r of rows.filter((r) => r.id !== ready)) expect("draftReady" in r).toBe(false);
  // A bucket row says so too.
  expect(bucket(db, "can_wait", now).map((r) => [r.title, r.draftReady])).toEqual([["waits", true]]);
  // A Handled row does not (spec 5.5 names First, Needs you and Can wait only).
  const handled = bucket(db, "handled", now);
  expect(titles(handled)).toEqual(["done"]);
  expect("draftReady" in handled[0]!).toBe(false);
});
