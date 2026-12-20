import { expect, test } from "bun:test";
import { learned_rules, reviews } from "../db/schema";
import { testDb } from "../db/testing";
import { reviewView } from "./view";

const HOUR = 3_600_000;
const now = new Date(2026, 11, 20, 20, 0);
type Outcome = "rules" | "no_rules" | "not_enough" | "over_cap" | "failed";

function seed(db: ReturnType<typeof testDb>, o: { at?: number; outcome?: Outcome; mails?: number; shown?: number; hidden?: number; day?: string } = {}) {
  return db.insert(reviews).values({
    for_date: o.day ?? "2026-12-20", created_at: o.at ?? now.getTime(), outcome: o.outcome ?? "no_rules",
    mails: o.mails ?? 0, shown_not_needed: o.shown ?? 0, needed_hidden: o.hidden ?? 0,
  }).returning().get().id;
}
const offer = (db: ReturnType<typeof testDb>, review_id: number, rule: string, status: "offered" | "accepted" = "offered") =>
  db.insert(learned_rules).values({ review_id, rule, evidence: "You ignored 3 of these. Tested on 20 past mails: fixes 3, breaks none.", status, created_at: 1 }).run();

test("no review, no block", () => expect(reviewView(testDb(), now)).toBeNull());

test("the counts line names both kinds and last week", () => {
  const db = testDb();
  seed(db, { at: now.getTime() - 7 * 24 * HOUR, day: "2026-12-13", mails: 152, shown: 8, hidden: 3, outcome: "rules" });
  seed(db, { mails: 140, shown: 4, hidden: 2 });
  expect(reviewView(db, now)!.lines).toEqual([
    "Mistakes: 6 in 140 mails: 4 shown that did not need you, 2 hidden that did. Last week: 11 in 152.",
    "I found no rule worth suggesting this week.",
  ]);
});

test('one mail is "1 mail"; no mail, no counts line', () => {
  const db = testDb();
  seed(db, { mails: 1, shown: 1, outcome: "rules" });
  expect(reviewView(db, now)!.lines).toEqual(["Mistakes: 1 in 1 mail: 1 shown that did not need you, 0 hidden that did."]);
  const empty = testDb();
  seed(empty, { outcome: "failed" });
  expect(reviewView(empty, now)!.lines).toEqual(["I could not finish this week's review. I will try again next Sunday."]);
});

test('"not enough" shows under the counts, and the other outcomes have their sentence', () => {
  const db = testDb();
  seed(db, { mails: 10, shown: 1, outcome: "not_enough" });
  expect(reviewView(db, now)!.lines).toEqual(["Mistakes: 1 in 10 mails: 1 shown that did not need you, 0 hidden that did.", "Not enough to learn from yet."]);
  const cap = testDb();
  seed(cap, { outcome: "over_cap" });
  expect(reviewView(cap, now)!.lines).toEqual(["I have reached this month's AI spend limit, so I did not review this week."]);
});

test("the block stays while a suggestion is open and leaves 12 hours after the review once none is", () => {
  const db = testDb();
  const id = seed(db, { at: now.getTime() - 13 * HOUR, outcome: "rules", mails: 5 });
  offer(db, id, "Mail from the venue about parking can wait.");
  expect(reviewView(db, now)).not.toBeNull();
  const done = testDb();
  const r = seed(done, { at: now.getTime() - 13 * HOUR, outcome: "rules", mails: 5 });
  offer(done, r, "Mail from the venue about parking can wait.", "accepted");
  expect(reviewView(done, now)).toBeNull();
  expect(reviewView(done, new Date(now.getTime() - 2 * HOUR))).not.toBeNull(); // 11 hours old
});

test("a suggestion is its rule as a question", () => {
  const db = testDb();
  const id = seed(db, { outcome: "rules" });
  offer(db, id, " Mail from the venue about parking can wait. ");
  offer(db, id, "Anything from Sam is urgent");
  offer(db, id, "Old accepted one.", "accepted");
  const s = reviewView(db, now)!.suggestions;
  expect(s.map((x) => x.question)).toEqual(["Mail from the venue about parking can wait?", "Anything from Sam is urgent?"]);
  expect(s[0]!.evidence).toContain("Tested on 20 past mails");
});

test("an unanswered suggestion of an older review is not shown", () => {
  const db = testDb();
  offer(db, seed(db, { at: 1, day: "2026-12-06", outcome: "rules" }), "Old rule.");
  seed(db, { outcome: "no_rules" });
  expect(reviewView(db, now)!.suggestions).toEqual([]);
});

test("last week shows only for the adjacent week and only when it had mail", () => {
  const skipped = testDb();
  seed(skipped, { at: now.getTime() - 14 * 24 * HOUR, day: "2026-12-06", mails: 152, shown: 8, hidden: 3, outcome: "rules" });
  seed(skipped, { mails: 140, shown: 4, hidden: 2 });
  expect(reviewView(skipped, now)!.lines[0]).not.toContain("Last week");
  const empty = testDb();
  seed(empty, { at: now.getTime() - 7 * 24 * HOUR, day: "2026-12-13", mails: 0, outcome: "not_enough" });
  seed(empty, { mails: 140, shown: 4, hidden: 2 });
  expect(reviewView(empty, now)!.lines[0]).not.toContain("Last week");
});

test("a rule that already ends in a question or exclamation mark is not doubled", () => {
  const db = testDb();
  const id = seed(db, { outcome: "rules" });
  offer(db, id, "Is anything from Sam urgent?");
  offer(db, id, "Anything from Sam is urgent!");
  offer(db, id, "Really?!");
  offer(db, id, "Anything from Sam is urgent...");
  expect(reviewView(db, now)!.suggestions.map((x) => x.question)).toEqual([
    "Is anything from Sam urgent?", "Anything from Sam is urgent?", "Really?", "Anything from Sam is urgent?"]);
});
