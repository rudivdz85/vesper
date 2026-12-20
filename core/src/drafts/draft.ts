import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "../db/open";
import { drafts, items, messages, sent_mail, writing, type MessageRow } from "../db/schema";
import { localIso } from "../ask/local-tools";
import { mask, maskMail } from "../mask";
import { overCap } from "../model/spend";
import type { Model } from "../model/types";
import { examplesFor, ownAddresses, ownWords } from "./writing";

export const DRAFT_FAILED = "I could not write a draft for this mail.";
export const DRAFT_CAP = "I have reached this month's AI spend limit, so I wrote no draft.";
export type DraftDeps = { db: Db; model: Model; now: () => Date };
export type DraftResult = { ok: true; body: string } | { ok: false; sentence: string; noKey?: true };
export type DraftDto = { body: string; inDrafts: boolean; older: boolean } | { sentence: string };

const MAX_CONVERSATION = 8000;
const MAX_BODY = 6000;
const fail = (sentence = DRAFT_FAILED): DraftResult => ({ ok: false, sentence });

export function answeredMessage(db: Db, itemId: string): MessageRow | undefined {
  const rows = db.select().from(messages).where(eq(messages.item_id, itemId)).orderBy(desc(messages.received_at)).all();
  if (!rows[0]) return undefined;
  const own = ownAddresses(db, rows[0].mailbox_id);
  return rows.find((m) => !own.has(m.from_address.toLowerCase()));
}

export async function writeDraft(deps: DraftDeps, itemId: string, instructions?: string, opts?: { fast?: boolean }): Promise<DraftResult> {
  const { db, model, now } = deps;
  const item = db.select({ kind: items.kind }).from(items).where(eq(items.id, itemId)).get();
  const answered = item?.kind === "mail" ? answeredMessage(db, itemId) : undefined;
  if (!answered) return fail();
  const mailboxId = answered.mailbox_id;

  const inbox = db.select().from(messages).where(eq(messages.item_id, itemId)).all();
  const replies = db.select().from(sent_mail)
    .where(and(eq(sent_mail.mailbox_id, mailboxId), inArray(sent_mail.in_reply_to, inbox.map((m) => m.message_id)))).all();
  const own = ownAddresses(db, mailboxId);
  const inboxIds = new Set(inbox.map((m) => m.message_id));
  const turns = [
    ...inbox.map((m) => own.has(m.from_address.toLowerCase())
      // The owner's copy of their own mail (a cc to themselves) is the owner's turn, not someone else's.
      ? { at: m.received_at, from: "The owner", text: m.text === null ? "" : mask(ownWords(m.text)).trim() }
      : { at: m.received_at, from: mask(m.from_name || m.from_address), text: m.text === null ? "" : maskMail(m.subject, m.text)[1].trim() }),
    // A sent reply that also sits in the inbox is that same message, so it is shown once.
    ...replies.filter((r) => !inboxIds.has(r.message_id)).map((r) => ({ at: r.sent_at, from: "The owner", text: r.text === null ? "" : mask(ownWords(r.text)).trim() })),
  ].filter((t) => t.text).sort((a, b) => a.at - b.at);
  // Drop the oldest turns until the rest fit; a newest turn that is too long alone is cut.
  let total = turns.reduce((n, t) => n + t.text.length, 0);
  while (turns.length > 1 && total > MAX_CONVERSATION) total -= turns.shift()!.text.length;
  if (!turns.length) return fail();
  turns[0]!.text = turns[0]!.text.slice(0, MAX_CONVERSATION);
  const conversation = turns.map((t) => ({ from: t.from, at: localIso(t.at), text: t.text }));

  const existing = db.select().from(drafts).where(eq(drafts.item_id, itemId)).get();
  const same = existing?.answers_message_id === answered.message_id;
  const at = now().getTime();
  const store = (set: { body: string | null; failure: "failed" | "refused" | "spend_cap" | null; tries: number }) => {
    const values = { answers_message_id: answered.message_id, written_at: at, put_at: null, ...set };
    db.insert(drafts).values({ item_id: itemId, ...values }).onConflictDoUpdate({ target: drafts.item_id, set: values }).run();
  };
  const failed = (failure: "failed" | "refused" | "spend_cap"): DraftResult => {
    // Read the row now, not before the model call: another call may have stored a body meanwhile, and a failure never replaces a body that answers the same message.
    const latest = db.select().from(drafts).where(eq(drafts.item_id, itemId)).get();
    const keeps = latest?.answers_message_id === answered.message_id;
    if (!(keeps && latest.body)) store({ body: null, failure, tries: (keeps ? latest.tries : 0) + (failure === "failed" ? 1 : 0) });
    return fail(failure === "spend_cap" ? DRAFT_CAP : DRAFT_FAILED);
  };

  if (overCap(db, now())) return failed("spend_cap");
  const style = db.select().from(writing).where(eq(writing.mailbox_id, mailboxId)).get();
  const [subject] = maskMail(answered.subject, answered.text ?? "");
  const result = await model.draft({
    rules: mask(style?.rules ?? ""),
    note: style?.note ? mask(style.note) : null,
    examples: examplesFor(db, mailboxId, answered.reply_to ?? answered.from_address),
    subject,
    conversation,
    instructions: instructions ? mask(instructions) : null,
    current: instructions && same && existing?.body ? mask(existing.body) : null,
    now: localIso(at),
  }, opts);
  if (!result.ok) {
    if (result.reason === "error" && result.detail === "no_key") return { ok: false, sentence: DRAFT_FAILED, noKey: true };
    return failed(result.reason === "spend_cap" || result.reason === "refused" ? result.reason : "failed");
  }
  const body = result.value.body.trim();
  if (!body || body.length > MAX_BODY) return failed("failed");
  store({ body, failure: null, tries: 0 });
  return { ok: true, body };
}

export function draftView(db: Db, itemId: string): DraftDto | null {
  const row = db.select().from(drafts).where(eq(drafts.item_id, itemId)).get();
  const current = row && answeredMessage(db, itemId)?.message_id;
  if (!row || !current) return null;
  if (row.body !== null) return { body: row.body, inDrafts: row.put_at !== null, older: row.answers_message_id !== current };
  if (row.answers_message_id !== current) return null;
  if (row.failure === "spend_cap") return { sentence: DRAFT_CAP };
  return row.failure === "refused" || (row.failure === "failed" && row.tries >= 2) ? { sentence: DRAFT_FAILED } : null;
}

// Only the rows about to be shown are checked, so a view never scans every unput draft.
export function readyDrafts(db: Db, ids: string[]): Set<string> {
  const rows = db.select().from(drafts).where(and(inArray(drafts.item_id, ids), isNotNull(drafts.body), isNull(drafts.put_at))).all();
  return new Set(rows.filter((r) => answeredMessage(db, r.item_id)?.message_id === r.answers_message_id).map((r) => r.item_id));
}
