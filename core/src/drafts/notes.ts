import { and, eq, gte, isNotNull } from "drizzle-orm";
import type { Db } from "../db/open";
import { drafts, mailboxes, messages, sent_mail, writing } from "../db/schema";
import { mask } from "../mask";
import type { DraftDeps } from "./draft";
import { maskAndCut, ownReplies, ownWords } from "./writing";

export const NOTE_MIN_REPLIES = 5;
const NOTE_MAX = 1200;
const WEEK = 7 * 86_400_000;
const HOUR = 3_600_000;

export const replyCount = (db: Db, mailboxId: string): number => ownReplies(db, mailboxId).length;

const stateOf = (db: Db, mailboxId: string) => db.select().from(writing).where(eq(writing.mailbox_id, mailboxId)).get();

export function notesDue(db: Db, now: Date): string[] {
  const at = now.getTime();
  return db.select({ id: mailboxes.id }).from(mailboxes).where(isNotNull(mailboxes.sent_read_at)).all().map((m) => m.id).filter((id) => {
    const w = stateOf(db, id);
    if (w?.note_at != null && w.note_at > at - WEEK) return false;
    if (w?.note_tried_at != null && w.note_tried_at > at - HOUR) return false;
    return replyCount(db, id) >= NOTE_MIN_REPLIES;
  });
}

export function mailboxReady(db: Db, mailboxId: string): boolean {
  const read = db.select({ at: mailboxes.sent_read_at }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).get();
  if (read?.at == null) return false;
  const w = stateOf(db, mailboxId);
  return w?.note_at != null || w?.note_tried_at != null || replyCount(db, mailboxId) < NOTE_MIN_REPLIES;
}

export async function writeNote(deps: DraftDeps, mailboxId: string): Promise<boolean> {
  const { db, model } = deps;
  const at = deps.now().getTime();
  // The try is recorded first, so a failure or a crash waits an hour before the next one.
  db.insert(writing).values({ mailbox_id: mailboxId, note_tried_at: at }).onConflictDoUpdate({ target: writing.mailbox_id, set: { note_tried_at: at } }).run();

  const current = stateOf(db, mailboxId)?.note;
  const replies = ownReplies(db, mailboxId, { limit: 40 }).map((r) => maskAndCut(r.words));
  const answered = new Map<string, string>();
  for (const s of db.select().from(sent_mail).where(and(eq(sent_mail.mailbox_id, mailboxId), isNotNull(sent_mail.in_reply_to), isNotNull(sent_mail.text), gte(sent_mail.sent_at, at - WEEK))).all()) {
    const sentWords = ownWords(s.text!);
    if (sentWords && !answered.has(s.in_reply_to!)) answered.set(s.in_reply_to!, sentWords);
  }
  const inMailbox = new Set(db.select({ item: messages.item_id }).from(messages).where(eq(messages.mailbox_id, mailboxId)).all().map((m) => m.item));
  const pairs = db.select().from(drafts).where(isNotNull(drafts.body)).all()
    .filter((d) => inMailbox.has(d.item_id) && answered.has(d.answers_message_id))
    .map((d) => ({ draft: mask(d.body!), sent: mask(answered.get(d.answers_message_id)!) }));

  const result = await model.styleNote({ current: current ? mask(current) : null, replies, pairs });
  const text = result.ok ? result.value.note.trim() : "";
  if (!text || text.length > NOTE_MAX) return false;
  db.update(writing).set({ note: text, note_at: at }).where(eq(writing.mailbox_id, mailboxId)).run();
  return true;
}
