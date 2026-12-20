import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { drafts, items, mailboxes, messages, sent_mail, writing } from "../db/schema";
import { testDb } from "../db/testing";
import { createFakeModel } from "../model/fake";
import type { ModelResult, NoteInput } from "../model/types";
import { NOTE_MIN_REPLIES, mailboxReady, notesDue, replyCount, writeNote } from "./notes";

const NOW = new Date("2026-12-14T10:00:00+02:00");
const DAY = 86_400_000;
const HOUR = 3_600_000;
let seq = 0;

function seed(replies: number, o: { read?: boolean } = {}): Db {
  seq = 0;
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "m1", area: "Events", kind: "password", added_at: 0, sent_read_at: o.read === false ? null : NOW.getTime() }).run();
  for (let i = 0; i < replies; i++) sent(db, { sent_at: NOW.getTime() - (30 + i) * DAY });
  return db;
}
function sent(db: Db, o: Partial<typeof sent_mail.$inferInsert> = {}) {
  const n = ++seq;
  db.insert(sent_mail).values({
    mailbox_id: "m1", uid: n, message_id: `out${n}@example.test`, in_reply_to: `in${n}@example.test`, from_address: "jo@example.test",
    to_addresses: ["sam@example.test"], subject: "Re: Load-in", sent_at: NOW.getTime(), text: `Answer ${n}`, ...o,
  }).run();
  return `out${n}@example.test`;
}
const note = (db: Db) => db.select().from(writing).where(eq(writing.mailbox_id, "m1")).get();
const setup = (db: Db, script?: (i: NoteInput) => ModelResult<{ note: string }>) => {
  const model = createFakeModel(script ? { styleNote: script } : undefined);
  return { model, deps: { db, model, now: () => NOW } };
};
const fail: ModelResult<{ note: string }> = { ok: false, reason: "error" };

test("no note with fewer than five replies, and the mailbox is ready without one", () => {
  const db = seed(NOTE_MIN_REPLIES - 1);
  expect(replyCount(db, "m1")).toBe(4);
  expect(notesDue(db, NOW)).toEqual([]);
  expect(mailboxReady(db, "m1")).toBe(true);
});

test("a note is due once the Sent folder is read, and again when it is seven days old", async () => {
  const unread = seed(5, { read: false });
  expect(notesDue(unread, NOW)).toEqual([]);
  expect(mailboxReady(unread, "m1")).toBe(false);

  const db = seed(5);
  expect(notesDue(db, NOW)).toEqual(["m1"]);
  expect(mailboxReady(db, "m1")).toBe(false);
  const { model, deps } = setup(db);
  expect(await writeNote(deps, "m1")).toBe(true);
  expect(model.calls.styleNote).toHaveLength(1);
  expect(note(db)).toMatchObject({ note: "Fake note.", note_at: NOW.getTime(), note_tried_at: NOW.getTime(), rules: "" });
  expect(notesDue(db, NOW)).toEqual([]);
  expect(notesDue(db, new Date(NOW.getTime() + 7 * DAY - 1))).toEqual([]);
  expect(notesDue(db, new Date(NOW.getTime() + 7 * DAY))).toEqual(["m1"]);
  expect(mailboxReady(db, "m1")).toBe(true);
});

test("a failed note waits an hour", async () => {
  const db = seed(5);
  const { deps } = setup(db, () => fail);
  expect(await writeNote(deps, "m1")).toBe(false);
  expect(note(db)).toMatchObject({ note: null, note_at: null, note_tried_at: NOW.getTime() });
  expect(notesDue(db, new Date(NOW.getTime() + 59 * 60_000))).toEqual([]);
  expect(notesDue(db, new Date(NOW.getTime() + HOUR))).toEqual(["m1"]);
  expect(mailboxReady(db, "m1")).toBe(true);
});

test("the note sees masked replies and this week's draft-and-sent pairs", async () => {
  const db = seed(5);
  db.insert(items).values({ id: "i1", kind: "mail", source_id: "mail:i1", title: "Load-in", last_activity_at: 0 }).run();
  db.insert(items).values({ id: "i2", kind: "mail", source_id: "mail:i2", title: "Rider", last_activity_at: 0 }).run();
  db.insert(items).values({ id: "i3", kind: "mail", source_id: "mail:i3", title: "Other box", last_activity_at: 0 }).run();
  const inMsg = (item: string, mailbox: string, id: string, uid: number) => db.insert(messages).values({
    item_id: item, mailbox_id: mailbox, uid, message_id: id, from_name: "Sam", from_address: "sam@example.test",
    subject: "Load-in", received_at: 0, text: "Hi", attachments: [], flags: [],
  }).run();
  inMsg("i1", "m1", "recent@example.test", 1);
  inMsg("i2", "m1", "old@example.test", 2);
  inMsg("i3", "m2", "other@example.test", 3);
  const draft = (item: string, answers: string, body: string | null) => db.insert(drafts).values({ item_id: item, answers_message_id: answers, body, written_at: 0, put_at: null, failure: null, tries: 0 }).run();
  draft("i1", "recent@example.test", "Draft card 4111 1111 1111 1111.");
  draft("i2", "old@example.test", "An old draft.");
  draft("i3", "other@example.test", "Another box's draft.");
  sent(db, { in_reply_to: "recent@example.test", sent_at: NOW.getTime() - 2 * DAY, text: "Sent card 4111 1111 1111 1111.\n\nOn Mon, Sam wrote:\n> Hi" });
  sent(db, { in_reply_to: "old@example.test", sent_at: NOW.getTime() - 9 * DAY, text: "An old answer." });
  sent(db, { in_reply_to: "other@example.test", sent_at: NOW.getTime() - 1 * DAY, text: "Not this box." });
  db.update(sent_mail).set({ mailbox_id: "m2" }).where(eq(sent_mail.in_reply_to, "other@example.test")).run();
  db.insert(writing).values({ mailbox_id: "m1", note: "Old note, code 123456 for the account.", rules: "R" }).run();

  const { model, deps } = setup(db);
  await writeNote(deps, "m1");
  const input = model.calls.styleNote[0]!;
  expect(input.pairs).toEqual([{ draft: "Draft card [CARD NUMBER].", sent: "Sent card [CARD NUMBER]." }]);
  expect(input.replies).toContain("Sent card [CARD NUMBER].");
  expect(input.replies.join("\n")).not.toContain("4111");
  expect(input.current).not.toContain("123456");
  expect(input.current).toContain("Old note");
});

test("the note sees at most the newest forty replies, and no pair for a draft without a body", async () => {
  const db = seed(45);
  db.insert(items).values({ id: "i1", kind: "mail", source_id: "mail:i1", title: "Load-in", last_activity_at: 0 }).run();
  db.insert(messages).values({ item_id: "i1", mailbox_id: "m1", uid: 1, message_id: "recent@example.test", from_name: "Sam", from_address: "sam@example.test", subject: "Load-in", received_at: 0, text: "Hi", attachments: [], flags: [] }).run();
  db.insert(drafts).values({ item_id: "i1", answers_message_id: "recent@example.test", body: null, written_at: 0, put_at: null, failure: "failed", tries: 1 }).run();
  sent(db, { in_reply_to: "recent@example.test", sent_at: NOW.getTime() - DAY, text: "Newest." });
  const { model, deps } = setup(db);
  await writeNote(deps, "m1");
  const input = model.calls.styleNote[0]!;
  expect(input.replies).toHaveLength(40);
  expect(input.replies[0]).toBe("Newest.");
  expect(input.current).toBeNull();
  expect(input.pairs).toEqual([]);
});

test("each reply reaches the note call cut to 1,500 characters", async () => {
  const db = seed(5);
  sent(db, { sent_at: NOW.getTime() - DAY, text: "Thanks for the load-in times. ".repeat(167).slice(0, 5000) });
  const { model, deps } = setup(db);
  await writeNote(deps, "m1");
  const { replies } = model.calls.styleNote[0]!;
  expect(replies[0]).toStartWith("Thanks for the load-in times.");
  expect(replies[0]).toHaveLength(1500);
  for (const r of replies) expect(r.length).toBeLessThanOrEqual(1500);
});

test("writing a note never changes the owner's rules", async () => {
  const db = seed(5);
  db.insert(writing).values({ mailbox_id: "m1", rules: "Never use exclamation marks." }).run();
  const { deps } = setup(db);
  expect(await writeNote(deps, "m1")).toBe(true);
  expect(note(db)).toMatchObject({ note: "Fake note.", rules: "Never use exclamation marks." });
});

test("a note is stored trimmed, and an empty one or one over 1,200 characters is not", async () => {
  const db = seed(5);
  let text = "  Short and warm.  \n";
  const { deps } = setup(db, () => ({ ok: true, value: { note: text } }));
  expect(await writeNote(deps, "m1")).toBe(true);
  expect(note(db)!.note).toBe("Short and warm.");

  const long = seed(5);
  text = "x".repeat(1201);
  const l = setup(long, () => ({ ok: true, value: { note: text } }));
  expect(await writeNote(l.deps, "m1")).toBe(false);
  expect(note(long)).toMatchObject({ note: null, note_at: null, note_tried_at: NOW.getTime() });
  text = "x".repeat(1200);
  expect(await writeNote(l.deps, "m1")).toBe(true);
  expect(note(long)!.note).toBe(text);

  const empty = seed(5);
  text = "   ";
  expect(await writeNote(setup(empty, () => ({ ok: true, value: { note: text } })).deps, "m1")).toBe(false);
  expect(note(empty)).toMatchObject({ note: null, note_at: null, note_tried_at: NOW.getTime() });
});

test("a failed try keeps the note already stored", async () => {
  const db = seed(5);
  db.insert(writing).values({ mailbox_id: "m1", note: "Kept.", note_at: NOW.getTime() - 8 * DAY, rules: "" }).run();
  expect(await writeNote(setup(db, () => fail).deps, "m1")).toBe(false);
  expect(note(db)).toMatchObject({ note: "Kept.", note_at: NOW.getTime() - 8 * DAY, note_tried_at: NOW.getTime() });
});
