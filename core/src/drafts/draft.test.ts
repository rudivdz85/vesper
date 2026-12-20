import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { drafts, items, mailboxes, messages, sent_mail, writing } from "../db/schema";
import { testDb } from "../db/testing";
import { recordUsage } from "../model/spend";
import { createFakeModel } from "../model/fake";
import type { DraftInput, ModelResult } from "../model/types";
import { putSettings } from "../settings";
import { DRAFT_CAP, DRAFT_FAILED, answeredMessage, draftView, readyDrafts, writeDraft } from "./draft";

const NOW = new Date("2026-12-14T10:00:00+02:00");
const DAY = 86_400_000;
const T0 = new Date("2026-12-10T09:00:00+02:00").getTime();
let seq = 0;

function seed(): Db {
  seq = 0;
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "m1", area: "Events", kind: "password", added_at: 0 }).run();
  db.insert(items).values({ id: "i1", kind: "mail", source_id: "mail:i1", title: "Load-in", last_activity_at: T0 }).run();
  return db;
}
function inbox(db: Db, o: Partial<typeof messages.$inferInsert> = {}) {
  const n = ++seq;
  db.insert(messages).values({
    item_id: "i1", mailbox_id: "m1", uid: n, message_id: `in${n}@example.test`, from_name: "Sam Okafor", from_address: "sam@example.test",
    subject: "Load-in", received_at: T0 + n * 1000, text: `Question ${n}`, attachments: [], flags: [], ...o,
  }).run();
  return `in${n}@example.test`;
}
function sent(db: Db, o: Partial<typeof sent_mail.$inferInsert> = {}) {
  const n = ++seq;
  db.insert(sent_mail).values({
    mailbox_id: "m1", uid: n, message_id: `out${n}@example.test`, in_reply_to: null, from_address: "jo@example.test",
    to_addresses: ["sam@example.test"], subject: "Re: Load-in", sent_at: T0 + n * 1000, text: `Answer ${n}`, ...o,
  }).run();
}
const row = (db: Db) => db.select().from(drafts).where(eq(drafts.item_id, "i1")).get();
const deps = (db: Db, script?: (i: DraftInput) => ModelResult<{ body: string }>) => {
  const model = createFakeModel(script ? { draft: script } : undefined);
  return { model, deps: { db, model, now: () => NOW } };
};

test("a draft is written from masked input and stored for the newest message from someone else", async () => {
  const db = seed();
  const first = inbox(db, { text: "Can you do Thursday?" });
  sent(db, { in_reply_to: first, text: "Thursday works, card 4111 1111 1111 1111.\n\nOn Mon, Sam wrote:\n> Can you do Thursday?" });
  const newest = inbox(db, { text: "Great, see you then." });
  // Replies written long ago give an example, a note and rules to pass along.
  sent(db, { in_reply_to: "old@example.test", to_addresses: ["sam@example.test"], text: "Sure, Sam." });
  db.insert(writing).values({ mailbox_id: "m1", note: "Short and warm.", rules: "Never use exclamation marks." }).run();
  const { model, deps: d } = deps(db);
  expect(await writeDraft(d, "i1")).toEqual({ ok: true, body: "Fake draft." });
  const input = model.calls.draft[0]!;
  expect(input.subject).toBe("Load-in");
  expect(input.conversation.map((t) => [t.from, t.text])).toEqual([
    ["Sam Okafor", "Can you do Thursday?"],
    ["The owner", "Thursday works, card [CARD NUMBER]."],
    ["Sam Okafor", "Great, see you then."],
  ]);
  expect(input.conversation[0]!.at).toBe("2026-12-10T09:00:01+02:00");
  expect(input.examples).toContain("Sure, Sam.");
  expect(input.rules).toBe("Never use exclamation marks.");
  expect(input.note).toBe("Short and warm.");
  expect(input.instructions).toBeNull();
  expect(input.current).toBeNull();
  expect(row(db)).toMatchObject({ answers_message_id: newest, body: "Fake draft.", put_at: null, failure: null, tries: 0, written_at: NOW.getTime() });
});

test("a conversation with only the owner's own messages gets no draft and no row", async () => {
  const db = seed();
  inbox(db, { from_address: "JO@example.test", from_name: "Jo" });
  expect(answeredMessage(db, "i1")).toBeUndefined();
  const { model, deps: d } = deps(db);
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_FAILED });
  expect(model.calls.draft).toEqual([]);
  expect(row(db)).toBeUndefined();
});

test("a task item gets no draft", async () => {
  const db = seed();
  db.insert(items).values({ id: "t1", kind: "task", source_id: "task:t1", title: "Call", last_activity_at: T0 }).run();
  const { model, deps: d } = deps(db);
  expect(await writeDraft(d, "t1")).toEqual({ ok: false, sentence: DRAFT_FAILED });
  expect(model.calls.draft).toEqual([]);
});

test("a conversation whose text retention deleted gets no model call", async () => {
  const db = seed();
  inbox(db, { text: null });
  inbox(db, { text: null });
  const { model, deps: d } = deps(db);
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_FAILED });
  expect(model.calls.draft).toEqual([]);
  expect(row(db)).toBeUndefined();
});

test("the oldest turns are dropped to fit 8,000 characters, and a lone long turn is cut", async () => {
  const db = seed();
  inbox(db, { text: "a".repeat(5000) });
  inbox(db, { text: "b".repeat(5000) });
  inbox(db, { text: "c".repeat(3000) });
  const { model, deps: d } = deps(db);
  await writeDraft(d, "i1");
  expect(model.calls.draft[0]!.conversation.map((t) => t.text.length)).toEqual([5000, 3000]);

  const db2 = seed();
  inbox(db2, { text: "a".repeat(5000) });
  inbox(db2, { text: "z".repeat(9000) });
  const second = deps(db2);
  await writeDraft(second.deps, "i1");
  expect(second.model.calls.draft[0]!.conversation.map((t) => t.text)).toEqual(["z".repeat(8000)]);
});

test("instructions change the stored draft: current is sent only for the same message", async () => {
  const db = seed();
  inbox(db);
  const { model, deps: d } = deps(db, (i) => ({ ok: true, value: { body: i.instructions ? "Shorter draft." : "Fake draft." } }));
  await writeDraft(d, "i1");
  expect(await writeDraft(d, "i1", "shorter")).toEqual({ ok: true, body: "Shorter draft." });
  expect(model.calls.draft[1]).toMatchObject({ current: "Fake draft.", instructions: "shorter" });
  expect(row(db)!.body).toBe("Shorter draft.");

  inbox(db); // a new message: the old draft answers an earlier one
  await writeDraft(d, "i1", "warmer");
  expect(model.calls.draft[2]).toMatchObject({ current: null, instructions: "warmer" });
});

test("an empty or too long body is a failure that counts a try", async () => {
  const db = seed();
  const id = inbox(db);
  let body = "  ";
  const { deps: d } = deps(db, () => ({ ok: true, value: { body } }));
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_FAILED });
  expect(row(db)).toMatchObject({ answers_message_id: id, body: null, failure: "failed", tries: 1 });
  body = "x".repeat(6001);
  await writeDraft(d, "i1");
  expect(row(db)).toMatchObject({ body: null, failure: "failed", tries: 2 });
  body = "x".repeat(6000);
  expect((await writeDraft(d, "i1")).ok).toBe(true);
  expect(row(db)).toMatchObject({ failure: null, tries: 0 });
});

test("tries start again for a new message", async () => {
  const db = seed();
  inbox(db);
  const { deps: d } = deps(db, () => ({ ok: false, reason: "error" }));
  await writeDraft(d, "i1");
  await writeDraft(d, "i1");
  expect(row(db)!.tries).toBe(2);
  inbox(db);
  await writeDraft(d, "i1");
  expect(row(db)!.tries).toBe(1);
});

test("a refusal, the spend cap and no key give their sentences", async () => {
  const db = seed();
  inbox(db);
  let result: ModelResult<{ body: string }> = { ok: false, reason: "refused" };
  const { model, deps: d } = deps(db, () => result);
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_FAILED });
  expect(row(db)).toMatchObject({ body: null, failure: "refused", tries: 0 });

  result = { ok: false, reason: "spend_cap" };
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_CAP });
  expect(row(db)).toMatchObject({ failure: "spend_cap", tries: 0 });

  // Over this month's cap before the call: no call at all.
  result = { ok: true, value: { body: "Never used." } };
  putSettings(db, { spendCapZar: 1 });
  recordUsage(db, "claude-opus-5-5", { input_tokens: 1e6, output_tokens: 0 }, NOW);
  const calls = model.calls.draft.length;
  expect(await writeDraft(d, "i1")).toEqual({ ok: false, sentence: DRAFT_CAP });
  expect(model.calls.draft.length).toBe(calls);
  expect(row(db)).toMatchObject({ body: null, failure: "spend_cap" });

  const db2 = seed();
  inbox(db2);
  const keyless = deps(db2, () => ({ ok: false, reason: "error", detail: "no_key" }));
  expect(await writeDraft(keyless.deps, "i1")).toEqual({ ok: false, sentence: DRAFT_FAILED, noKey: true });
  expect(row(db2)).toBeUndefined();
});

test("a failure never replaces a body for the same message", async () => {
  const db = seed();
  inbox(db);
  let result: ModelResult<{ body: string }> = { ok: true, value: { body: "Kept draft." } };
  const { deps: d } = deps(db, () => result);
  await writeDraft(d, "i1");
  const before = row(db);
  for (const reason of ["error", "refused", "spend_cap", "invalid"] as const) {
    result = { ok: false, reason };
    expect((await writeDraft(d, "i1", "change it")).ok).toBe(false);
    expect(row(db)).toEqual(before);
  }
  result = { ok: true, value: { body: "" } };
  await writeDraft(d, "i1", "change it");
  expect(row(db)).toEqual(before);
});

test("draftView and readyDrafts follow the newest message", async () => {
  const db = seed();
  expect(draftView(db, "i1")).toBeNull();
  inbox(db);
  expect(draftView(db, "i1")).toBeNull();
  const { deps: d } = deps(db);
  await writeDraft(d, "i1");
  expect(draftView(db, "i1")).toEqual({ body: "Fake draft.", inDrafts: false, older: false });
  expect([...readyDrafts(db, ["i1", "i2"])]).toEqual(["i1"]);
  expect(readyDrafts(db, ["i2"]).size).toBe(0); // only the ids being shown are checked
  expect(readyDrafts(db, []).size).toBe(0);

  inbox(db);
  expect(draftView(db, "i1")).toEqual({ body: "Fake draft.", inDrafts: false, older: true });
  expect(readyDrafts(db, ["i1"]).size).toBe(0);

  await writeDraft(d, "i1");
  expect(readyDrafts(db, ["i1"]).has("i1")).toBe(true);
  db.update(drafts).set({ put_at: NOW.getTime() }).where(eq(drafts.item_id, "i1")).run();
  expect(draftView(db, "i1")).toEqual({ body: "Fake draft.", inDrafts: true, older: false });
  expect(readyDrafts(db, ["i1"]).size).toBe(0);
});

test("a failed row shows only for the current message, and only after two tries", () => {
  const db = seed();
  const id = inbox(db);
  const put = (v: Partial<typeof drafts.$inferInsert>) =>
    db.insert(drafts).values({ item_id: "i1", answers_message_id: id, body: null, written_at: 1, ...v }).onConflictDoUpdate({ target: drafts.item_id, set: v }).run();
  put({ failure: "failed", tries: 1 });
  expect(draftView(db, "i1")).toBeNull();
  put({ tries: 2 });
  expect(draftView(db, "i1")).toEqual({ sentence: DRAFT_FAILED });
  put({ failure: "refused", tries: 0 });
  expect(draftView(db, "i1")).toEqual({ sentence: DRAFT_FAILED });
  put({ failure: "spend_cap" });
  expect(draftView(db, "i1")).toEqual({ sentence: DRAFT_CAP });
  inbox(db);
  expect(draftView(db, "i1")).toBeNull();
  expect(readyDrafts(db, ["i1"]).size).toBe(0);
});

test("rules, note and sender names are masked before they reach the model", async () => {
  const db = seed();
  inbox(db, { from_name: null, from_address: "4111111111111111@example.test" });
  db.insert(writing).values({ mailbox_id: "m1", note: "Pays to 4111 1111 1111 1111.", rules: "Card 4111 1111 1111 1111 is mine." }).run();
  const { model, deps: d } = deps(db);
  await writeDraft(d, "i1");
  const input = model.calls.draft[0]!;
  expect(input.rules).toBe("Card [CARD NUMBER] is mine.");
  expect(input.note).toBe("Pays to [CARD NUMBER].");
  expect(input.conversation[0]!.from).not.toContain("4111111111111111");
});

test("a card number in a turn, the subject, the instructions and the current draft reaches the model masked", async () => {
  const db = seed();
  const CARD = "4111 1111 1111 1111"; // Luhn-valid
  const id = inbox(db, { subject: `Deposit ${CARD}`, text: `Please pay to ${CARD}.` });
  db.insert(drafts).values({ item_id: "i1", answers_message_id: id, body: `I paid to ${CARD}.`, written_at: 1, tries: 0 }).run();
  const { model, deps: d } = deps(db);
  await writeDraft(d, "i1", `Say the card is ${CARD}.`);
  const input = model.calls.draft[0]!;
  for (const text of [input.conversation[0]!.text, input.subject, input.instructions, input.current]) expect(text).toContain("[CARD NUMBER]");
  expect(JSON.stringify(input)).not.toMatch(/4111|1111 1111/);
});

test("a failure that lands after another call stored a body leaves that body", async () => {
  const db = seed();
  const id = inbox(db);
  const { deps: d } = deps(db, () => {
    // The rival call finishes while this one is in flight.
    db.insert(drafts).values({ item_id: "i1", answers_message_id: id, body: "Rival draft.", written_at: 1, tries: 0 }).run();
    return { ok: false, reason: "error" };
  });
  expect((await writeDraft(d, "i1")).ok).toBe(false);
  expect(row(db)).toMatchObject({ body: "Rival draft.", failure: null, written_at: 1 });
});

test("the owner's cc'd copy of their own reply is one owner turn, not someone else's", async () => {
  const db = seed();
  const first = inbox(db, { text: "Can you do Thursday?" });
  const copy = inbox(db, { from_name: "Jo", from_address: "Jo@Example.test", in_reply_to: first, text: "Thursday works.\n\nOn Mon, Sam wrote:\n> Can you do Thursday?" });
  sent(db, { message_id: copy, in_reply_to: first, text: "Thursday works." });
  const { model, deps: d } = deps(db);
  await writeDraft(d, "i1");
  expect(model.calls.draft[0]!.conversation.map((t) => [t.from, t.text])).toEqual([
    ["Sam Okafor", "Can you do Thursday?"],
    ["The owner", "Thursday works."],
  ]);
  expect(row(db)!.answers_message_id).toBe(first);
});
