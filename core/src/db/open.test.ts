import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { items, messages } from "./schema";
import * as schema from "./schema";

const DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

// A copy of the migrations folder that stops before the spam mark, to stand in for a database made by the version before it.
function before() {
  const dir = mkdtempSync(join(tmpdir(), "vesper-migrate-"));
  const journal = JSON.parse(readFileSync(join(DIR, "meta/_journal.json"), "utf8"));
  mkdirSync(join(dir, "meta"));
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }));
  copyFileSync(join(DIR, `${journal.entries[0].tag}.sql`), join(dir, `${journal.entries[0].tag}.sql`));
  return dir;
}

test("the spam migration marks old messages by their subject and re-sorts unpinned items in any state whose newest message is marked", () => {
  const client = new Database(":memory:");
  const old = drizzle({ client });
  migrate(old, { migrationsFolder: before() });
  // Each item was sorted as urgent before the fix; its messages arrive one second apart, in the order given.
  const seed = (id: string, subjects: string[], o: { state?: string; pinned?: number } = {}) => {
    client.query("INSERT INTO items (id, kind, source_id, title, last_activity_at, state, pinned, sort_kind, urgency, summary, next_step, confidence, sorted_at) VALUES (?, 'mail', 'mail:m1', ?, 2000, ?, ?, 'needs_action', 'now', 'Payment failed', 'Pay', 0.9, 2000)")
      .run(id, subjects[0]!, o.state ?? "open", o.pinned ?? 0);
    subjects.forEach((subject, i) => client.query("INSERT INTO messages (item_id, mailbox_id, uid, message_id, from_address, subject, received_at, attachments, flags) VALUES (?, 'm1', ?, ?, 'offers@example.test', ?, ?, '[]', '[]')")
      .run(id, i + 1, `${id}-${i}@example.test`, subject, 1000 * (i + 1)));
  };
  seed("seen", ["Account notice", "  ***SPAM*** Payment failed"]);
  seed("pinned", ["[junk] Payment failed"], { pinned: 1 });
  seed("closed", ["(Spam) Payment failed"], { state: "done" });
  seed("older-marked", ["{SPAM} Payment failed", "Re: Payment failed"]);
  seed("near-miss", ["Spam report for March"]);
  seed("later", ["[SPAM] Payment failed"], { state: "later" });
  seed("elsewhere", ["*JUNK* Payment failed"], { state: "handled_elsewhere" });

  const db = drizzle({ client, schema });
  migrate(db, { migrationsFolder: DIR });
  const item = (id: string) => db.select().from(items).where(eq(items.id, id)).get()!;
  const marks = (id: string) => db.select().from(messages).where(eq(messages.item_id, id)).orderBy(messages.received_at).all().map((m) => m.spam);

  expect([marks("seen"), marks("pinned"), marks("closed"), marks("older-marked"), marks("near-miss")]).toEqual([[0, 1], [1], [1], [1, 0], [0]]);
  expect(item("seen")).toMatchObject({ state: "open", sort_kind: "noise", urgency: "whenever", summary: "Your mail server marked this as spam.", next_step: "", confidence: 1 });
  expect(item("seen").sorted_at).toBeGreaterThan(Date.now() - 60_000);
  const spam = { sort_kind: "noise", urgency: "whenever", summary: "Your mail server marked this as spam.", next_step: "", confidence: 1 };
  expect(item("later")).toMatchObject({ state: "later", ...spam });
  expect(item("elsewhere")).toMatchObject({ state: "handled_elsewhere", ...spam });
  const untouched = { sort_kind: "needs_action", urgency: "now", summary: "Payment failed", next_step: "Pay", confidence: 0.9, sorted_at: 2000 };
  expect(item("pinned")).toMatchObject({ pinned: 1, state: "open", ...untouched });
  expect(item("closed")).toMatchObject({ state: "done", ...spam });
  expect(item("older-marked")).toMatchObject(untouched);
  expect(item("near-miss")).toMatchObject(untouched);
});
