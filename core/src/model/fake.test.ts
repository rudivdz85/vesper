import { expect, test } from "bun:test";
import { createFakeModel } from "./fake";

const input = { itemId: "a", from: "Sam Example <sam@example.test>", subject: "Hello", text: "Hi", area: "Work" };
const ctx = { now: "Monday 2026-12-14 10:00", areas: ["Work"], priorities: "", rules: [], senderRules: [], corrections: [] };

test("with no script the fake answers every input and records the calls", async () => {
  const fake = createFakeModel();
  const sorted = await fake.sort([input, { ...input, itemId: "b" }], ctx);
  expect(sorted).toMatchObject({ ok: true });
  expect(sorted.ok && sorted.value.map((o) => o.itemId)).toEqual(["a", "b"]);
  const brief = await fake.brief({ kind: "morning", now: "2026-12-14T07:00", priorities: "", rules: [], candidates: [], calendar: [], doneToday: [] });
  expect(brief).toEqual({ ok: true, value: { summary: "Nothing needs you.", firstItemId: null, needsYou: [] } });
  expect(fake.calls.sort).toHaveLength(1);
  expect(fake.calls.brief).toHaveLength(1);
});

test("a script replaces the default", async () => {
  const fake = createFakeModel({ sort: () => ({ ok: false, reason: "spend_cap" }) });
  expect(await fake.sort([input], ctx)).toEqual({ ok: false, reason: "spend_cap" });
});

test("askStep answers by default, records its inputs, and a script replaces it", async () => {
  const input = { tools: [], messages: [{ role: "user", content: "When is Example Night?" }] };
  const fake = createFakeModel();
  expect(await fake.askStep(input)).toEqual({ ok: true, value: { stop: "end_turn", content: [], answer: { answer: "Fake answer.", mailItemIds: [] } } });
  expect(fake.calls.askStep).toEqual([input]);
  const scripted = createFakeModel({ askStep: () => ({ ok: false, reason: "refused" }) });
  expect(await scripted.askStep(input)).toEqual({ ok: false, reason: "refused" });
});

test("the fake drafts and writes notes, and records what it was given", async () => {
  const draftIn = { rules: "", note: null, examples: [], subject: "Hi", conversation: [{ from: "Sam", at: "2026-12-14T09:00", text: "Hello" }], instructions: null, current: null, now: "Monday" };
  const noteIn = { current: null, replies: ["Hi"], pairs: [] };
  const fake = createFakeModel();
  expect(await fake.draft(draftIn)).toEqual({ ok: true, value: { body: "Fake draft." } });
  expect(await fake.styleNote(noteIn)).toEqual({ ok: true, value: { note: "Fake note." } });
  expect(fake.calls.draft[0]).toEqual(draftIn);
  expect(fake.calls.styleNote[0]).toEqual(noteIn);
  const scripted = createFakeModel({ draft: () => ({ ok: true, value: { body: "Thursday." } }), styleNote: () => ({ ok: false, reason: "refused" }) });
  expect(await scripted.draft(draftIn)).toEqual({ ok: true, value: { body: "Thursday." } });
  expect(await scripted.styleNote(noteIn)).toEqual({ ok: false, reason: "refused" });
});

test("the fake review answers no rules and records the call", async () => {
  const reviewIn = { now: "2026-12-20T18:00", priorities: "", corrections: [], acceptedRules: [], rejectedRules: [] };
  const fake = createFakeModel();
  expect(await fake.review(reviewIn)).toEqual({ ok: true, value: { rules: [] } });
  expect(fake.calls.review).toEqual([reviewIn]);
  const scripted = createFakeModel({ review: () => ({ ok: false, reason: "refused" }) });
  expect(await scripted.review(reviewIn)).toEqual({ ok: false, reason: "refused" });
});
