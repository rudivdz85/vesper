import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { learned_rules, reviews } from "../db/schema";
import { testDb } from "../db/testing";
import { acceptedRules, answerRule, fresh, normalize, removeRule } from "./rules";

type Status = "offered" | "accepted" | "rejected" | "expired" | "removed";
const now = new Date(2026, 11, 20, 18, 0);

function review(db: ReturnType<typeof testDb>, for_date: string, created_at: number) {
  return db.insert(reviews).values({ for_date, created_at, outcome: "rules", mails: 0, shown_not_needed: 0, needed_hidden: 0 }).returning().get().id;
}
function rule(db: ReturnType<typeof testDb>, status: Status, text: string, review_id = 1) {
  return db.insert(learned_rules).values({ review_id, rule: text, evidence: "e", status, created_at: 1 }).returning().get().id;
}
const row = (db: ReturnType<typeof testDb>, id: number) => db.select().from(learned_rules).where(eq(learned_rules.id, id)).get()!;

test("normalize keeps lower-case letters and digits with single spaces", () => {
  expect(normalize("  Move Ticketing,  newsletters to CAN-wait 2!")).toBe("move ticketing newsletters to can wait 2");
});

test("a rejected rule is never offered again, however it is written", () => {
  const db = testDb();
  rule(db, "rejected", "Move ticketing newsletters to Can wait.");
  expect(fresh(db, ["move ticketing  newsletters to can wait", "Move invoices to Needs you."])).toEqual(["Move invoices to Needs you."]);
});

test("a removed or accepted rule is not offered again; an expired or unanswered one may be", () => {
  const db = testDb();
  rule(db, "removed", "Rule removed.");
  rule(db, "accepted", "Rule accepted.");
  rule(db, "expired", "Rule expired.");
  rule(db, "offered", "Rule offered.");
  expect(fresh(db, ["Rule removed.", "Rule accepted.", "Rule expired.", "Rule offered."])).toEqual(["Rule expired.", "Rule offered."]);
});

test("fresh drops a repeat within the same answer", () => {
  expect(fresh(testDb(), ["Move a to b.", "move A to B", "Move c to d."])).toEqual(["Move a to b.", "Move c to d."]);
});

test("Yes accepts and No rejects an open suggestion", () => {
  const db = testDb();
  const r = review(db, "2026-12-20", 100);
  const a = rule(db, "offered", "A.", r);
  const b = rule(db, "offered", "B.", r);
  expect(answerRule(db, a, "yes", now)).toBe("ok");
  expect(answerRule(db, b, "no", now)).toBe("ok");
  expect(row(db, a)).toMatchObject({ status: "accepted", answered_at: now.getTime() });
  expect(row(db, b)).toMatchObject({ status: "rejected", answered_at: now.getTime() });
});

test("an answer to a closed or expired suggestion changes nothing", () => {
  const db = testDb();
  const old = review(db, "2026-12-13", 50);
  const latest = review(db, "2026-12-20", 100);
  const accepted = rule(db, "accepted", "A.", latest);
  const expired = rule(db, "expired", "E.", latest);
  const stale = rule(db, "offered", "S.", old); // a newer review closed it
  const before = db.select().from(learned_rules).all();
  expect(answerRule(db, accepted, "no", now)).toBe("closed");
  expect(answerRule(db, expired, "yes", now)).toBe("closed");
  expect(answerRule(db, stale, "yes", now)).toBe("closed");
  expect(answerRule(db, 999, "yes", now)).toBe("missing");
  expect(db.select().from(learned_rules).all()).toEqual(before);
});

test("the latest review is the highest created_at, then the highest id", () => {
  const db = testDb();
  const first = review(db, "2026-12-13", 100);
  const second = review(db, "2026-12-20", 100); // same time: higher id wins
  const a = rule(db, "offered", "A.", first);
  const b = rule(db, "offered", "B.", second);
  expect(answerRule(db, a, "yes", now)).toBe("closed");
  expect(answerRule(db, b, "yes", now)).toBe("ok");
});

test("acceptedRules lists accepted rules, oldest answer first", () => {
  const db = testDb();
  const r = review(db, "2026-12-20", 100);
  const a = rule(db, "offered", "First.", r);
  const b = rule(db, "offered", "Second.", r);
  rule(db, "offered", "Open.", r);
  rule(db, "rejected", "No.", r);
  answerRule(db, b, "yes", new Date(1000));
  answerRule(db, a, "yes", new Date(2000));
  expect(acceptedRules(db)).toEqual([{ id: b, rule: "Second." }, { id: a, rule: "First." }]);
});

test("removeRule removes only an accepted rule", () => {
  const db = testDb();
  const accepted = rule(db, "accepted", "A.");
  const offered = rule(db, "offered", "O.");
  expect(removeRule(db, accepted, now)).toBe(true);
  expect(row(db, accepted)).toMatchObject({ status: "removed", answered_at: now.getTime() });
  expect(removeRule(db, accepted, now)).toBe(false);
  expect(removeRule(db, offered, now)).toBe(false);
  expect(row(db, offered).status).toBe("offered");
});
