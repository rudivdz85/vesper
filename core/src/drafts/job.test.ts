import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { drafts, items, mailboxes, messages, sent_mail, writing } from "../db/schema";
import { testDb } from "../db/testing";
import { createFakeModel } from "../model/fake";
import { recordUsage } from "../model/spend";
import type { DraftInput, ModelResult, NoteInput } from "../model/types";
import { putSettings } from "../settings";
import { draftWaiting, draftsRun } from "./job";

const NOW = new Date("2026-12-14T10:00:00+02:00");
const T0 = new Date("2026-12-14T08:00:00+02:00").getTime();
let seq = 0;

function seed(): Db {
  seq = 0;
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "m1", area: "Events", kind: "password", added_at: 0, sent_read_at: 1 }).run();
  return db;
}
function item(db: Db, id: string, o: Partial<typeof items.$inferInsert> = {}) {
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:m1", title: id, last_activity_at: T0, sort_kind: "needs_reply", urgency: "today", sorted_at: T0, confidence: 0.9, ...o,
  }).run();
  return message(db, id);
}
function message(db: Db, itemId: string, from = "sam@example.test") {
  const n = ++seq;
  db.insert(messages).values({
    item_id: itemId, mailbox_id: "m1", uid: n, message_id: `${itemId}-${n}@example.test`, from_name: "Sam Okafor", from_address: from,
    subject: itemId, received_at: T0 + n * 1000, text: `Question ${n}`, attachments: [], flags: [],
  }).run();
  return `${itemId}-${n}@example.test`;
}
const row = (db: Db, id: string) => db.select().from(drafts).where(eq(drafts.item_id, id)).get();
const deps = (db: Db, script?: (i: DraftInput) => ModelResult<{ body: string }>) => {
  const model = createFakeModel(script ? { draft: script } : undefined);
  return { model, deps: { db, model, now: () => NOW } };
};

test("only needs-reply mail in First and Needs you is drafted", async () => {
  const db = seed();
  item(db, "first", { urgency: "now" });
  item(db, "later", { urgency: "whenever" }); // Can wait
  item(db, "action", { sort_kind: "needs_action" }); // Needs you, but not a reply
  const { model, deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(1);
  expect(model.calls.draft).toHaveLength(1);
  expect(row(db, "first")?.body).toBe("Fake draft.");
  expect(row(db, "later")).toBeUndefined();
  expect(row(db, "action")).toBeUndefined();
});

test("nothing is drafted before the mailbox's Sent folder is read", async () => {
  const db = seed();
  db.update(mailboxes).set({ sent_read_at: null }).run();
  item(db, "a");
  const { deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(0);
  db.update(mailboxes).set({ sent_read_at: 1 }).run();
  expect(await draftWaiting(d, NOW)).toBe(1);
});

test("one draft per newest message; a new message brings a new draft", async () => {
  const db = seed();
  item(db, "a");
  const { deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(1);
  expect(await draftWaiting(d, NOW)).toBe(0);
  const newest = message(db, "a");
  expect(await draftWaiting(d, NOW)).toBe(1);
  expect(row(db, "a")?.answers_message_id).toBe(newest);
});

test("an item that is not open is not drafted", async () => {
  const db = seed();
  item(db, "a", { state: "done", state_changed_at: T0 });
  const { model, deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(0);
  expect(model.calls.draft).toEqual([]);
});

test("a failure is tried once more, a refusal never", async () => {
  const db = seed();
  item(db, "a");
  const failing = deps(db, () => ({ ok: false, reason: "error" }));
  expect(await draftWaiting(failing.deps, NOW)).toBe(0);
  expect(row(db, "a")).toMatchObject({ failure: "failed", tries: 1 });
  await draftWaiting(failing.deps, NOW);
  expect(row(db, "a")!.tries).toBe(2);
  await draftWaiting(failing.deps, NOW);
  expect(failing.model.calls.draft).toHaveLength(2);

  const db2 = seed();
  item(db2, "a");
  const refused = deps(db2, () => ({ ok: false, reason: "refused" }));
  await draftWaiting(refused.deps, NOW);
  await draftWaiting(refused.deps, NOW);
  expect(refused.model.calls.draft).toHaveLength(1);
  expect(row(db2, "a")).toMatchObject({ failure: "refused" });
});

test("at the spend cap no call is made, and drafting resumes under the cap", async () => {
  const db = seed();
  item(db, "a");
  putSettings(db, { spendCapZar: 1 });
  recordUsage(db, "claude-opus-5-5", { input_tokens: 1e6, output_tokens: 0 }, NOW);
  const { model, deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(0);
  expect(row(db, "a")).toMatchObject({ failure: "spend_cap", body: null });
  expect(await draftWaiting(d, NOW)).toBe(0);
  expect(model.calls.draft).toHaveLength(0);
  putSettings(db, { spendCapZar: 100_000 });
  expect(await draftWaiting(d, NOW)).toBe(1);
  expect(model.calls.draft).toHaveLength(1);
  expect(row(db, "a")).toMatchObject({ failure: null, body: "Fake draft." });
});

test("with no AI key nothing is written, no row is stored and the run stops", async () => {
  const db = seed();
  item(db, "a", { urgency: "now" });
  item(db, "b");
  const { model, deps: d } = deps(db, () => ({ ok: false, reason: "error", detail: "no_key" }));
  expect(await draftWaiting(d, NOW)).toBe(0);
  expect(model.calls.draft).toHaveLength(1);
  expect(db.select().from(drafts).all()).toEqual([]);
});

test("a row for an older message never blocks a new draft", async () => {
  const db = seed();
  item(db, "a");
  db.insert(drafts).values({ item_id: "a", answers_message_id: "old@example.test", body: null, failure: "refused", written_at: 1, tries: 0 }).run();
  const { deps: d } = deps(db);
  expect(await draftWaiting(d, NOW)).toBe(1);
});

test("draftsRun writes every due note, then drafts", async () => {
  const db = seed();
  item(db, "a");
  for (let i = 0; i < 5; i++) {
    db.insert(sent_mail).values({
      mailbox_id: "m1", uid: 100 + i, message_id: `s${i}@example.test`, in_reply_to: `q${i}@example.test`, from_address: "jo@example.test", to_addresses: ["sam@example.test"],
      subject: "Re", sent_at: T0 - (i + 1) * 3_600_000, text: `Sent ${i}`,
    }).run();
  }
  const model = createFakeModel({ styleNote: (_i: NoteInput) => ({ ok: true, value: { note: "Short." } }) });
  expect(await draftsRun({ db, model, now: () => NOW }, NOW)).toBe(1);
  expect(db.select().from(writing).get()).toMatchObject({ mailbox_id: "m1", note: "Short." });
  expect(model.calls.styleNote).toHaveLength(1);
  expect(model.calls.draft[0]!.note).toBe("Short.");
});
