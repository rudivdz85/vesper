import { expect, test } from "bun:test";
import type { Db } from "../db/open";
import { corrections, items, learned_rules, messages, reviews, type ItemRow } from "../db/schema";
import { testDb } from "../db/testing";
import { createFakeModel } from "../model/fake";
import type { SortContext, SortInput, SortOutput } from "../model/types";
import { passes, shown, testRules, testSet, weekCounts } from "./test";

const now = new Date(2026, 11, 20, 18, 0);
const RULE = "Move ticketing newsletters to Can wait.";
const OTHER = "Show every invoice.";
const DAY = 86_400_000;
let seq = 0;

type Mail = { at?: number; text?: string | null; spam?: number; state?: ItemRow["state"]; seen_at?: number | null; sort_kind?: string | null; urgency?: string | null; confidence?: number | null; sorted_at?: number | null };
function seedMail(db: Db, o: Mail = {}) {
  const n = ++seq, id = `mail:x:${n}`, at = o.at ?? new Date(2026, 11, 18, 9, 0).getTime() + n * 1000;
  db.insert(items).values({
    id, kind: "mail", source_id: "mail:x", area: "Home", title: `Subject ${n}`, from_address: "sam@example.test", last_activity_at: at,
    state: o.state ?? "done", seen_at: o.seen_at ?? null, sort_kind: o.sort_kind === undefined ? "info" : o.sort_kind,
    urgency: o.urgency === undefined ? "whenever" : o.urgency, confidence: o.confidence === undefined ? 0.9 : o.confidence, sorted_at: o.sorted_at ?? at,
  }).run();
  db.insert(messages).values({
    item_id: id, mailbox_id: "x", uid: n, message_id: `<${n}@example.test>`, from_name: "Sam Sender", from_address: "sam@example.test",
    subject: `Subject ${n}`, received_at: at, text: o.text === undefined ? "Hello" : o.text, attachments: [], flags: [], spam: o.spam ?? 0,
  }).run();
  return id;
}
function correct(db: Db, item_id: string, verdict: "needed" | "not_needed", created_at = now.getTime() - DAY) {
  db.insert(corrections).values({ item_id, verdict, from_address: "sam@example.test", subject: "S", summary: "Sum", created_at }).run();
}
const answer = (itemId: string, show: boolean): SortOutput =>
  ({ itemId, kind: show ? "needs_reply" : "info", urgency: show ? "today" : "whenever", area: "Home", summary: "Sum", nextStep: "Next", confidence: 0.9 });
// A model that shows a mail without the candidate rule as `base` says, and with it as `rule` says.
function scripted(plan: Map<string, { base: boolean; rule: boolean }>, candidate = RULE) {
  return createFakeModel({
    sort: (inputs: SortInput[], ctx: SortContext) => ({
      ok: true, value: inputs.map((i) => answer(i.itemId, ctx.rules.includes(candidate) ? plan.get(i.itemId)!.rule : plan.get(i.itemId)!.base)),
    }),
  });
}
// Each case: corrected as `verdict` (truth = needed), shown by the baseline as `base`, and with the rule as `rule`.
async function trial(cases: { verdict: "needed" | "not_needed"; base: boolean; rule: boolean }[]) {
  const db = testDb(), plan = new Map<string, { base: boolean; rule: boolean }>();
  for (const c of cases) {
    const id = seedMail(db);
    correct(db, id, c.verdict);
    plan.set(id, c);
  }
  const model = scripted(plan);
  const res = await testRules(db, model, [RULE], now);
  if (!res.ok) throw new Error("spend cap");
  return { r: res.results[0]!, model };
}
const fix = (verdict: "needed" | "not_needed") => ({ verdict, base: verdict === "not_needed", rule: verdict === "needed" });
const brk = (verdict: "needed" | "not_needed") => ({ verdict, base: verdict === "needed", rule: verdict === "not_needed" });
const same = { verdict: "not_needed" as const, base: false, rule: false };

test("shown: unsorted, low confidence, always-shown senders and replies or actions due now or today", () => {
  const always = new Set(["vip@example.test"]);
  const s = (kind: string | null, urgency: string | null, confidence: number | null, from = "sam@example.test") => shown({ kind, urgency, confidence }, from, always);
  expect(s(null, null, null)).toBe(true);
  expect(s("info", "whenever", 0.5)).toBe(true);
  expect(s("noise", "whenever", 0.9, "vip@example.test")).toBe(true);
  expect(s("needs_reply", "now", 0.9)).toBe(true);
  expect(s("needs_action", "today", 0.9)).toBe(true);
  expect(s("needs_reply", "this_week", 0.9)).toBe(false);
  expect(s("info", "today", 0.9)).toBe(false);
});

test("a rule that fixes two and breaks none passes", async () => {
  const { r, model } = await trial([fix("needed"), fix("not_needed"), same]);
  expect(r).toEqual({ rule: RULE, tested: 3, fixes: 2, breaks: 0, hidesNeeded: 0 });
  expect(passes(r)).toBe(true);
  expect(model.calls.sort.length).toBe(2); // one baseline run, one run with the rule
});

test("a rule that fixes three but hides one mail that needed the owner fails", async () => {
  const { r } = await trial([fix("needed"), fix("not_needed"), fix("not_needed"), brk("needed")]);
  expect(r).toMatchObject({ fixes: 3, breaks: 1, hidesNeeded: 1 });
  expect(passes(r)).toBe(false);
});

test("a rule that fixes two and breaks two fails", async () => {
  const { r } = await trial([fix("needed"), fix("not_needed"), brk("not_needed"), brk("not_needed")]);
  expect(r).toMatchObject({ fixes: 2, breaks: 2, hidesNeeded: 0 });
  expect(passes(r)).toBe(false);
});

test("a rule that fixes one fails", async () => {
  const { r } = await trial([fix("not_needed"), same]);
  expect(r).toMatchObject({ fixes: 1, breaks: 0, hidesNeeded: 0 });
  expect(passes(r)).toBe(false);
});

test("a failed batch or a missing answer leaves its mails out of that rule's counts", async () => {
  const db = testDb();
  const a = seedMail(db), b = seedMail(db);
  correct(db, a, "not_needed");
  correct(db, b, "not_needed");
  const model = createFakeModel({
    sort: (inputs, ctx) => {
      if (ctx.rules.includes(OTHER)) return { ok: false, reason: "refused" };
      // The baseline answers only a; the rule run answers both, and a second answer for a does not count.
      if (!ctx.rules.includes(RULE)) return { ok: true, value: [answer(a, true)] };
      return { ok: true, value: [answer(a, false), answer(a, true), answer(b, false), answer("mail:x:other", true)] };
    },
  });
  const res = await testRules(db, model, [RULE, OTHER], now);
  expect(res).toEqual({ ok: true, results: [
    { rule: RULE, tested: 1, fixes: 1, breaks: 0, hidesNeeded: 0 },
    { rule: OTHER, tested: 0, fixes: 0, breaks: 0, hidesNeeded: 0 },
  ] });
});

test("the test set takes corrected mail and uncorrected mail the owner dealt with, newest first, 40 of each at most", () => {
  const db = testDb();
  const corrected: string[] = [], needed = new Set<string>();
  for (let i = 0; i < 45; i++) {
    const id = seedMail(db);
    correct(db, id, i % 2 ? "needed" : "not_needed", now.getTime() - DAY + i * 1000);
    if (i % 2) needed.add(id);
    corrected.unshift(id); // later correction = newer
  }
  // Corrected twice: the newest verdict counts, once, at that correction's place.
  correct(db, corrected[44]!, "needed", now.getTime() - DAY + 100_000);
  const closed: string[] = [];
  for (let i = 0; i < 45; i++) {
    const shownThen = i % 3 === 0;
    closed.unshift(seedMail(db, i % 2 ? { state: "done" } : { state: "open", seen_at: 1, ...(shownThen && { sort_kind: "needs_action", urgency: "now" }) }));
  }
  const set = testSet(db);
  expect(set.length).toBe(80);
  const ids = set.map((s) => s.item.id);
  expect(ids.slice(0, 40)).toEqual([corrected[44]!, ...corrected.slice(0, 39)]);
  expect(set[0]!.truth).toBe(true);
  expect(set.slice(1, 40).map((s) => s.truth)).toEqual(corrected.slice(0, 39).map((id) => needed.has(id)));
  expect(ids.slice(40)).toEqual(closed.slice(0, 40));
  expect(set.slice(40).map((s) => s.truth)).toEqual(set.slice(40).map((s) => s.item.sort_kind === "needs_action"));
  expect(set.slice(40).some((s) => s.truth)).toBe(true);
});

test("mail whose text was purged, spam-marked mail and untouched open mail are not tested", () => {
  const db = testDb();
  correct(db, seedMail(db, { text: null }), "needed");
  correct(db, seedMail(db, { spam: 1 }), "needed");
  seedMail(db, { spam: 1 });
  seedMail(db, { text: null });
  seedMail(db, { state: "open" });
  seedMail(db, { state: "later" });
  seedMail(db, { sort_kind: null, urgency: null, confidence: null }); // closed, never sorted
  const kept = seedMail(db, { state: "handled_elsewhere" });
  expect(testSet(db).map((s) => s.item.id)).toEqual([kept]);
});

test("the newest message decides the test set: older text does not save a purged newest message", () => {
  const db = testDb();
  const older = (item_id: string, text: string | null) => db.insert(messages).values({
    item_id, mailbox_id: "x", uid: ++seq, message_id: `<${seq}@example.test>`, from_name: "Sam Sender", from_address: "sam@example.test",
    subject: "Earlier", received_at: 1000, text, attachments: [], flags: [],
  }).run();
  const purgedNewest = seedMail(db, { text: null });
  older(purgedNewest, "Older text");
  const purgedOlder = seedMail(db);
  older(purgedOlder, null);
  expect(testSet(db).map((s) => s.item.id)).toEqual([purgedOlder]);
});

test("with no rules to test, no model is called", async () => {
  const db = testDb();
  seedMail(db);
  const model = createFakeModel();
  expect(await testRules(db, model, [], now)).toEqual({ ok: true, results: [] });
  expect(model.calls.sort.length).toBe(0);
});

test("the test sends no correction examples, and each day's mail is sorted with that day's time as now", async () => {
  const db = testDb();
  db.insert(reviews).values({ for_date: "2026-12-13", created_at: 1, outcome: "rules", mails: 0, shown_not_needed: 0, needed_hidden: 0 }).run();
  db.insert(learned_rules).values({ review_id: 1, rule: "Keep receipts quiet.", evidence: "e", status: "accepted", created_at: 1, answered_at: 2 }).run();
  const d1a = seedMail(db, { at: new Date(2026, 11, 10, 8, 0).getTime() });
  const d1b = seedMail(db, { at: new Date(2026, 11, 10, 16, 30).getTime() });
  const d2 = seedMail(db, { at: new Date(2026, 11, 12, 9, 15).getTime() });
  correct(db, d1a, "needed");
  const contexts: SortContext[] = [];
  const model = createFakeModel({ sort: (inputs, ctx) => (contexts.push(ctx), { ok: true, value: inputs.map((i) => answer(i.itemId, false)) }) });
  await testRules(db, model, [RULE], now);
  expect(contexts.length).toBe(4);
  for (const c of contexts) expect(c.corrections).toEqual([]);
  expect(contexts.map((c) => c.now)).toEqual(["Thursday 2026-12-10 16:30", "Saturday 2026-12-12 09:15", "Thursday 2026-12-10 16:30", "Saturday 2026-12-12 09:15"]);
  expect(model.calls.sort.map((b) => b.map((i) => i.itemId).sort())).toEqual([[d1a, d1b].sort(), [d2], [d1a, d1b].sort(), [d2]]);
  expect(contexts[0]!.rules).toEqual(["Keep receipts quiet."]);
  expect(contexts[2]!.rules).toEqual(["Keep receipts quiet.", RULE]);
});

test("a day with more than 20 mails is sent in batches of 20", async () => {
  const db = testDb();
  for (let i = 0; i < 25; i++) seedMail(db);
  const model = createFakeModel();
  await testRules(db, model, [RULE], now);
  expect(model.calls.sort.map((b) => b.length)).toEqual([20, 5, 20, 5]);
});

test("a spend-cap answer ends the test", async () => {
  const db = testDb();
  seedMail(db);
  const model = createFakeModel({ sort: (inputs, ctx) => (ctx.rules.includes(RULE) ? { ok: false, reason: "spend_cap" } : { ok: true, value: inputs.map((i) => answer(i.itemId, true)) }) });
  expect(await testRules(db, model, [RULE, OTHER], now)).toEqual({ ok: false, reason: "spend_cap" });
  expect(model.calls.sort.length).toBe(2); // the second rule never runs
});

test("weekCounts counts the last 7 days' sorted mail and corrections by verdict, without spam", () => {
  const db = testDb();
  const t = now.getTime();
  const inside = seedMail(db, { sorted_at: t - 7 * DAY }); // the window's first moment counts
  seedMail(db, { sorted_at: t - DAY });
  seedMail(db, { sorted_at: t - 1 });
  seedMail(db, { sorted_at: t }); // now is outside
  seedMail(db, { sorted_at: t - 7 * DAY - 1 });
  const spam = seedMail(db, { sorted_at: t - DAY, spam: 1 });
  correct(db, inside, "not_needed", t - DAY);
  correct(db, inside, "not_needed", t - 7 * DAY);
  correct(db, inside, "needed", t - 1);
  correct(db, inside, "needed", t - 7 * DAY - 1);
  correct(db, spam, "needed", t - DAY);
  expect(weekCounts(db, now)).toEqual({ mails: 3, shownNotNeeded: 2, neededHidden: 1 });
});
