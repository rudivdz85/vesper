import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { items, mailboxes, messages, sent_mail, sources } from "../db/schema";
import { testDb } from "../db/testing";
import { collectMailbox, SENT_FIRST_MAX, type OpenSession } from "./collect";
import { fakeSession } from "./fake-session";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SECRET = "hunter2-app-password";
const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const NOW = at("12:00");
const ago = (ms: number, from = NOW) => new Date(from.getTime() - ms);
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../fixtures/mail/${name}.eml`, import.meta.url)));
const sha16 = (data: string | Buffer) => createHash("sha1").update(data).digest("hex").slice(0, 16);
const itemId = (key: string) => `mail:m1:${sha16(key)}`;

function mail(o: { id?: string; date: Date; from?: string; subject?: string; inReplyTo?: string; body?: string; replyTo?: string }) {
  return Buffer.from([
    `From: ${o.from ?? "Sam Okafor <sam@example.test>"}`,
    ...(o.replyTo ? [`Reply-To: ${o.replyTo}`] : []),
    "To: Jo Mensah <jo@example.test>",
    `Subject: ${o.subject ?? "Hello"}`,
    `Date: ${o.date.toUTCString()}`,
    ...(o.id ? [`Message-ID: <${o.id}>`] : []),
    ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`, `References: <${o.inReplyTo}>`] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    o.body ?? "Body text.",
  ].join("\r\n"));
}

function sentMail(o: { id: string; date: Date; inReplyTo?: string; to?: string; body?: string }) {
  return Buffer.from([
    "From: Jo Mensah <jo@example.test>",
    `To: ${o.to ?? "Sam Okafor <sam@example.test>"}`,
    "Subject: Re: Hello",
    `Date: ${o.date.toUTCString()}`,
    `Message-ID: <${o.id}>`,
    ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`, `References: <${o.inReplyTo}>`] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    o.body ?? "Body text.",
  ].join("\r\n"));
}

function setup(address = "jo@example.test") {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address, label: "Harbour", area: "Events", kind: "password", added_at: NOW.getTime() }).run();
  return db;
}
type Db = ReturnType<typeof setup>;
const box = (db: Db) => db.select().from(mailboxes).where(eq(mailboxes.id, "m1")).get()!;
const run = (db: Db, fake: ReturnType<typeof fakeSession>, now = NOW) => collectMailbox(db, box(db), SECRET, fake.open, now);
const item = (db: Db, id: string) => db.select().from(items).where(eq(items.id, id)).get()!;
const msg = (db: Db, messageId: string) => db.select().from(messages).where(eq(messages.message_id, messageId)).get()!;
const count = (db: Db, t: typeof items | typeof messages) => db.select().from(t).all().length;
const source = (db: Db) => db.select().from(sources).where(eq(sources.id, "mail:m1")).get();

test("first read is quiet and bounded", async () => {
  const db = setup();
  const fake = fakeSession();
  // Oldest first, as a server numbers them: 30 messages 8–10 days old, then 220 in the last 4.6 days.
  for (let i = 0; i < 30; i++) fake.add(mail({ id: `old-${i}@example.test`, date: ago(10 * DAY - i * 2 * HOUR) }), ago(10 * DAY - i * 2 * HOUR));
  for (let i = 219; i >= 0; i--) fake.add(mail({ id: `new-${i}@example.test`, date: ago(i * 30 * MIN) }), ago(i * 30 * MIN));
  const { newItemIds } = await run(db, fake);
  const all = db.select().from(items).all();
  expect(all).toHaveLength(200);
  expect(newItemIds).toHaveLength(200);
  expect(all.every((i) => i.last_activity_at >= NOW.getTime() - 7 * DAY)).toBe(true);
  expect(all.every((i) => i.pre_existing === 1)).toBe(true);
  expect(item(db, itemId("new-0@example.test"))).toBeDefined(); // the newest made it in
  expect(item(db, itemId("new-219@example.test"))).toBeUndefined(); // the 20 oldest of the 220 did not
  expect(all[0]).toMatchObject({ kind: "mail", source_id: "mail:m1", area: "Events", title: "Hello", from_name: "Sam Okafor", from_address: "sam@example.test", state: "open" });
  expect(box(db)).toMatchObject({ cursor_uid: 250, uid_validity: 1 });
});

test("later reads start after the cursor", async () => {
  const db = setup();
  const fake = fakeSession();
  for (let i = 1; i <= 3; i++) fake.add(mail({ id: `a${i}@example.test`, date: ago(i * HOUR) }), ago(i * HOUR));
  await run(db, fake);
  const uid = fake.add(mail({ id: "fresh@example.test", date: ago(5 * MIN, at("13:00")) }), at("12:55"));
  fake.fetched = [];
  const { newItemIds } = await run(db, fake, at("13:00"));
  expect(fake.fetched).toEqual([uid]);
  expect(newItemIds).toEqual([itemId("fresh@example.test")]);
  expect(item(db, itemId("fresh@example.test")).pre_existing).toBe(0);
  expect(box(db).cursor_uid).toBe(uid);
  expect(count(db, items)).toBe(4);
});

test("a first read of an inbox with only old mail still sets the cursor", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "ancient-1@example.test", date: ago(30 * DAY) }), ago(30 * DAY));
  fake.add(mail({ id: "ancient-2@example.test", date: ago(20 * DAY) }), ago(20 * DAY));
  expect((await run(db, fake)).newItemIds).toEqual([]);
  expect(box(db).cursor_uid).toBe(2);
  fake.add(mail({ id: "fresh@example.test", date: at("12:30") }), at("12:30"));
  fake.fetched = [];
  expect((await run(db, fake, at("13:00"))).newItemIds).toEqual([itemId("fresh@example.test")]);
  expect(fake.fetched).toEqual([3]);
  expect(item(db, itemId("fresh@example.test")).pre_existing).toBe(0);
});

test("a reply reopens a done conversation and clears its sorting", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(fixture("plain"), at("2026-12-12 09:30"));
  await run(db, fake);
  const id = itemId("load-in-1@example.test");
  db.update(items).set({ state: "done", state_changed_at: NOW.getTime(), sort_kind: "reply", urgency: "now", confidence: 0.9, sorted_at: NOW.getTime(), seen_at: NOW.getTime(), summary: "Crew time" }).where(eq(items.id, id)).run();
  fake.add(mail({ id: "load-in-3@example.test", inReplyTo: "load-in-1@example.test", subject: "Re: Load-in on Saturday", date: at("12:30") }), at("12:30"));
  const { newItemIds } = await run(db, fake, at("13:00"));
  expect(newItemIds).toEqual([]);
  expect(count(db, items)).toBe(1);
  expect(item(db, id)).toMatchObject({
    state: "open", state_changed_at: at("13:00").getTime(), sort_kind: null, urgency: null, confidence: null, sorted_at: null, seen_at: null,
    pre_existing: 0, last_activity_at: at("12:30").getTime(), title: "Load-in on Saturday",
  });
  expect(msg(db, "load-in-3@example.test").item_id).toBe(id);
});

test("a new message in an open conversation drops the old summary and next step", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(fixture("plain"), at("2026-12-12 09:30"));
  await run(db, fake);
  const id = itemId("load-in-1@example.test");
  db.update(items).set({ sort_kind: "needs_reply", urgency: "today", confidence: 0.9, sorted_at: NOW.getTime(), summary: "Crew time", next_step: "Reply with a time" }).where(eq(items.id, id)).run();
  fake.add(mail({ id: "load-in-3@example.test", inReplyTo: "load-in-1@example.test", subject: "Re: Load-in on Saturday", date: at("12:30") }), at("12:30"));
  await run(db, fake, at("13:00"));
  expect(item(db, id)).toMatchObject({ state: "open", sort_kind: null, summary: null, next_step: null });
});

test("renumbering does not duplicate", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(6 * DAY) }), ago(6 * DAY));
  fake.add(mail({ id: "b@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  fake.renumber(); // uidValidity 1 → 2, a = 3, b = 4
  const later = new Date(NOW.getTime() + 2 * DAY); // a is now outside the 7-day window and is not re-read
  const { newItemIds } = await run(db, fake, later);
  expect(newItemIds).toEqual([]);
  expect(count(db, items)).toBe(2);
  expect(count(db, messages)).toBe(2);
  expect(box(db)).toMatchObject({ uid_validity: 2, cursor_uid: 4 });
  expect(msg(db, "b@example.test").uid).toBe(4);
  expect(msg(db, "a@example.test").uid).toBe(0); // unknown
  // a's stale uid 1 is not in the inbox any more; that must not count as "left the inbox"
  expect(item(db, itemId("a@example.test")).state).toBe("open");
  const uid = fake.add(mail({ id: "c@example.test", date: later }), later);
  fake.fetched = [];
  expect((await run(db, fake, new Date(later.getTime() + HOUR))).newItemIds).toEqual([itemId("c@example.test")]);
  expect(fake.fetched).toEqual([uid]);
});

test("leaves on its own when dealt with elsewhere", async () => {
  const db = setup();
  const fake = fakeSession();
  const add = (id: string, h: number, inReplyTo?: string) => fake.add(mail({ id: `${id}@example.test`, date: ago(h * HOUR), inReplyTo }), ago(h * HOUR));
  const gone = add("gone", 5);
  const answered = add("answered", 4);
  add("sent", 3);
  const seen = add("seen", 2);
  const half = add("half-1", 2);
  add("half-2", 1, "half-1@example.test");
  const older = add("older-1", 2);
  add("older-2", 1, "older-1@example.test");
  await run(db, fake);
  const names = ["gone", "answered", "sent", "seen", "half-1", "older-1"];
  const states = () => Object.fromEntries(names.map((n) => [n, item(db, itemId(`${n}@example.test`)).state]));
  expect(Object.values(states()).every((s) => s === "open")).toBe(true);

  fake.remove(gone);
  fake.flag(answered, "\\Answered");
  fake.reply("sent@example.test", ago(HOUR));
  fake.flag(seen, "\\Seen");
  fake.remove(half); // the other message of that conversation is still in the inbox
  fake.flag(older, "\\Answered"); // answered, but not the newest message
  const later = at("13:00");
  await run(db, fake, later);
  expect(states()).toEqual({
    gone: "handled_elsewhere", answered: "handled_elsewhere", sent: "handled_elsewhere",
    seen: "open", "half-1": "open", "older-1": "open",
  });
  expect(item(db, itemId("gone@example.test")).state_changed_at).toBe(later.getTime());
});

test("own address with no conversation yet starts an item like any other", async () => {
  const db = setup("Jo@Example.test");
  const fake = fakeSession();
  // A website contact form sends from and to the business address.
  fake.add(mail({ id: "form-1@example.test", from: "Jo Mensah <jo@example.test>", subject: "New enquiry from the website", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  fake.add(mail({ id: "form-2@example.test", from: "jo@example.test", subject: "Another enquiry", date: ago(10 * MIN) }), ago(10 * MIN));
  const id = itemId("form-2@example.test");
  expect((await run(db, fake, at("12:05"))).newItemIds).toEqual([id]);
  expect(item(db, id)).toMatchObject({ title: "Another enquiry", from_address: "jo@example.test", state: "open", pre_existing: 0, sorted_at: null });
  expect(item(db, itemId("form-1@example.test"))).toMatchObject({ title: "New enquiry from the website", pre_existing: 1 });
  expect(count(db, messages)).toBe(2);
});

test("own message in an existing conversation is kept but does not reopen it", async () => {
  const db = setup("Jo@Example.test");
  const fake = fakeSession();
  fake.add(fixture("plain"), at("2026-12-12 09:30"));
  await run(db, fake);
  const id = itemId("load-in-1@example.test");
  db.update(items).set({ state: "done" }).where(eq(items.id, id)).run();
  const before = item(db, id);
  fake.add(fixture("reply"), at("2026-12-12 10:15"));
  await run(db, fake, at("13:00"));
  expect(msg(db, "load-in-2@example.test").item_id).toBe(id);
  expect(item(db, id)).toEqual(before);
});

test("hostile headers are cut, future dates are pulled back, missing ids fall back", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "long@example.test", from: `${"N".repeat(300)} <long@example.test>`, subject: "S".repeat(600), date: new Date(2030, 0, 1) }), ago(HOUR));
  fake.add(fixture("no-ids"), ago(HOUR));
  await run(db, fake);
  const m = msg(db, "long@example.test");
  expect([m.subject.length, m.from_name?.length, m.received_at]).toEqual([500, 200, NOW.getTime()]);
  expect(item(db, m.item_id)).toMatchObject({ title: "S".repeat(500), from_name: "N".repeat(200), last_activity_at: NOW.getTime() });
  const fallback = `m1:${sha16(fixture("no-ids"))}`; // built from the raw source, not the uid
  expect(msg(db, fallback).item_id).toBe(itemId(fallback));
});

test("a message already stored is not stored twice and takes its newest uid", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "dup@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  const uid = fake.add(mail({ id: "dup@example.test", date: ago(HOUR) }), ago(30 * MIN), ["\\Seen"]); // the same message again
  expect((await run(db, fake, at("13:00"))).newItemIds).toEqual([]);
  expect(count(db, messages)).toBe(1);
  expect(msg(db, "dup@example.test")).toMatchObject({ uid, flags: ["\\Seen"] });
});

test("a message moved back into the inbox keeps its conversation", async () => {
  const db = setup();
  const fake = fakeSession();
  const source = mail({ id: "back@example.test", date: ago(HOUR) });
  const first = fake.add(source, ago(HOUR));
  await run(db, fake);
  fake.remove(first); // archived, then undone before the next read: the server gives it a new uid
  const second = fake.add(source, ago(HOUR));
  await run(db, fake, at("12:05"));
  expect(msg(db, "back@example.test").uid).toBe(second);
  expect(item(db, itemId("back@example.test")).state).toBe("open");
});

test("a conversation that left on its own comes back when its mail returns to the inbox", async () => {
  const db = setup();
  const fake = fakeSession();
  const back = mail({ id: "back@example.test", date: ago(HOUR) });
  const kept = mail({ id: "kept@example.test", date: ago(HOUR) });
  const uids = [fake.add(back, ago(HOUR)), fake.add(kept, ago(HOUR))];
  await run(db, fake);
  const id = itemId("back@example.test"), doneId = itemId("kept@example.test");
  db.update(items).set({ sort_kind: "reply", urgency: "today", sorted_at: NOW.getTime() }).where(eq(items.id, id)).run();
  db.update(items).set({ state: "done" }).where(eq(items.id, doneId)).run();
  uids.forEach((u) => fake.remove(u));
  await run(db, fake, at("12:05"));
  expect(item(db, id).state).toBe("handled_elsewhere");
  fake.add(back, ago(HOUR));
  fake.add(kept, ago(HOUR));
  await run(db, fake, at("12:10"));
  expect(item(db, id)).toMatchObject({ state: "open", state_changed_at: at("12:10").getTime(), sort_kind: "reply", urgency: "today", sorted_at: NOW.getTime() });
  expect(item(db, doneId).state).toBe("done"); // the owner's own choice stands
});

test("mail without a Message-ID survives a renumbering that swaps uids", async () => {
  const db = setup();
  const fake = fakeSession();
  const x = mail({ date: ago(2 * HOUR), body: "Message X." });
  const y = mail({ date: ago(HOUR), body: "Message Y." });
  const xUid = fake.add(x, ago(2 * HOUR));
  fake.add(y, ago(HOUR));
  await run(db, fake);
  fake.remove(xUid);
  fake.add(x, ago(2 * HOUR)); // now y comes before x
  fake.renumber(1); // the server starts again from 1: y = 1, x = 2
  await run(db, fake, at("12:05"));
  const rows = db.select().from(messages).all().map((m) => [m.uid, m.text?.trim()]).sort();
  expect(rows).toEqual([[1, "Message Y."], [2, "Message X."]]);
});

test("a mail arriving during a first read is not skipped", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  const real = fake.session.recentUids;
  let late = 0;
  fake.session.recentUids = async (since, max) => {
    const uids = await real(since, max);
    if (since.getTime() > 0 && !late) late = fake.add(mail({ id: "late@example.test", date: NOW }), NOW); // arrives right after the window is read
    return uids;
  };
  await run(db, fake);
  fake.session.recentUids = real;
  expect((await run(db, fake, at("12:05"))).newItemIds).toEqual([itemId("late@example.test")]);
  expect(msg(db, "late@example.test").uid).toBe(late);
});

test("a failed check after storing still reports the new mail", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  fake.session.sentReplyTargets = async () => { throw new Error("Sent folder unavailable"); };
  expect((await run(db, fake)).newItemIds).toEqual([itemId("a@example.test")]);
  expect(source(db)).toMatchObject({ failing_since: NOW.getTime(), last_error: "Sent folder unavailable" });
  expect(fake.closed).toBe(1);
});

test("the Sent search reaches back 30 days at most", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "recent@example.test", date: ago(2 * DAY) }), ago(2 * DAY));
  await run(db, fake);
  fake.add(mail({ id: "ancient@example.test", date: ago(90 * DAY) }), NOW); // old mail moved into the inbox
  const real = fake.session.sentReplyTargets;
  const asked: Date[] = [];
  fake.session.sentReplyTargets = (since) => { asked.push(since); return real(since); };
  await run(db, fake, at("12:05"));
  expect(item(db, itemId("ancient@example.test")).state).toBe("open");
  expect(asked).toEqual([ago(30 * DAY, at("12:05"))]);
});

test("mail first seen in a renumbering re-read is not pre-existing", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  fake.renumber();
  fake.add(mail({ id: "b@example.test", date: at("12:30") }), at("12:30"));
  expect((await run(db, fake, at("13:00"))).newItemIds).toEqual([itemId("b@example.test")]);
  expect(item(db, itemId("b@example.test")).pre_existing).toBe(0);
  expect(item(db, itemId("a@example.test")).pre_existing).toBe(1);
});

test("a failing mailbox is recorded once and clears on success", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  const failing: OpenSession = async () => { throw new Error("auth failed"); };
  expect(await collectMailbox(db, box(db), SECRET, failing, at("14:10"))).toEqual({ newItemIds: [] });
  await collectMailbox(db, box(db), SECRET, failing, at("14:15"));
  expect(source(db)).toMatchObject({ label: "Harbour", failing_since: at("14:10").getTime(), last_error: "auth failed" });
  expect((await run(db, fake, at("14:20"))).newItemIds).toHaveLength(1);
  expect(source(db)).toMatchObject({ failing_since: null, last_error: null, last_ok_at: at("14:20").getTime() });
});

test("a failure after sign-in closes the session, stores nothing and never records the secret", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  fake.session.fetch = () => { throw new Error(`LOGIN jo ${SECRET} rejected ${"x".repeat(300)}`); };
  expect(await run(db, fake)).toEqual({ newItemIds: [] });
  expect(fake.closed).toBe(1);
  const s = source(db)!;
  expect(s.last_error).not.toContain(SECRET);
  expect(s.last_error!.length).toBe(200);
  expect(s.failing_since).toBe(NOW.getTime());
  expect([count(db, items), count(db, messages), box(db).cursor_uid]).toEqual([0, 0, null]);
});

test("the session is closed after a successful read", async () => {
  const db = setup();
  const fake = fakeSession();
  await run(db, fake);
  expect(fake.closed).toBe(1);
});

test("a mailbox deleted during a collect gets nothing written for it", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  const fetch = fake.session.fetch;
  fake.session.fetch = (uids) => {
    db.delete(mailboxes).where(eq(mailboxes.id, "m1")).run(); // the owner removes the mailbox while it is being read
    return fetch(uids);
  };
  const { newItemIds } = await run(db, fake);
  expect(newItemIds).toEqual([]);
  expect(count(db, items)).toBe(0);
  expect(count(db, messages)).toBe(0);
  expect(source(db)).toBeUndefined();
});

test("an item the owner said needed them stays open when its mail leaves the inbox or is answered", async () => {
  const db = setup();
  const fake = fakeSession();
  const uid = fake.add(mail({ id: "pin@example.test", date: ago(HOUR) }), ago(HOUR));
  const other = fake.add(mail({ id: "plain@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  db.update(items).set({ pinned: 1 }).where(eq(items.id, itemId("pin@example.test"))).run();
  fake.remove(uid);
  fake.remove(other);
  await run(db, fake, at("12:05"));
  expect(item(db, itemId("pin@example.test")).state).toBe("open");
  expect(item(db, itemId("plain@example.test")).state).toBe("handled_elsewhere");
});

test("each message keeps the server's spam mark, from its flags as well as its subject", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "flagged@example.test", date: ago(HOUR) }), ago(HOUR), ["$Junk"]);
  fake.add(mail({ id: "tagged@example.test", date: ago(HOUR), subject: "***SPAM*** Payment failed" }), ago(HOUR));
  fake.add(mail({ id: "clean@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  expect(["flagged@example.test", "tagged@example.test", "clean@example.test"].map((id) => msg(db, id).spam)).toEqual([1, 1, 0]);
});

test("inbox mail keeps its Reply-To and recipients", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "rt@example.test", replyTo: "bookings@example.test", date: ago(HOUR) }), ago(HOUR));
  await run(db, fake);
  expect(msg(db, "rt@example.test")).toMatchObject({ reply_to: "bookings@example.test", to_addresses: ["jo@example.test"] });
});

const sentIds = (db: Db) => db.select().from(sent_mail).all().map((r) => r.message_id).sort();

test("the first Sent read goes back retentionDays, at most 500, and sets the cursor", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.addSent(sentMail({ id: "s-old@example.test", date: ago(100 * DAY) }), ago(100 * DAY));
  fake.addSent(sentMail({ id: "s-1@example.test", date: ago(10 * DAY), inReplyTo: "x@example.test" }), ago(10 * DAY));
  const b = fake.addSent(sentMail({ id: "s-2@example.test", date: ago(DAY) }), ago(DAY));
  await run(db, fake);
  expect(sentIds(db)).toEqual(["s-1@example.test", "s-2@example.test"]);
  expect(box(db)).toMatchObject({ sent_cursor_uid: b, sent_uid_validity: fake.sentUidValidity, sent_read_at: NOW.getTime() });
});

test("a first Sent read of only old mail stores nothing, places the cursor on the newest uid and later reads fetch nothing", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.addSent(sentMail({ id: "s-1@example.test", date: ago(200 * DAY) }), ago(200 * DAY));
  const newest = fake.addSent(sentMail({ id: "s-2@example.test", date: ago(100 * DAY) }), ago(100 * DAY));
  await run(db, fake);
  expect(db.select().from(sent_mail).all()).toEqual([]);
  expect(box(db)).toMatchObject({ sent_cursor_uid: newest, sent_uid_validity: fake.sentUidValidity });
  fake.sentFetched = [];
  await run(db, fake);
  expect(fake.sentFetched).toEqual([]);
  expect(db.select().from(sent_mail).all()).toEqual([]);
});

test("the first Sent read keeps only the newest 500", async () => {
  const db = setup();
  const fake = fakeSession();
  for (let i = SENT_FIRST_MAX; i >= 0; i--) fake.addSent(sentMail({ id: `s-${i}@example.test`, date: ago(i * MIN + HOUR) }), ago(i * MIN + HOUR));
  await run(db, fake);
  const ids = sentIds(db);
  expect(ids).toHaveLength(SENT_FIRST_MAX);
  expect(ids).not.toContain(`s-${SENT_FIRST_MAX}@example.test`); // the oldest of the 501
  expect(ids).toContain("s-0@example.test");
  expect(box(db).sent_cursor_uid).toBe(SENT_FIRST_MAX + 1); // the skipped oldest one is behind the cursor too
  fake.sentFetched = [];
  await run(db, fake);
  expect(fake.sentFetched).toEqual([]);
});

test("later reads take only Sent mail after the cursor", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.addSent(sentMail({ id: "s-1@example.test", date: ago(2 * DAY) }), ago(2 * DAY));
  fake.addSent(sentMail({ id: "s-2@example.test", date: ago(DAY) }), ago(DAY));
  await run(db, fake);
  const fresh = fake.addSent(sentMail({ id: "s-3@example.test", date: ago(HOUR) }), ago(HOUR));
  fake.sentFetched = [];
  await run(db, fake);
  expect(fake.sentFetched).toEqual([fresh]);
  expect(sentIds(db)).toEqual(["s-1@example.test", "s-2@example.test", "s-3@example.test"]);
  expect(box(db).sent_cursor_uid).toBe(fresh);
});

test("a renumbered Sent folder is read again from the window without duplicates", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.addSent(sentMail({ id: "s-1@example.test", date: ago(2 * DAY) }), ago(2 * DAY));
  fake.addSent(sentMail({ id: "s-2@example.test", date: ago(DAY) }), ago(DAY));
  await run(db, fake);
  fake.renumberSent();
  await run(db, fake);
  expect(sentIds(db)).toEqual(["s-1@example.test", "s-2@example.test"]);
  expect(box(db)).toMatchObject({ sent_uid_validity: fake.sentUidValidity, sent_cursor_uid: fake.sentUids().at(-1) });
  expect(fake.sentUidValidity).toBe(2);
});

test("no Sent folder: nothing stored, sent_read_at set, the mailbox stays healthy", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  fake.noSent();
  await run(db, fake);
  expect(db.select().from(sent_mail).all()).toEqual([]);
  expect(box(db)).toMatchObject({ sent_read_at: NOW.getTime(), sent_cursor_uid: null });
  expect(source(db)!.last_error).toBeNull();
});

test("a failed Sent read keeps the inbox mail and leaves the Sent cursor alone", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.add(mail({ id: "a@example.test", date: ago(HOUR) }), ago(HOUR));
  fake.session.sentMail = async () => { throw new Error("sent broke"); };
  const { newItemIds } = await run(db, fake);
  expect(newItemIds).toEqual([itemId("a@example.test")]);
  expect(box(db)).toMatchObject({ sent_read_at: null, sent_cursor_uid: null });
  expect(source(db)!.last_error).toBe("sent broke");
});

test("a sent message keeps its recipients, In-Reply-To, From name and text", async () => {
  const db = setup();
  const fake = fakeSession();
  fake.addSent(sentMail({ id: "s-1@example.test", date: ago(HOUR), inReplyTo: "x@example.test", to: "Sam Okafor <sam@example.test>, Lee Dube <lee@example.test>" }), ago(HOUR));
  await run(db, fake);
  const row = db.select().from(sent_mail).get()!;
  expect(row).toMatchObject({
    mailbox_id: "m1", message_id: "s-1@example.test", in_reply_to: "x@example.test", from_address: "jo@example.test", from_name: "Jo Mensah",
    to_addresses: ["sam@example.test", "lee@example.test"], subject: "Re: Hello", sent_at: ago(HOUR).getTime(), text: "Body text.",
  });
});
