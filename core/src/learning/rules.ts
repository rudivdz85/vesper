import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/open";
import { learned_rules, reviews } from "../db/schema";

export const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function acceptedRules(db: Db): { id: number; rule: string }[] {
  return db.select({ id: learned_rules.id, rule: learned_rules.rule }).from(learned_rules)
    .where(eq(learned_rules.status, "accepted")).orderBy(asc(learned_rules.answered_at), asc(learned_rules.id)).all();
}

// Only an offered rule of the latest review can be answered; a newer review closes older offers.
export function answerRule(db: Db, id: number, answer: "yes" | "no", now: Date): "ok" | "missing" | "closed" {
  const row = db.select().from(learned_rules).where(eq(learned_rules.id, id)).get();
  if (!row) return "missing";
  const latest = db.select({ id: reviews.id }).from(reviews).orderBy(desc(reviews.created_at), desc(reviews.id)).limit(1).get();
  if (row.status !== "offered" || row.review_id !== latest?.id) return "closed";
  db.update(learned_rules).set({ status: answer === "yes" ? "accepted" : "rejected", answered_at: now.getTime() })
    .where(and(eq(learned_rules.id, id), eq(learned_rules.status, "offered"))).run();
  return "ok";
}

export function removeRule(db: Db, id: number, now: Date): boolean {
  return db.update(learned_rules).set({ status: "removed", answered_at: now.getTime() })
    .where(and(eq(learned_rules.id, id), eq(learned_rules.status, "accepted"))).returning({ id: learned_rules.id }).all().length > 0;
}

// Drops rules the owner answered (accepted, rejected or removed) and repeats within the list. An unanswered suggestion is not a No.
export function fresh(db: Db, rules: string[]): string[] {
  const seen = new Set(db.select({ rule: learned_rules.rule }).from(learned_rules)
    .where(inArray(learned_rules.status, ["accepted", "rejected", "removed"])).all().map((r) => normalize(r.rule)));
  return rules.filter((r) => {
    const n = normalize(r);
    return !seen.has(n) && !!seen.add(n);
  });
}
