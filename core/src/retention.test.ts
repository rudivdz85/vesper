import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drafts, items, messages, sent_mail } from "./db/schema";
import { testDb } from "./db/testing";
import { purgeOldText } from "./retention";
import { putSettings } from "./settings";

const DAY = 86_400_000;
const now = new Date(2026, 11, 14, 3, 0);

function seed(db: ReturnType<typeof testDb>, id: string, ageDays: number) {
  db.insert(items).values({ id, kind: "mail", source_id: "mail:x", title: "Subject", summary: `Summary ${id}`, last_activity_at: 1 }).run();
  db.insert(messages).values({
    item_id: id, mailbox_id: "x", uid: 1, message_id: `<${id}@example.test>`, from_address: "sam@example.test",
    subject: "Subject", received_at: now.getTime() - ageDays * DAY, text: "Body", attachments: [], flags: [],
  }).run();
}
const text = (db: ReturnType<typeof testDb>, id: string) => db.select().from(messages).where(eq(messages.item_id, id)).get()!;

test("old text is deleted, summaries stay", () => {
  const db = testDb();
  seed(db, "old", 91);
  seed(db, "new", 89);
  expect(purgeOldText(db, now)).toBe(1);
  expect(text(db, "old").text).toBeNull();
  expect(text(db, "new").text).toBe("Body");
  expect(db.select().from(items).where(eq(items.id, "old")).get()!.summary).toBe("Summary old");
  expect(db.select().from(messages).all()).toHaveLength(2); // rows stay
  expect(purgeOldText(db, now)).toBe(0); // already empty: not counted again
});

test("the age limit is the retentionDays setting", () => {
  const db = testDb();
  seed(db, "a", 31);
  putSettings(db, { retentionDays: 30 });
  expect(purgeOldText(db, now)).toBe(1);
});

test("old sent text and draft bodies are deleted, the rows stay", () => {
  const db = testDb();
  const sentRow = (id: string, ageDays: number) => db.insert(sent_mail).values({
    mailbox_id: "x", uid: 1, message_id: id, from_address: "jo@example.test", to_addresses: [], subject: "Re", sent_at: now.getTime() - ageDays * DAY, text: "Sent",
  }).run();
  const draftRow = (id: string, ageDays: number) => db.insert(drafts).values({
    item_id: id, answers_message_id: `<${id}@example.test>`, body: "Draft", written_at: now.getTime() - ageDays * DAY,
  }).run();
  sentRow("old", 91); sentRow("new", 89);
  draftRow("old", 91); draftRow("new", 89);
  purgeOldText(db, now);
  expect(db.select().from(sent_mail).all().map((r) => [r.message_id, r.text])).toEqual([["old", null], ["new", "Sent"]]);
  expect(db.select().from(drafts).all().map((r) => [r.item_id, r.body])).toEqual([["old", null], ["new", "Draft"]]);
});
