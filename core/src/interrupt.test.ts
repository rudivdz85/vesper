import { expect, test } from "bun:test";
import { testDb } from "./db/testing";
import type { Db, ItemRow } from "./db/open";
import { interrupts, items, messages, sender_rules } from "./db/schema";
import { maybeInterrupt, shouldInterrupt } from "./interrupt";
import { DEFAULTS, putSettings } from "./settings";
import { createFakeModel } from "./model/fake";
import { sortPending } from "./sort";

const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const ms = (s: string) => at(s).getTime();

const nowMail = {
  id: "mail:x:1", kind: "mail", state: "open", urgency: "now", pre_existing: 0, sort_kind: "action", confidence: 0.9,
  from_name: "Sam Sender", from_address: "sam@example.test", title: "Subject", summary: "Needs a reply today",
} as ItemRow;
const task = { ...nowMail, kind: "task", sort_kind: null, confidence: null } as ItemRow;

const ok = { now: at("2026-12-20 10:00"), settings: { ...DEFAULTS, setupCompletedAt: ms("2026-12-14 08:00") }, sentToday: 0, alreadySent: false, senderRule: null as string | null };
test("allowed", () => expect(shouldInterrupt(nowMail, ok)).toBe(true));
test.each([
  ["outside hours", { now: at("2026-12-20 19:00") }],
  ["before hours", { now: at("2026-12-20 08:59") }],
  ["cap reached", { sentToday: 4 }],
  ["already sent for this item", { alreadySent: true }],
  ["sender muted", { senderRule: "never_interrupt" }],
  ["quiet start", { now: at("2026-12-16 10:00") }],
  ["setup not finished", { settings: { ...DEFAULTS, setupCompletedAt: null } }],
])("blocked: %s", (_, patch) => expect(shouldInterrupt(nowMail, { ...ok, ...patch })).toBe(false));
test("old mail and other urgencies never interrupt", () => {
  expect(shouldInterrupt({ ...nowMail, pre_existing: 1 }, ok)).toBe(false);
  expect(shouldInterrupt({ ...nowMail, urgency: "today" }, ok)).toBe(false);
  expect(shouldInterrupt(task, ok)).toBe(false);
});
test("a mail that is not open does not interrupt", () => {
  expect(shouldInterrupt({ ...nowMail, state: "done" }, ok)).toBe(false);
  expect(shouldInterrupt({ ...nowMail, state: "later" }, ok)).toBe(false);
});
test("a mail the sorter was not confident about does not interrupt", () => {
  expect(shouldInterrupt({ ...nowMail, confidence: 0.5 }, ok)).toBe(false);
  expect(shouldInterrupt({ ...nowMail, sort_kind: null }, ok)).toBe(false);
});
test("the window starts inclusive and ends exclusive", () => {
  expect(shouldInterrupt(nowMail, { ...ok, now: at("2026-12-20 09:00") })).toBe(true);
  expect(shouldInterrupt(nowMail, { ...ok, now: at("2026-12-20 18:59") })).toBe(true);
});
test("quiet start ends exactly quietStartDays x 24 hours after setup", () => {
  expect(shouldInterrupt(nowMail, { ...ok, now: at("2026-12-17 07:59") })).toBe(false);
  expect(shouldInterrupt(nowMail, { ...ok, now: at("2026-12-17 08:00"), settings: { ...ok.settings, interruptFrom: "08:00" } })).toBe(true);
});
test("a window across midnight", () => {
  const s = { ...ok.settings, interruptFrom: "20:00", interruptUntil: "02:00" };
  expect(shouldInterrupt(nowMail, { ...ok, settings: s, now: at("2026-12-20 23:30") })).toBe(true);
  expect(shouldInterrupt(nowMail, { ...ok, settings: s, now: at("2026-12-21 01:59") })).toBe(true);
  expect(shouldInterrupt(nowMail, { ...ok, settings: s, now: at("2026-12-21 02:00") })).toBe(false);
});
test("equal start and end times make an empty window", () => {
  for (const now of ["2026-12-20 09:00", "2026-12-20 12:00", "2026-12-20 23:59"]) {
    const s = { ...ok.settings, interruptFrom: "09:00", interruptUntil: "09:00" };
    expect(shouldInterrupt(nowMail, { ...ok, settings: s, now: at(now) })).toBe(false);
  }
});

let seq = 0;
function seed(db: Db, o: Partial<typeof items.$inferInsert> = {}) {
  const id = `mail:x:${++seq}`;
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:x", title: `Subject ${seq}`, last_activity_at: seq, state: "open", urgency: "now", sort_kind: "action",
    confidence: 0.9, summary: `Summary ${seq}`, from_name: "Sam Sender", from_address: "sam@example.test", ...o,
  }).run();
  return id;
}
const ready = (patch: Partial<typeof DEFAULTS> = {}) => {
  const db = testDb();
  putSettings(db, { setupCompletedAt: ms("2026-12-14 08:00"), ...patch });
  return db;
};
const NOW = at("2026-12-20 10:00");
function run(db: Db, ids: string[], now = NOW) {
  const events: Parameters<Parameters<typeof maybeInterrupt>[3]>[0][] = [];
  maybeInterrupt(db, ids, now, (e) => events.push(e));
  return events;
}
const sent = (db: Db) => db.select().from(interrupts).all();

test("maybeInterrupt counts from local midnight and sends once per item", () => {
  const db = ready();
  for (let i = 0; i < 4; i++) db.insert(interrupts).values({ item_id: `old:${i}`, sent_at: ms("2026-12-19 23:00") }).run();
  const id = seed(db);
  const events = run(db, [id, id]);
  expect(events).toEqual([{ type: "interrupt", itemId: id, title: "Sam Sender", body: `Summary ${seq}` }]);
  expect(sent(db).filter((r) => r.item_id === id)).toEqual([expect.objectContaining({ sent_at: NOW.getTime() })]);
  expect(run(db, [id], at("2026-12-20 11:00"))).toEqual([]); // a later call for the same item
});
test("interruptions sent earlier today count against the cap", () => {
  const db = ready();
  for (let i = 0; i < 4; i++) db.insert(interrupts).values({ item_id: `old:${i}`, sent_at: ms("2026-12-20 00:00") }).run();
  expect(run(db, [seed(db)])).toEqual([]);
  expect(sent(db)).toHaveLength(4);
});
test("one call never goes past the cap", () => {
  const db = ready();
  const ids = Array.from({ length: 5 }, () => seed(db));
  const events = run(db, ids);
  expect(events.map((e) => e.itemId)).toEqual(ids.slice(0, 4));
  expect(sent(db)).toHaveLength(4);
});
test("an unknown id is skipped and the rest still go", () => {
  const db = ready();
  const id = seed(db);
  expect(run(db, ["mail:x:missing", id]).map((e) => e.itemId)).toEqual([id]);
});
test("a mail that is done does not interrupt and records nothing", () => {
  const db = ready();
  expect(run(db, [seed(db, { state: "done" })])).toEqual([]);
  expect(sent(db)).toEqual([]);
});
test("a low-confidence now mail does not interrupt", () => {
  const db = ready();
  expect(run(db, [seed(db, { confidence: 0.4 })])).toEqual([]);
  expect(sent(db)).toEqual([]);
});
test("a muted sender does not interrupt, whatever the case of the address", () => {
  const db = ready();
  db.insert(sender_rules).values({ address: "sam@example.test", rule: "never_interrupt" }).run();
  expect(run(db, [seed(db, { from_address: "Sam@Example.test" })])).toEqual([]);
  expect(sent(db)).toEqual([]);
});
test("always_show has no effect on interrupting", () => {
  const db = ready();
  db.insert(sender_rules).values({ address: "sam@example.test", rule: "always_show" }).run();
  expect(run(db, [seed(db)])).toHaveLength(1);
});
test("the notification falls back to the address and the title", () => {
  const db = ready();
  const id = seed(db, { from_name: null, summary: null, title: "Invoice due" });
  expect(run(db, [id])).toEqual([{ type: "interrupt", itemId: id, title: "sam@example.test", body: "Invoice due" }]);
});
test("old mail and tasks never record an interruption", () => {
  const db = ready();
  expect(run(db, [seed(db, { pre_existing: 1 }), seed(db, { kind: "task", sort_kind: null, confidence: null })])).toEqual([]);
  expect(sent(db)).toEqual([]);
});

test("the title is never empty: sender name, sender address, area, then Vesper", () => {
  const db = ready();
  const title = (o: Partial<typeof items.$inferInsert>) => run(db, [seed(db, o)])[0]!.title;
  expect(title({ from_name: "", from_address: "sam@example.test", area: "Home" })).toBe("sam@example.test");
  expect(title({ from_name: "", from_address: "", area: "Home" })).toBe("Home");
  expect(title({ from_name: null, from_address: null, area: null })).toBe("Vesper");
  expect(title({ from_name: "", from_address: "", area: "" })).toBe("Vesper");
});
test("a task item never interrupts, so it never has a title to show", () => {
  const db = ready();
  expect(run(db, [seed(db, { kind: "task", from_name: null, from_address: null, area: "TodoHD", sort_kind: null, confidence: null })])).toEqual([]);
  expect(sent(db)).toEqual([]);
});

test("a mail the server marked as spam never interrupts, whatever a model would have said", async () => {
  const db = ready();
  const id = seed(db, { urgency: null, sort_kind: null, confidence: null, summary: null, title: "***SPAM*** Payment failed" });
  db.insert(messages).values({ item_id: id, mailbox_id: "x", uid: 1, message_id: "spam@example.test", from_address: "sam@example.test", subject: "***SPAM*** Payment failed", received_at: 1, attachments: [], flags: [], spam: 1 }).run();
  const alarmed = createFakeModel({ sort: (i) => ({ ok: true, value: i.map((x) => ({ itemId: x.itemId, kind: "needs_action", urgency: "now", area: x.area, summary: "Payment failed", nextStep: "Pay", confidence: 0.95 })) }) });
  const { sorted } = await sortPending(db, alarmed, NOW);
  expect(run(db, [...sorted, id])).toEqual([]);
  expect(sent(db)).toEqual([]);
});
