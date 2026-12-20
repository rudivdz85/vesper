import { and, count, desc, eq, gt, gte, inArray, isNotNull, lt, max, notExists, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/open";
import { corrections, items, messages, type ItemRow } from "../db/schema";
import { mask } from "../mask";
import type { Model, SortOutput } from "../model/types";
import { alwaysShowOf, dayTime, ymd } from "../rank";
import { BATCH, contextFor, inputFor, spamItems } from "../sort";

const WEEK = 7 * 86_400_000;
const EACH = 40;

export interface RuleResult { rule: string; tested: number; fixes: number; breaks: number; hidesNeeded: number }

// Whether the panel would put a mail in front of the owner, judged the way rank.ts does.
export function shown(o: { kind: string | null; urgency: string | null; confidence: number | null }, from: string, alwaysShow: Set<string>): boolean {
  return o.kind === null || (o.confidence ?? 0) < 0.6 || alwaysShow.has(from)
    || ((o.kind === "needs_reply" || o.kind === "needs_action") && (o.urgency === "now" || o.urgency === "today"));
}
const fromOf = (item: ItemRow) => (item.from_address ?? "").toLowerCase();

export const passes = (r: RuleResult) => r.fixes >= 2 && r.fixes > r.breaks && r.hidesNeeded === 0;

export function weekCounts(db: Db, now: Date): { mails: number; shownNotNeeded: number; neededHidden: number } {
  const t = now.getTime();
  const spam = spamItems(db);
  const mails = db.select({ n: count() }).from(items)
    .where(and(eq(items.kind, "mail"), gte(items.sorted_at, t - WEEK), lt(items.sorted_at, t), notInArray(items.id, spam))).get()!.n;
  const by = (verdict: "needed" | "not_needed") => db.select({ n: count() }).from(corrections)
    .where(and(eq(corrections.verdict, verdict), gte(corrections.created_at, t - WEEK), lt(corrections.created_at, t), notInArray(corrections.item_id, spam))).get()!.n;
  return { mails, shownNotNeeded: by("not_needed"), neededHidden: by("needed") };
}

const later = alias(corrections, "later");

// Corrected mail (truth: its newest verdict) and mail the owner dealt with and did not correct (truth: how it was sorted).
export function testSet(db: Db): { item: ItemRow; truth: boolean }[] {
  const alwaysShow = alwaysShowOf(db);
  // Text deleted after 90 days: such mail cannot be tested. Spam never reaches a model.
  const testable = and(eq(items.kind, "mail"), notInArray(items.id, spamItems(db)), isNotNull(
    db.select({ text: messages.text }).from(messages).where(eq(messages.item_id, items.id)).orderBy(desc(messages.received_at), desc(messages.id)).limit(1)));
  const corrected = db.select({ item: items, verdict: corrections.verdict }).from(corrections).innerJoin(items, eq(items.id, corrections.item_id))
    .where(and(testable, notExists(db.select({ x: sql`1` }).from(later).where(and(eq(later.item_id, corrections.item_id),
      or(gt(later.created_at, corrections.created_at), and(eq(later.created_at, corrections.created_at), gt(later.id, corrections.id))))))))
    .orderBy(desc(corrections.created_at), desc(corrections.id)).limit(EACH).all();
  const dealt = db.select().from(items)
    .where(and(testable, isNotNull(items.sort_kind), or(inArray(items.state, ["done", "handled_elsewhere"]), isNotNull(items.seen_at)),
      notExists(db.select({ x: sql`1` }).from(corrections).where(eq(corrections.item_id, items.id)))))
    .orderBy(desc(items.last_activity_at), desc(items.id)).limit(EACH).all();
  return [
    ...corrected.map((c) => ({ item: c.item, truth: c.verdict === "needed" })),
    ...dealt.map((item) => ({ item, truth: shown({ kind: item.sort_kind, urgency: item.urgency, confidence: item.confidence }, fromOf(item), alwaysShow) })),
  ];
}

// Sorts the test set once with the accepted rules, then once per candidate with it added, and counts what each candidate changes.
// shortcut: one run per rule, so the sorter's own variation can count as a fix or a break; run each twice if suggestions look noisy.
export async function testRules(db: Db, model: Model, rules: string[], now: Date):
  Promise<{ ok: true; results: RuleResult[] } | { ok: false; reason: "spend_cap" }> {
  if (!rules.length) return { ok: true, results: [] };
  const set = testSet(db);
  const alwaysShow = alwaysShowOf(db);
  const ctx = contextFor(db, now);
  // By the local day of each mail's newest message, sorted as of that day's newest message, so "today" means what it meant then.
  const days = new Map<string, { at: number; mails: ItemRow[] }>();
  for (const { item } of set) {
    const at = db.select({ at: max(messages.received_at) }).from(messages).where(eq(messages.item_id, item.id)).get()!.at!;
    const key = ymd(new Date(at)), day = days.get(key) ?? { at, mails: [] };
    days.set(key, day);
    day.at = Math.max(day.at, at);
    day.mails.push(item);
  }

  // Whether each answered mail would be shown; null on spend_cap. A failed batch or a missing answer leaves its mails out.
  const run = async (withRules: string[]): Promise<Map<string, boolean> | null> => {
    const shownBy = new Map<string, boolean>();
    for (const day of days.values()) {
      for (let i = 0; i < day.mails.length; i += BATCH) {
        const batch = day.mails.slice(i, i + BATCH);
        // No correction examples: they would leak the answers.
        const result = await model.sort(batch.map((item) => inputFor(db, item)), { ...ctx, now: dayTime(new Date(day.at)), corrections: [], rules: withRules });
        if (!result.ok) {
          if (result.reason === "spend_cap") return null;
          continue;
        }
        const answers = new Map<string, SortOutput>();
        for (const o of result.value) if (!answers.has(o.itemId)) answers.set(o.itemId, o);
        for (const item of batch) {
          const a = answers.get(item.id);
          if (a) shownBy.set(item.id, shown(a, fromOf(item), alwaysShow));
        }
      }
    }
    return shownBy;
  };

  const base = await run(ctx.rules);
  if (!base) return { ok: false, reason: "spend_cap" };
  const results: RuleResult[] = [];
  for (const rule of rules) {
    const withRule = await run([...ctx.rules, mask(rule)]);
    if (!withRule) return { ok: false, reason: "spend_cap" };
    const r = { rule, tested: 0, fixes: 0, breaks: 0, hidesNeeded: 0 };
    for (const { item, truth } of set) {
      const b = base.get(item.id), w = withRule.get(item.id);
      if (b === undefined || w === undefined) continue;
      r.tested++;
      if (b !== truth && w === truth) r.fixes++;
      if (b === truth && w !== truth) r.breaks++;
      if (truth && b && !w) r.hidesNeeded++;
    }
    results.push(r);
  }
  return { ok: true, results };
}
