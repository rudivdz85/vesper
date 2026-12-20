import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mailboxes, sources } from "./db/schema";
import { testDb } from "./db/testing";
import { alerts, markFailed, markOk } from "./health";

const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(2026, 11, 14, h!, m!);
};

function setup() {
  const db = testDb();
  const box = (id: string, label: string) => ({ id, address: `${id}@example.test`, label, area: "Events", kind: "password" as const, added_at: 0 });
  db.insert(mailboxes).values([box("m1", "Harbour"), box("m2", "Zebra"), box("m3", "Anchor")]).run();
  return db;
}
const source = (db: ReturnType<typeof setup>, id: string) => db.select().from(sources).where(eq(sources.id, id)).get();

const REFUSED = "The mail server did not accept the password.";
const UNREACHABLE = "I could not reach the mail server.";

test("a mailbox read before alerts after 30 minutes, with the reason; a refused sign-in says Sign in again.", () => {
  const db = setup();
  markOk(db, "mail:m1", at("14:00"));
  markFailed(db, "mail:m1", REFUSED, at("14:10"));
  expect(alerts(db, at("14:39"))).toEqual([]);
  expect(alerts(db, at("14:41"))).toEqual(["I have not been able to read the Harbour mailbox since 14:10. Sign in again."]);
});

test("a network failure reads as not reaching the server, never as Sign in again.", () => {
  const db = setup();
  markOk(db, "mail:m1", at("14:00"));
  markFailed(db, "mail:m1", UNREACHABLE, at("14:10"));
  expect(alerts(db, at("14:41"))).toEqual(["I have not been able to read the Harbour mailbox since 14:10. I could not reach the mail server."]);
});

test("raw words never show: timeout, no secret and unknown text get sentences", () => {
  const db = setup();
  for (const id of ["m1", "m2", "m3"]) markOk(db, `mail:${id}`, at("14:00"));
  markFailed(db, "mail:m1", "timeout", at("14:10"));
  markFailed(db, "mail:m2", "no secret", at("14:10"));
  markFailed(db, "mail:m3", "SQLITE_BUSY: database is locked", at("14:10"));
  expect(alerts(db, at("14:41"))).toEqual([
    "I have not been able to read the Anchor mailbox since 14:10. Something went wrong while I was reading this mailbox.",
    "I have not been able to read the Harbour mailbox since 14:10. The mail server took too long to answer.",
    "I have not been able to read the Zebra mailbox since 14:10. Sign in again.",
  ]);
});

test("a mailbox that has never been read alerts on its first failure, without a time", () => {
  const db = setup();
  markFailed(db, "mail:m1", REFUSED, at("14:10"));
  expect(alerts(db, at("14:10"))).toEqual(["I have not been able to read the Harbour mailbox. Sign in again."]);
});

test("TodoHD: never read alerts at once, read before waits 30 minutes; both carry the reason", () => {
  const db = setup();
  markFailed(db, "todohd", "TodoHD answered with status 401.", at("14:10"));
  expect(alerts(db, at("14:10"))).toEqual(["I have not been able to read TodoHD. TodoHD answered with status 401."]);
  markOk(db, "todohd", at("14:20"));
  markFailed(db, "todohd", "I could not reach TodoHD.", at("14:30"));
  expect(alerts(db, at("14:59"))).toEqual([]);
  expect(alerts(db, at("15:01"))).toEqual(["I have not been able to read TodoHD since 14:30. I could not reach TodoHD."]);
});

test("a 400 alerts at once, without blaming the key or saying mail is not sorted", () => {
  const db = setup();
  markFailed(db, "ai", "400", at("14:10"));
  expect(alerts(db, at("14:10"))).toEqual(["Anthropic refused my request. Check that your Anthropic account has credit and is under its spend limit. If it is, the fault is in Vesper."]);
  markOk(db, "ai", at("14:11"));
  expect(alerts(db, at("14:12"))).toEqual([]);
});

test("a refused AI key alerts at once; other AI failures after 30 minutes; a good call clears it", () => {
  const db = setup();
  // spend_limit is the usage tier's monthly cap (a 429 with its own code). A 400 has its own sentence (below).
  for (const status of ["401", "402", "403", "spend_limit"]) {
    markFailed(db, "ai", status, at("14:10"));
    expect(alerts(db, at("14:10"))).toEqual(["Anthropic refused my AI key. Check the key and your Anthropic account. New mail is not being sorted."]);
    markOk(db, "ai", at("14:11"));
    expect(alerts(db, at("14:12"))).toEqual([]);
  }
  markFailed(db, "ai", "network", at("14:10"));
  markFailed(db, "ai", "529", at("14:20"));
  expect(alerts(db, at("14:39"))).toEqual([]);
  expect(alerts(db, at("14:41"))).toEqual(["I have not been able to reach the AI since 14:10. New mail is not being sorted."]);
  markOk(db, "ai", at("14:45"));
  expect(alerts(db, at("15:30"))).toEqual([]);
});

test("markFailed keeps the first failing_since, cuts the error, and markOk clears it", () => {
  const db = setup();
  markFailed(db, "mail:m1", "auth", at("14:10"));
  markFailed(db, "mail:m1", "x".repeat(300), at("14:15"));
  expect(source(db, "mail:m1")).toMatchObject({ label: "Harbour", failing_since: at("14:10").getTime(), last_error: "x".repeat(200), last_ok_at: null });
  markOk(db, "mail:m1", at("14:20"));
  expect(source(db, "mail:m1")).toMatchObject({ failing_since: null, last_error: null, last_ok_at: at("14:20").getTime() });
  expect(alerts(db, at("15:30"))).toEqual([]);
});

test("rows are created with fixed labels for TodoHD, the calendar and the AI", () => {
  const db = setup();
  markOk(db, "todohd", at("09:00"));
  markOk(db, "calendar", at("09:00"));
  markOk(db, "ai", at("09:00"));
  expect(source(db, "todohd")?.label).toBe("TodoHD");
  expect(source(db, "calendar")?.label).toBe("calendar");
  expect(source(db, "ai")?.label).toBe("AI");
});

test("alerts come out in a fixed order: mailboxes by label, then TodoHD, then the AI, then calendar", () => {
  const db = setup();
  markOk(db, "calendar", at("13:00"));
  for (const id of ["todohd", "mail:m1", "mail:m2", "mail:m3"]) markOk(db, id, at("12:00"));
  markFailed(db, "todohd", "I could not reach TodoHD.", at("14:00"));
  markFailed(db, "mail:m2", REFUSED, at("14:05"));
  markFailed(db, "mail:m1", REFUSED, at("14:10"));
  markFailed(db, "mail:m3", REFUSED, at("14:20")); // only 21 minutes at 14:41
  markFailed(db, "ai", "401", at("14:40"));
  expect(alerts(db, at("14:41"))).toEqual([
    "I have not been able to read the Harbour mailbox since 14:10. Sign in again.",
    "I have not been able to read the Zebra mailbox since 14:05. Sign in again.",
    "I have not been able to read TodoHD since 14:00. I could not reach TodoHD.",
    "Anthropic refused my AI key. Check the key and your Anthropic account. New mail is not being sorted.",
    "I have not received the calendar since 13:00.",
  ]);
});

test("the calendar alerts after 60 minutes without an update", () => {
  const db = setup();
  expect(alerts(db, at("23:00"))).toEqual([]); // no row, no alert
  markOk(db, "calendar", at("14:10"));
  expect(alerts(db, at("15:09"))).toEqual([]);
  expect(alerts(db, at("15:11"))).toEqual(["I have not received the calendar since 14:10."]);
});

test("a mail source whose mailbox is gone is not marked", () => {
  const db = setup();
  markOk(db, "mail:gone", at("14:10"));
  markFailed(db, "mail:gone", "timeout", at("14:10"));
  expect(source(db, "mail:gone")).toBeUndefined();
  markOk(db, "calendar", at("14:10"));
  expect(source(db, "calendar")?.last_ok_at).toBe(at("14:10").getTime());
});
