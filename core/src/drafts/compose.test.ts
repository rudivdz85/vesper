import { expect, test } from "bun:test";
import { simpleParser } from "mailparser";
import type { Db } from "../db/open";
import { drafts, items, mailboxes, messages, sent_mail } from "../db/schema";
import { testDb } from "../db/testing";
import { composeReply, fromAddress } from "./compose";

const NOW = new Date("2026-12-14T10:00:00+02:00");
const T0 = new Date("2026-12-10T09:00:00+02:00").getTime();

function seed(o: { body?: string | null; message?: Partial<typeof messages.$inferInsert> } = {}): Db {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "m1", area: "Events", kind: "password", added_at: 0 }).run();
  db.insert(items).values({ id: "i1", kind: "mail", source_id: "mail:i1", title: "Load-in", last_activity_at: T0 }).run();
  db.insert(messages).values({
    item_id: "i1", mailbox_id: "m1", uid: 1, message_id: "m2@example.test", in_reply_to: "m1@example.test", from_name: "Sam Okafor",
    from_address: "sam@example.test", subject: "Load-in", received_at: T0, text: "Can you do Thursday?\nCard 4111 1111 1111 1111",
    reply_to: "bookings@example.test", to_addresses: ["info@harbour.example.test"], attachments: [], flags: [], ...o.message,
  }).run();
  db.insert(drafts).values({ item_id: "i1", answers_message_id: "m2@example.test", body: o.body === undefined ? "Thursday works." : o.body, written_at: T0 }).run();
  return db;
}
function sent(db: Db, n: number, o: Partial<typeof sent_mail.$inferInsert> = {}) {
  db.insert(sent_mail).values({
    mailbox_id: "m1", uid: n, message_id: `out${n}@example.test`, in_reply_to: `q${n}@example.test`, from_address: "jo@example.test",
    to_addresses: ["sam@example.test"], subject: "Re: Load-in", sent_at: T0 + n * 1000, text: `Answer ${n}`, ...o,
  }).run();
}
const parse = async (db: Db) => simpleParser((await composeReply(db, "i1", NOW))!);

test("the reply goes to Reply-To, from the address the mail was sent to, threaded and quoted", async () => {
  const db = seed();
  sent(db, 1, { from_address: "info@harbour.example.test", from_name: "Harbour Bookings" });
  const mail = await parse(db);
  expect(mail.from!.value[0]).toMatchObject({ address: "info@harbour.example.test", name: "Harbour Bookings" });
  expect(mail.to).toMatchObject({ value: [{ address: "bookings@example.test" }] });
  expect(mail.subject).toBe("Re: Load-in");
  expect(mail.inReplyTo).toBe("<m2@example.test>");
  expect(mail.references).toEqual(["<m1@example.test>", "<m2@example.test>"]);
  expect(mail.messageId).toEndWith("@harbour.example.test>");
  expect(mail.date).toEqual(NOW);
  expect(mail.text).toStartWith("Thursday works.");
  expect(mail.text).toMatch(/^On .+, Sam Okafor wrote:$/m);
  expect(mail.text).toContain("> Can you do Thursday?\n> Card 4111 1111 1111 1111");
});

test("the quote header carries the received date in the brief's format", async () => {
  const mail = await parse(seed());
  expect(mail.text).toMatch(/^On Thu, 10 Dec 2026.{1,4}09:00, Sam Okafor wrote:$/m);
});

test("mail with no stored recipients replies from the mailbox's address", async () => {
  const db = seed({ message: { to_addresses: null } });
  sent(db, 1, { from_address: "info@harbour.example.test", from_name: "Harbour Bookings" });
  const mail = await parse(db);
  expect(mail.from!.value[0]).toMatchObject({ address: "jo@example.test" });
  expect(mail.from!.value[0]!.name).toBe("");
  expect(mail.messageId).toEndWith("@example.test>");
});

test("fromAddress takes the first own address, compared lowercased, else the mailbox", () => {
  const own = new Set(["jo@example.test", "info@harbour.example.test"]);
  expect(fromAddress(["x@example.test", "INFO@Harbour.example.test", "jo@example.test"], own, "jo@example.test")).toBe("INFO@Harbour.example.test");
  expect(fromAddress(["x@example.test"], own, "jo@example.test")).toBe("jo@example.test");
  expect(fromAddress([], own, "jo@example.test")).toBe("jo@example.test");
  expect(fromAddress(null, own, "jo@example.test")).toBe("jo@example.test");
});

test("Re: is added once, and an empty subject becomes Re:", async () => {
  expect((await parse(seed({ message: { subject: "RE: Load-in" } }))).subject).toBe("RE: Load-in");
  expect((await parse(seed({ message: { subject: "  Load-in  " } }))).subject).toBe("Re: Load-in");
  expect((await parse(seed({ message: { subject: "" } }))).subject).toBe("Re:");
});

test("the signature the newest five replies share is added after the body", async () => {
  const db = seed();
  for (const n of [1, 2]) sent(db, n, { text: `Answer ${n}\n\nJo Mensah\nHarbour Events` });
  const mail = await parse(db);
  expect(mail.text).toStartWith("Thursday works.\n\nJo Mensah\nHarbour Events\n\nOn ");
});

test("non-ASCII names, subjects and bodies survive", async () => {
  const db = seed({
    body: "Dankie, sien jou Donderdag. — Jo",
    message: { from_name: "Zoë Nkosi-Müller", subject: "Café booking ✓", text: "Ek is lief vir koffie ☕" },
  });
  sent(db, 1, { from_address: "info@harbour.example.test", from_name: "Zoë Harbour" });
  const mail = await parse(db);
  expect(mail.from!.value[0]!.name).toBe("Zoë Harbour");
  expect(mail.subject).toBe("Re: Café booking ✓");
  expect(mail.text).toStartWith("Dankie, sien jou Donderdag. — Jo");
  expect(mail.text).toContain("Zoë Nkosi-Müller wrote:");
  expect(mail.text).toContain("> Ek is lief vir koffie ☕");
});

test("no draft body gives null", async () => {
  expect(await composeReply(seed({ body: null }), "i1", NOW)).toBeNull();
});

function standIn(parent: string | null): Db {
  const db = seed({ message: { message_id: "m1:abc123", in_reply_to: parent } });
  db.update(drafts).set({ answers_message_id: "m1:abc123" }).run();
  return db;
}

test("a stand-in id and a missing parent are left out of the threading headers", async () => {
  const none = await parse(standIn(null));
  expect(none.inReplyTo).toBeUndefined();
  expect(none.references).toBeUndefined();
  const parent = await parse(standIn("p@example.test"));
  expect(parent.inReplyTo).toBeUndefined();
  expect(parent.references).toBe("<p@example.test>");
});

test("an answered message with no text gets no quote header and no quote", async () => {
  const mail = await parse(seed({ message: { text: null } }));
  expect(mail.text!.trim()).toBe("Thursday works.");
});

test("the sender's address stands in when there is no name, and no from name when it equals the address", async () => {
  const db = seed({ message: { from_name: "" } });
  sent(db, 1, { from_address: "info@harbour.example.test", from_name: "info@harbour.example.test" });
  const mail = await parse(db);
  expect(mail.from!.value[0]!.name).toBe("");
  expect(mail.text).toMatch(/^On .+, sam@example.test wrote:$/m);
});
