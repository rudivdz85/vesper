import { eq, gte, sql } from "drizzle-orm";
import type { Db, ItemRow } from "./db/open";
import { interrupts, items, sender_rules } from "./db/schema";
import { getSettings, type Settings } from "./settings";
import { isUnsorted } from "./sort";

const DAY = 24 * 60 * 60 * 1000;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

// From inclusive to until exclusive, local time. from > until crosses midnight; equal is an empty window.
function inWindow(now: Date, { interruptFrom, interruptUntil }: Settings) {
  const t = now.getHours() * 60 + now.getMinutes(), from = minutes(interruptFrom), until = minutes(interruptUntil);
  return from < until ? t >= from && t < until : from > until && (t >= from || t < until);
}

export function shouldInterrupt(
  item: ItemRow,
  ctx: { now: Date; settings: Settings; sentToday: number; alreadySent: boolean; senderRule: string | null },
): boolean {
  const { now, settings, sentToday, alreadySent, senderRule } = ctx;
  return (
    item.kind === "mail" && item.state === "open" && item.urgency === "now" && !isUnsorted(item) &&
    item.pre_existing === 0 && !alreadySent && senderRule !== "never_interrupt" &&
    settings.setupCompletedAt !== null && now.getTime() >= settings.setupCompletedAt + settings.quietStartDays * DAY &&
    inWindow(now, settings) && sentToday < settings.interruptsPerDay
  );
}

// The interrupts row is written before the event, so a failed emit can never lead to a second notification.
export function maybeInterrupt(
  db: Db,
  itemIds: string[],
  now: Date,
  emit: (e: { type: "interrupt"; itemId: string; title: string; body: string }) => void,
): void {
  const settings = getSettings(db);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (const id of itemIds) {
    const item = db.select().from(items).where(eq(items.id, id)).get();
    if (!item) continue;
    const alreadySent = db.select().from(interrupts).where(eq(interrupts.item_id, id)).get() !== undefined;
    // Counted per item, so rows written earlier in this call hold the cap too.
    const sentToday = db.select().from(interrupts).where(gte(interrupts.sent_at, midnight)).all().length;
    const address = item.from_address?.toLowerCase();
    const rule = address ? db.select().from(sender_rules).where(eq(sql`lower(${sender_rules.address})`, address)).get() : undefined;
    if (!shouldInterrupt(item, { now, settings, sentToday, alreadySent, senderRule: rule?.rule ?? null })) continue;
    db.insert(interrupts).values({ item_id: id, sent_at: now.getTime() }).run();
    // The title is never empty: the Mac app shows no notification for an empty one.
    emit({ type: "interrupt", itemId: id, title: item.from_name || item.from_address || item.area || "Vesper", body: item.summary || item.title });
  }
}
