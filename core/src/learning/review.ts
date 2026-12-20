import { and, asc, desc, eq, gt, inArray, notInArray } from "drizzle-orm";
import type { Db } from "../db/open";
import { corrections, learned_rules, reviews } from "../db/schema";
import { mask, maskMail } from "../mask";
import { overCap } from "../model/spend";
import type { Model } from "../model/types";
import { dayTime, ymd } from "../rank";
import { getSettings } from "../settings";
import { spamItems } from "../sort";
import { acceptedRules, fresh, normalize } from "./rules";
import { passes, testRules, weekCounts, type RuleResult } from "./test";

const CORRECTIONS = 200;
const MIN_CORRECTIONS = 5;
const RULE_CHARS = 160;
const OFFERS = 3;
type Outcome = (typeof reviews.$inferInsert)["outcome"];

function evidence(verdicts: string[], r: RuleResult): string {
  const k = verdicts.length;
  const support = verdicts.every((v) => v === "not_needed") ? `You ignored ${k} of these.`
    : verdicts.every((v) => v === "needed") ? `You marked ${k} of these as needing you.` : `${k} of your corrections point to this.`;
  return `${support} Tested on ${r.tested} past mails: fixes ${r.fixes}, breaks ${r.breaks || "none"}.`;
}

// Runs the weekly review for `day` and stores its outcome. False when a review for that day already exists.
export async function runReview(db: Db, model: Model, now: Date, day = now): Promise<boolean> {
  const for_date = ymd(day);
  if (db.select({ id: reviews.id }).from(reviews).where(eq(reviews.for_date, for_date)).get()) return false;
  const counts = weekCounts(db, now);
  const store = (outcome: Outcome, offered: { rule: string; evidence: string }[] = []) => db.transaction((tx) => {
    // A run that raced this one past the check above already stored the day: store nothing.
    const review = tx.insert(reviews).values({ for_date, created_at: now.getTime(), outcome,
      mails: counts.mails, shown_not_needed: counts.shownNotNeeded, needed_hidden: counts.neededHidden }).onConflictDoNothing().returning({ id: reviews.id }).get();
    if (!review) return false;
    tx.update(learned_rules).set({ status: "expired" }).where(eq(learned_rules.status, "offered")).run();
    if (offered.length) tx.insert(learned_rules).values(offered.map((o) => ({ ...o, review_id: review.id, status: "offered" as const, created_at: now.getTime() }))).run();
    return true;
  });

  // Since the last review that reached the model, so weeks with too few corrections add up.
  const last = db.select({ at: reviews.created_at }).from(reviews).where(inArray(reviews.outcome, ["rules", "no_rules"]))
    .orderBy(desc(reviews.created_at), desc(reviews.id)).limit(1).get();
  const rows = db.select().from(corrections).where(and(last && gt(corrections.created_at, last.at), notInArray(corrections.item_id, spamItems(db))))
    .orderBy(desc(corrections.created_at), desc(corrections.id)).limit(CORRECTIONS).all();
  if (rows.length < MIN_CORRECTIONS) return store("not_enough");
  if (overCap(db, now)) return store("over_cap");

  const verdicts = new Map(rows.map((c, i) => [`c${i + 1}`, c.verdict]));
  const answered = db.select({ rule: learned_rules.rule }).from(learned_rules).where(inArray(learned_rules.status, ["rejected", "removed"]))
    .orderBy(asc(learned_rules.id)).all();
  const res = await model.review({
    now: dayTime(day, now),
    priorities: mask(getSettings(db).priorities),
    corrections: rows.map((c, i) => {
      const [subject, summary] = maskMail(c.subject, c.summary);
      return { id: `c${i + 1}`, verdict: c.verdict, from: mask(c.from_address), subject, summary };
    }),
    acceptedRules: acceptedRules(db).map((r) => mask(r.rule)),
    rejectedRules: answered.map((r) => mask(r.rule)),
  });
  if (!res.ok) return store(res.reason === "spend_cap" ? "over_cap" : "failed");

  // The verdicts of each kept rule's distinct known corrections; the first of two equal rules keeps its own.
  const support = new Map<string, string[]>();
  for (const r of res.value.rules) {
    const rule = r.rule.trim(), ids = [...new Set(r.corrections)].filter((id) => verdicts.has(id));
    if (rule.length <= RULE_CHARS && normalize(rule) && ids.length >= 2 && !support.has(rule)) support.set(rule, ids.map((id) => verdicts.get(id)!));
  }
  const candidates = fresh(db, [...support.keys()]).slice(0, OFFERS);
  if (!candidates.length) return store("no_rules");
  const tested = await testRules(db, model, candidates, now);
  if (!tested.ok) return store("over_cap");
  if (tested.results.every((r) => r.tested === 0)) return store("failed"); // every sort call failed: nothing was tested
  const offered = tested.results.filter(passes).map((r) => ({ rule: r.rule, evidence: evidence(support.get(r.rule)!, r) }));
  return store(offered.length ? "rules" : "no_rules", offered);
}
