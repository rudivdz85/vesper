import { and, desc, eq, gt, inArray, isNull, notExists, notInArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "./db/open";
import { corrections, items, messages, sender_rules, type ItemRow } from "./db/schema";
import { acceptedRules } from "./learning/rules";
import { mask, maskMail } from "./mask";
import type { Model, SortContext, SortInput, SortOutput } from "./model/types";
import { dayTime } from "./rank";
import { getSettings } from "./settings";

export const BATCH = 20;
const TEXT_CHARS = 6000;
const CORRECTIONS = 30;
const CORRECTION_SUBJECT = 100;

// A mail the owner cannot trust the sorting of: never sorted, refused, or low confidence. Tasks are never unsorted.
export const isUnsorted = (item: ItemRow) => item.kind === "mail" && (item.sort_kind === null || (item.confidence ?? 0) < 0.6);

// How a mail the server marked as spam is stored, without a model ever reading it. The 0001 migration writes the same values.
const SPAM = { sort_kind: "noise", urgency: "whenever", summary: "Your mail server marked this as spam.", next_step: "", confidence: 1 };
const newer = alias(messages, "newer");
// Ids of the items whose newest message the mail server marked as spam: a mark is judged on the newest message, as sorting is.
// shortcut: each marked message scans its item's messages (no index on item_id); add one if the view slows with much marked mail.
export const spamItems = (db: Db) => db.select({ id: messages.item_id }).from(messages).where(and(eq(messages.spam, 1), notExists(
  db.select({ id: newer.id }).from(newer).where(and(eq(newer.item_id, messages.item_id),
    or(gt(newer.received_at, messages.received_at), and(eq(newer.received_at, messages.received_at), gt(newer.id, messages.id))))))));

export function inputFor(db: Db, item: ItemRow): SortInput {
  const newest = db.select().from(messages).where(eq(messages.item_id, item.id)).orderBy(desc(messages.received_at), desc(messages.id)).limit(1).get();
  const name = newest ? newest.from_name : item.from_name;
  const address = newest ? newest.from_address : item.from_address ?? "";
  // Subject and text as one, so neither hides the other's keyword. Mask first, then cut: a cut can never split a number the mask would have caught.
  const [subject, text] = maskMail(newest?.subject ?? item.title, newest?.text ?? "");
  return {
    itemId: item.id,
    from: mask(name ? `${name} <${address}>` : address),
    subject,
    text: text.slice(0, TEXT_CHARS),
    area: mask(item.area ?? ""),
    ...(newest && { receivedAt: dayTime(new Date(newest.received_at)) }),
  };
}

export function contextFor(db: Db, now: Date): SortContext {
  const { areas, priorities } = getSettings(db);
  return {
    now: dayTime(now),
    areas: areas.map(mask),
    priorities: mask(priorities),
    rules: acceptedRules(db).map((r) => mask(r.rule)),
    senderRules: db.select().from(sender_rules).all().map((r) => ({ address: mask(r.address), rule: r.rule })),
    corrections: db.select().from(corrections).where(notInArray(corrections.item_id, spamItems(db))).orderBy(desc(corrections.created_at), desc(corrections.id)).limit(CORRECTIONS).all()
      .map((c) => {
        const [subject, summary] = maskMail(c.subject, c.summary);
        return { verdict: c.verdict, from: mask(c.from_address), subject: subject.slice(0, CORRECTION_SUBJECT), summary };
      }),
  };
}

// Sorts the open, unsorted mail, newest first, 20 per model call. Returns the ids that got a kind and urgency.
// A model answer can only change the sorting of the items in its own batch.
export async function sortPending(db: Db, model: Model, now: Date): Promise<{ sorted: string[] }> {
  const t = now.getTime();
  const open = and(eq(items.kind, "mail"), eq(items.state, "open"), isNull(items.sorted_at));
  // Marked mail never reaches the model, pinned or not.
  db.update(items).set({ ...SPAM, sorted_at: t }).where(and(open, inArray(items.id, spamItems(db)))).run();
  const pending = db.select().from(items).where(open).orderBy(desc(items.last_activity_at), desc(items.id)).all();
  const sorted: string[] = [];
  if (!pending.length) return { sorted };

  const ctx = contextFor(db, now);
  const { areas } = getSettings(db);
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    const result = await model.sort(batch.map((item) => inputFor(db, item)), ctx);
    if (!result.ok && (result.reason === "spend_cap" || result.reason === "error")) break; // nothing stored: retried next run

    const answers = new Map<string, SortOutput>();
    if (result.ok) for (const o of result.value) if (!answers.has(o.itemId)) answers.set(o.itemId, o);

    db.transaction((tx) => {
      for (const item of batch) {
        const a = answers.get(item.id);
        const set = a
          ? { sort_kind: a.kind, urgency: a.urgency, summary: a.summary, next_step: a.nextStep, confidence: a.confidence, sorted_at: t, ...(areas.includes(a.area) ? { area: a.area } : {}) }
          : { sort_kind: null, sorted_at: t };
        tx.update(items).set(set).where(eq(items.id, item.id)).run();
        if (a) sorted.push(item.id);
      }
    });
  }
  return { sorted };
}
