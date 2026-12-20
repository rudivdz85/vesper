import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { corrections, items, learned_rules, messages, reviews } from "../db/schema";
import { testDb } from "../db/testing";
import { createFakeModel } from "../model/fake";
import type { ModelResult, ReviewInput, ReviewOutput, SortContext, SortInput } from "../model/types";
import { putSettings } from "../settings";
import { runReview } from "./review";
import { weekCounts } from "./test";

const now = new Date(2026, 11, 20, 18, 0); // a Sunday evening
const DAY = 86_400_000;
const RULE = "Move ticketing newsletters to Can wait.";
let seq = 0;

function seedMail(db: Db, o: { text?: string | null; spam?: number; subject?: string } = {}) {
  const n = ++seq, id = `mail:x:${n}`, at = now.getTime() - 2 * DAY + n * 1000, subject = o.subject ?? `Subject ${n}`;
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:x", area: "Home", title: subject, from_address: "sam@example.test", last_activity_at: at,
    state: "done", sort_kind: "info", urgency: "whenever", confidence: 0.9, sorted_at: at,
  }).run();
  db.insert(messages).values({
    item_id: id, mailbox_id: "x", uid: n, message_id: `<${n}@example.test>`, from_name: "Sam Sender", from_address: "sam@example.test",
    subject, received_at: at, text: o.text === undefined ? "Hello" : o.text, attachments: [], flags: [], spam: o.spam ?? 0,
  }).run();
  return id;
}
function correct(db: Db, item_id: string, verdict: "needed" | "not_needed" = "not_needed", created_at = now.getTime() - DAY, subject = "S") {
  db.insert(corrections).values({ item_id, verdict, from_address: "sam@example.test", subject, summary: "Sum", created_at }).run();
}
// n corrected mails, each corrected `verdict` at `at` plus its index in ms.
function corrected(db: Db, n: number, at = now.getTime() - DAY, verdict: "needed" | "not_needed" = "not_needed") {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = seedMail(db);
    correct(db, id, verdict, at + i);
    ids.push(id);
  }
  return ids;
}
function pastReview(db: Db, for_date: string, created_at: number, outcome: "rules" | "no_rules" | "not_enough" = "rules") {
  return db.insert(reviews).values({ for_date, created_at, outcome, mails: 0, shown_not_needed: 0, needed_hidden: 0 }).returning().get().id;
}
const reviewOf = (db: Db, for_date: string) => db.select().from(reviews).where(eq(reviews.for_date, for_date)).get();
const rulesOf = (db: Db) => db.select().from(learned_rules).all();
// A sorter that shows the `shownWithout` mails without RULE and nothing with it.
function sorter(shownWithout: Set<string>, review: (i: ReviewInput) => ModelResult<ReviewOutput>) {
  return createFakeModel({
    review,
    sort: (inputs: SortInput[], ctx: SortContext) => ({
      ok: true,
      value: inputs.map((i) => {
        const show = shownWithout.has(i.itemId) && !ctx.rules.includes(RULE);
        return { itemId: i.itemId, kind: show ? "needs_reply" : "info", urgency: show ? "today" : "whenever", area: "Home", summary: "Sum", nextStep: "Next", confidence: 0.9 };
      }),
    }),
  });
}
const ok = (rules: ReviewOutput["rules"]) => ({ ok: true as const, value: { rules } });

test("with four corrections since the last review it stores \"not enough\" and calls no model", async () => {
  const db = testDb();
  corrected(db, 10, now.getTime() - 10 * DAY);
  pastReview(db, "2026-12-13", now.getTime() - 7 * DAY);
  corrected(db, 4);
  const model = createFakeModel();
  expect(await runReview(db, model, now)).toBe(true);
  const counts = weekCounts(db, now);
  expect(reviewOf(db, "2026-12-20")).toMatchObject({ outcome: "not_enough", created_at: now.getTime(),
    mails: counts.mails, shown_not_needed: counts.shownNotNeeded, needed_hidden: counts.neededHidden });
  expect(counts.shownNotNeeded).toBe(4);
  expect(model.calls.review.length + model.calls.sort.length).toBe(0);
});

test("corrections from weeks that had too few add up: four, then two more, reach the model", async () => {
  const db = testDb();
  corrected(db, 4, now.getTime() - 8 * DAY);
  const model = createFakeModel();
  expect(await runReview(db, model, new Date(now.getTime() - 7 * DAY))).toBe(true);
  expect(reviewOf(db, "2026-12-13")!.outcome).toBe("not_enough");
  corrected(db, 2);
  await runReview(db, model, now);
  expect(model.calls.review.length).toBe(1);
  const sent = model.calls.review[0]!;
  expect(sent.corrections.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6"]);
  expect(sent.now).toBe("Sunday 2026-12-20 18:00");
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("no_rules");
});

test("only the newest 200 corrections go to the review, newest first", async () => {
  const db = testDb();
  const ids = corrected(db, 205);
  for (const [i, id] of ids.entries()) db.update(corrections).set({ subject: `Sub ${i}` }).where(eq(corrections.item_id, id)).run();
  const model = createFakeModel();
  await runReview(db, model, now);
  const sent = model.calls.review[0]!.corrections;
  expect(sent.length).toBe(200);
  expect(sent[0]).toMatchObject({ id: "c1", subject: "Sub 204" });
  expect(sent[199]).toMatchObject({ id: "c200", subject: "Sub 5" });
});

test("over the spend cap it stores \"over cap\" and calls no model", async () => {
  const db = testDb();
  corrected(db, 6);
  putSettings(db, { spendCapZar: 0 });
  const model = createFakeModel();
  expect(await runReview(db, model, now)).toBe(true);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("over_cap");
  expect(model.calls.review.length + model.calls.sort.length).toBe(0);
});

test("a rejected rule the model suggests again is never offered", async () => {
  const db = testDb();
  const old = pastReview(db, "2026-12-13", now.getTime() - 7 * DAY);
  db.insert(learned_rules).values({ review_id: old, rule: RULE, evidence: "e", status: "rejected", created_at: 1 }).run();
  db.insert(learned_rules).values({ review_id: old, rule: "Show card 4111 1111 1111 1111 mail.", evidence: "e", status: "removed", created_at: 1 }).run();
  db.insert(learned_rules).values({ review_id: old, rule: "Show invoices.", evidence: "e", status: "accepted", created_at: 1 }).run();
  corrected(db, 6);
  const model = createFakeModel({ review: () => ok([{ rule: "move ticketing newsletters to can wait", corrections: ["c1", "c2", "c3"] }]) });
  await runReview(db, model, now);
  expect(model.calls.review[0]!.rejectedRules).toEqual([RULE, "Show card [CARD NUMBER] mail."]);
  expect(model.calls.review[0]!.acceptedRules).toEqual(["Show invoices."]);
  expect(model.calls.sort.length).toBe(0);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("no_rules");
  expect(rulesOf(db).filter((r) => r.status === "offered")).toEqual([]);
});

test("only rules with two known supporting corrections are tested; the rest are dropped; at most three", async () => {
  const db = testDb();
  corrected(db, 6);
  const seen = new Set<string>();
  const model = createFakeModel({
    review: () => ok([
      { rule: "One known.", corrections: ["c1", "c99"] },
      { rule: "Same twice.", corrections: ["c1", "c1"] },
      { rule: "x".repeat(161), corrections: ["c1", "c2"] },
      { rule: " !!! ", corrections: ["c1", "c2"] },
      { rule: "  Rule A.  ", corrections: ["c1", "c2", "c99"] },
      { rule: "Rule B.", corrections: ["c3", "c4"] },
      { rule: "y".repeat(160), corrections: ["c5", "c6"] },
      { rule: "Rule D.", corrections: ["c1", "c6"] },
    ]),
    sort: (inputs, ctx) => {
      ctx.rules.forEach((r) => seen.add(r));
      return { ok: true, value: inputs.map((i) => ({ itemId: i.itemId, kind: "info", urgency: "whenever", area: "Home", summary: "S", nextStep: "N", confidence: 0.9 })) };
    },
  });
  await runReview(db, model, now);
  expect([...seen]).toEqual(["Rule A.", "Rule B.", "y".repeat(160)]);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("no_rules"); // none fixed anything
});

test("a rule that passes is offered with its evidence", async () => {
  const db = testDb();
  const ignored = corrected(db, 5);
  for (let i = 0; i < 7; i++) seedMail(db); // dealt with, not corrected, sorted as not shown
  const model = sorter(new Set(ignored), () => ok([{ rule: RULE, corrections: ["c1", "c2", "c3", "c4", "c5", "c9"] }]));
  expect(await runReview(db, model, now)).toBe(true);
  const review = reviewOf(db, "2026-12-20")!;
  expect(review.outcome).toBe("rules");
  expect(rulesOf(db)).toEqual([{ id: 1, review_id: review.id, rule: RULE, status: "offered", created_at: now.getTime(), answered_at: null,
    evidence: "You ignored 5 of these. Tested on 12 past mails: fixes 5, breaks none." }]);
});

test("the evidence names marked-as-needed and mixed support", async () => {
  for (const [verdicts, support] of [[["needed", "needed"], "You marked 2 of these as needing you."], [["needed", "not_needed", "not_needed"], "3 of your corrections point to this."]] as const) {
    const db = testDb();
    const ids = verdicts.map((v, i) => {
      const id = seedMail(db);
      correct(db, id, v, now.getTime() - DAY + i);
      return id;
    });
    corrected(db, 3, now.getTime() - 2 * DAY); // older, unsupported
    // The rule shows needed mail and hides the rest; without it nothing is right.
    const truth = new Map(ids.map((id, i) => [id, verdicts[i] === "needed"]));
    const model = createFakeModel({
      review: () => ok([{ rule: RULE, corrections: ids.map((_, i) => `c${i + 1}`) }]),
      sort: (inputs, ctx) => ({ ok: true, value: inputs.map((i) => {
        const t = truth.get(i.itemId) ?? false, show = ctx.rules.includes(RULE) ? t : !t;
        return { itemId: i.itemId, kind: show ? "needs_reply" : "info", urgency: show ? "today" : "whenever", area: "Home", summary: "S", nextStep: "N", confidence: 0.9 };
      }) }),
    });
    await runReview(db, model, now);
    expect(rulesOf(db)[0]!.evidence).toStartWith(`${support} Tested on `);
  }
});

test("a new review expires the last review's unanswered suggestions", async () => {
  const db = testDb();
  const old = pastReview(db, "2026-12-13", now.getTime() - 7 * DAY);
  db.insert(learned_rules).values({ review_id: old, rule: "Old offer.", evidence: "e", status: "offered", created_at: 1 }).run();
  db.insert(learned_rules).values({ review_id: old, rule: "Old yes.", evidence: "e", status: "accepted", created_at: 1 }).run();
  corrected(db, 1);
  await runReview(db, createFakeModel(), now);
  expect(rulesOf(db).map((r) => r.status)).toEqual(["expired", "accepted"]);
});

test("last week's unanswered suggestion may be suggested and offered again", async () => {
  const db = testDb();
  const old = pastReview(db, "2026-12-13", now.getTime() - 7 * DAY);
  db.insert(learned_rules).values({ review_id: old, rule: RULE, evidence: "e", status: "offered", created_at: 1 }).run();
  const ignored = corrected(db, 5);
  const model = sorter(new Set(ignored), () => ok([{ rule: RULE, corrections: ["c1", "c2"] }]));
  await runReview(db, model, now);
  const review = reviewOf(db, "2026-12-20")!;
  expect(review.outcome).toBe("rules");
  expect(rulesOf(db).map((r) => [r.review_id, r.rule, r.status])).toEqual([[old, RULE, "expired"], [review.id, RULE, "offered"]]);
});

test("a failed review call stores \"failed\"", async () => {
  const db = testDb();
  corrected(db, 6);
  await runReview(db, createFakeModel({ review: () => ({ ok: false, reason: "invalid" }) }), now);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("failed");
});

test("when every test call fails the review is \"failed\", offers nothing, and keeps its corrections for next week", async () => {
  const db = testDb();
  corrected(db, 6);
  const fail = createFakeModel({ review: () => ok([{ rule: RULE, corrections: ["c1", "c2"] }]), sort: () => ({ ok: false, reason: "error" }) });
  await runReview(db, fail, now);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("failed");
  expect(rulesOf(db)).toEqual([]);
  const next = createFakeModel();
  await runReview(db, next, new Date(now.getTime() + 7 * DAY));
  expect(next.calls.review[0]!.corrections.length).toBe(6);
});

test("a spend-cap answer to the review call stores \"over cap\"", async () => {
  const db = testDb();
  corrected(db, 6);
  await runReview(db, createFakeModel({ review: () => ({ ok: false, reason: "spend_cap" }) }), now);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("over_cap");
});

test("a spend-cap answer during the test stores \"over cap\"", async () => {
  const db = testDb();
  corrected(db, 6);
  const model = createFakeModel({ review: () => ok([{ rule: RULE, corrections: ["c1", "c2"] }]), sort: () => ({ ok: false, reason: "spend_cap" }) });
  await runReview(db, model, now);
  expect(reviewOf(db, "2026-12-20")!.outcome).toBe("over_cap");
  expect(rulesOf(db)).toEqual([]);
});

test("corrections on spam-marked mail are not sent; corrections on mail whose text was purged are", async () => {
  const db = testDb();
  corrected(db, 4);
  correct(db, seedMail(db, { spam: 1 }), "not_needed", now.getTime() - DAY + 10, "Spam subject");
  correct(db, seedMail(db, { text: null }), "needed", now.getTime() - DAY + 20, "Card 4111 1111 1111 1111 declined");
  const model = createFakeModel();
  await runReview(db, model, now);
  const sent = model.calls.review[0]!.corrections;
  expect(sent.length).toBe(5);
  expect(sent[0]).toEqual({ id: "c1", verdict: "needed", from: "sam@example.test", subject: "Card [CARD NUMBER] declined", summary: "Sum" });
  expect(sent.some((c) => c.subject === "Spam subject")).toBe(false);
});

test("a second run on the same day stores nothing", async () => {
  const db = testDb();
  corrected(db, 6);
  const model = createFakeModel();
  expect(await runReview(db, model, now)).toBe(true);
  expect(await runReview(db, model, new Date(now.getTime() + 3_600_000))).toBe(false);
  expect(db.select().from(reviews).all().length).toBe(1);
  expect(model.calls.review.length).toBe(1);
});
