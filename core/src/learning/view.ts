import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { learned_rules, reviews } from "../db/schema";
import { ymd } from "../rank";

export interface ReviewDto { lines: string[]; suggestions: { id: number; question: string; evidence: string }[] }

const HOLDS = 12 * 3_600_000;
const OUTCOME: Record<string, string | undefined> = {
  not_enough: "Not enough to learn from yet.",
  over_cap: "I have reached this month's AI spend limit, so I did not review this week.",
  failed: "I could not finish this week's review. I will try again next Sunday.",
  no_rules: "I found no rule worth suggesting this week.",
};
const question = (rule: string) => `${rule.trim().replace(/[.!?]+$/, "")}?`;
const weekBefore = (day: string) => { const [y, m, d] = day.split("-").map(Number); return ymd(new Date(y!, m! - 1, d! - 7)); };

// The latest review while it has an open suggestion or is under 12 hours old.
export function reviewView(db: Db, now: Date): ReviewDto | null {
  const [latest, before] = db.select().from(reviews).orderBy(desc(reviews.created_at), desc(reviews.id)).limit(2).all();
  if (!latest) return null;
  const suggestions = db.select().from(learned_rules).where(and(eq(learned_rules.review_id, latest.id), eq(learned_rules.status, "offered")))
    .orderBy(asc(learned_rules.id)).all().map((r) => ({ id: r.id, question: question(r.rule), evidence: r.evidence }));
  if (suggestions.length === 0 && now.getTime() - latest.created_at >= HOLDS) return null;
  const lines: string[] = [];
  if (latest.mails > 0) {
    const last = before && before.mails > 0 && before.for_date === weekBefore(latest.for_date) ? ` Last week: ${before.shown_not_needed + before.needed_hidden} in ${before.mails}.` : "";
    lines.push(`Mistakes: ${latest.shown_not_needed + latest.needed_hidden} in ${latest.mails} ${latest.mails === 1 ? "mail" : "mails"}: ${latest.shown_not_needed} shown that did not need you, ${latest.needed_hidden} hidden that did.${last}`);
  }
  const sentence = OUTCOME[latest.outcome];
  if (sentence) lines.push(sentence);
  return { lines, suggestions };
}
