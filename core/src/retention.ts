import { and, isNotNull, lt } from "drizzle-orm";
import type { Db } from "./db/open";
import { drafts, messages, sent_mail } from "./db/schema";
import { getSettings } from "./settings";

const DAY = 86_400_000;

// Deletes only the text of old messages, sent mail and draft bodies; the rows and the items' summaries stay.
export function purgeOldText(db: Db, now: Date): number {
  const cutoff = now.getTime() - getSettings(db).retentionDays * DAY;
  db.update(sent_mail).set({ text: null }).where(and(lt(sent_mail.sent_at, cutoff), isNotNull(sent_mail.text))).run();
  db.update(drafts).set({ body: null }).where(and(lt(drafts.written_at, cutoff), isNotNull(drafts.body))).run();
  return db.update(messages).set({ text: null })
    .where(and(lt(messages.received_at, cutoff), isNotNull(messages.text))).returning({ id: messages.id }).all().length;
}
