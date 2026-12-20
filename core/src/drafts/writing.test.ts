import { expect, test } from "bun:test";
import type { Db } from "../db/open";
import { mailboxes, sent_mail } from "../db/schema";
import { testDb } from "../db/testing";
import { examplesFor, ownAddresses, ownReplies, ownWords, sharedEnding, signatureFor } from "./writing";

test("ownWords cuts at an English reply header, even over two lines", () => {
  expect(ownWords("Thursday works.\n\nOn Mon, 14 Dec 2026 at 09:00, Sam Okafor <\nsam@example.test> wrote:\n> Can you do Thursday?")).toBe("Thursday works.");
  expect(ownWords("Fine.\nOn Mon, 14 Dec 2026, Sam <sam@example.test> wrote:\n> Hi")).toBe("Fine.");
});
test("ownWords cuts at the Afrikaans header", () => expect(ownWords("Dankie.\nOp Ma. 14 Des. 2026 om 09:00 het Sam <sam@example.test> geskryf:\n> Hallo")).toBe("Dankie."));
test("ownWords cuts at an Outlook header block", () => {
  expect(ownWords("Noted.\n\nFrom: Sam Okafor\nSent: Monday, 14 December 2026 09:00\nTo: Jo\nSubject: Load-in")).toBe("Noted.");
  expect(ownWords("Noted.\n\nFrom: Sam Okafor\nDate: Monday, 14 December 2026\nTo: Jo")).toBe("Noted.");
  expect(ownWords("Noted.\n-----Original Message-----\nFrom: Sam")).toBe("Noted.");
  expect(ownWords("Noted.\n__ ORIGINAL MESSAGE __\nx")).toBe("Noted.\n__ ORIGINAL MESSAGE __\nx");
});
test("ownWords keeps a From: line that is not a header block", () => expect(ownWords("From: me, with love\nBye")).toBe("From: me, with love\nBye"));
test("ownWords drops > lines and gives '' for a message that is all quote", () => {
  expect(ownWords("Yes.\n> earlier\nThanks")).toBe("Yes.\nThanks");
  expect(ownWords("> only quote")).toBe("");
});
test("sharedEnding needs two texts and two lines", () => {
  expect(sharedEnding(["Yes.\n\nJo Mensah\nHarbour Events", "No.\n\nJo Mensah\nHarbour Events"])).toBe("Jo Mensah\nHarbour Events");
  expect(sharedEnding(["Yes.\nThanks", "No.\nThanks"])).toBeNull();
  expect(sharedEnding(["Yes.\n\nJo Mensah\nHarbour Events"])).toBeNull();
});
test("sharedEnding ignores trailing spaces, keeps inner blank lines and drops leading ones", () => {
  expect(sharedEnding(["A\n\nJo  \n\nHarbour Events", "B\n\nJo\n\nHarbour Events  "])).toBe("Jo\n\nHarbour Events");
  expect(sharedEnding(["A\n\nJo\nHarbour", "B\n\nJo\nHarbour", "C\nJo\nHarbour"])).toBe("Jo\nHarbour");
});

const SIG = "\n\nJo Mensah\nHarbour Events";
const DAY = 86_400_000;
let seq = 0;
function seedMailbox(db: Db, id = "m1", address = "jo@example.test") {
  db.insert(mailboxes).values({ id, address, label: id, area: "Events", kind: "password", added_at: 0 }).run();
}
function seedSent(db: Db, o: Partial<typeof sent_mail.$inferInsert> = {}) {
  const n = ++seq;
  db.insert(sent_mail).values({
    mailbox_id: "m1", uid: n, message_id: `s${n}@example.test`, in_reply_to: `r${n}@example.test`, from_address: "jo@example.test",
    to_addresses: ["kim@example.test"], subject: "Re: x", sent_at: n * DAY, text: `Reply ${n}${SIG}`, ...o,
  }).run();
}

test("ownAddresses holds the mailbox address and every address the owner sent from", () => {
  const db = testDb();
  seedMailbox(db);
  seedSent(db, { from_address: "info@harbour.example.test" });
  seedSent(db, { from_address: "JO@example.test" });
  expect(ownAddresses(db, "m1")).toEqual(new Set(["jo@example.test", "info@harbour.example.test"]));
});

test("a sent message with no In-Reply-To or no own words is not a reply", () => {
  const db = testDb();
  seedMailbox(db);
  seedSent(db, { in_reply_to: null });
  seedSent(db, { text: null });
  seedSent(db, { text: "> all quote" });
  seedSent(db, { text: "Kept." });
  expect(ownReplies(db, "m1").map((r) => r.words)).toEqual(["Kept."]);
});

test("ownReplies is newest first, filters by from, and limits after dropping empty ones", () => {
  const db = testDb();
  seedMailbox(db);
  seedSent(db, { text: "old" });
  seedSent(db, { text: "other", from_address: "info@harbour.example.test" });
  seedSent(db, { text: "> quote only" });
  seedSent(db, { text: "new" });
  expect(ownReplies(db, "m1").map((r) => r.words)).toEqual(["new", "other", "old"]);
  expect(ownReplies(db, "m1", { from: "JO@example.test" }).map((r) => r.words)).toEqual(["new", "old"]);
  expect(ownReplies(db, "m1", { limit: 2 }).map((r) => r.words)).toEqual(["new", "other"]);
  expect(ownReplies(db, "m1", { limit: 2 })[0]!.row.text).toBe("new");
});

test("signatureFor uses the newest five replies from that address", () => {
  const db = testDb();
  seedMailbox(db);
  seedSent(db, { text: "Ancient\nOther\nLines" });
  for (let i = 0; i < 5; i++) seedSent(db);
  seedSent(db, { text: "Hi\nPlain end", from_address: "info@harbour.example.test" });
  expect(signatureFor(db, "m1", "jo@example.test")).toBe("Jo Mensah\nHarbour Events");
  expect(signatureFor(db, "m1", "info@harbour.example.test")).toBeNull();
});

test("examplesFor puts replies to the same person first, caps at 6 and 1,500 characters, masks, and drops the signature", () => {
  const db = testDb();
  seedMailbox(db);
  for (let i = 0; i < 5; i++) seedSent(db, { text: `Other ${i}${SIG}` });
  seedSent(db, { to_addresses: ["sam@example.test"], text: `Sam one${SIG}` });
  seedSent(db, { to_addresses: ["sam@example.test"], text: `Sam two, card 4111 1111 1111 1111${SIG}` });
  seedSent(db, { to_addresses: ["kim@example.test", "sam@example.test"], text: `Sam three${SIG}` });
  seedSent(db, { to_addresses: ["sam@example.test"], text: `${"long ".repeat(600)}${SIG}` });
  const out = examplesFor(db, "m1", "Sam@example.test");
  expect(out).toHaveLength(6);
  expect(out[0]).toBe("long ".repeat(300));
  expect([out[1], out[2]!.slice(0, 8), out[3]]).toEqual(["Sam three", "Sam two,", "Sam one"]);
  expect(out[4]).toBe("Other 4");
  expect(out[5]).toBe("Other 3");
  expect(out.every((e) => e.length <= 1500)).toBe(true);
  expect(out[2]).toContain("[CARD NUMBER]");
  expect(out[2]).not.toContain("4111");
  expect(out.some((e) => e.includes("Harbour Events"))).toBe(false);
});

test("examplesFor strips each reply's own address signature and works with no person", () => {
  const db = testDb();
  seedMailbox(db);
  for (let i = 0; i < 2; i++) seedSent(db, { text: `A${i}\n\nJo\nPersonal` });
  for (let i = 0; i < 2; i++) seedSent(db, { from_address: "info@harbour.example.test", text: `B${i}${SIG}` });
  expect(examplesFor(db, "m1", null)).toEqual(["B1", "B0", "A1", "A0"]);
});

test("examplesFor strips a signature whose lines carry trailing spaces, CRLF and a '-- ' delimiter", () => {
  const db = testDb();
  seedMailbox(db);
  seedSent(db, { text: "One\r\n\r\n-- \r\nJo  \r\nHarbour" });
  seedSent(db, { text: "Two\r\n\r\n-- \r\nJo\r\nHarbour  " });
  const out = examplesFor(db, "m1", null);
  expect(out).toEqual(["Two", "One"]);
});
