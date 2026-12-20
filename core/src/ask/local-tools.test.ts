import { expect, test } from "bun:test";
import type { Db } from "../db/open";
import { calendar_events, items, messages } from "../db/schema";
import { testDb } from "../db/testing";
import type { TodoTask } from "../tasks/types";
import { localTools } from "./local-tools";

const MIN = 60_000, HOUR = 60 * MIN;
const at = (s: string) => new Date(`${s}+02:00`); // the tests run in Africa/Johannesburg
const now = at("2026-12-14T12:00:00");
const MAILBOX = "00000000-0000-4000-8000-000000000001";
let seq = 0;

interface Msg { text: string | null; at?: string; spam?: boolean; from?: string; attachments?: { name: string; type: string }[] }
interface Seed { title?: string; summary?: string | null; name?: string | null; address?: string; activity?: string; state?: "open" | "done"; msgs?: Msg[] }

function seedMail(db: Db, s: Seed = {}): string {
  const n = ++seq;
  const id = `mail:${MAILBOX}:${n.toString(16).padStart(16, "0")}`;
  const title = s.title ?? `Subject ${n}`;
  const address = s.address ?? "sam@example.test";
  const activity = at(s.activity ?? "2026-12-14T09:00:00").getTime();
  db.insert(items).values({
    id, kind: "mail", source_id: `mail:${MAILBOX}`, area: "Events", title, from_name: s.name === undefined ? "Sam Okafor" : s.name, from_address: address,
    last_activity_at: activity, state: s.state ?? "open", summary: s.summary ?? null,
  }).run();
  (s.msgs ?? [{ text: "Hello there." }]).forEach((m, i) => {
    db.insert(messages).values({
      item_id: id, mailbox_id: MAILBOX, uid: n * 100 + i, message_id: `<${n}-${i}@example.test>`, from_name: null, from_address: m.from ?? address, subject: title,
      received_at: m.at ? at(m.at).getTime() : activity + i * MIN, text: m.text, attachments: m.attachments ?? [], flags: [], spam: m.spam ? 1 : 0,
    }).run();
  });
  return id;
}

function seedTask(db: Db, title: string, task: Partial<TodoTask> = {}, state: "open" | "done" = "open") {
  const n = ++seq;
  const t: TodoTask = { id: `t${n}`, content: title, project: "Admin", priority: 4, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null, ...task };
  db.insert(items).values({ id: `task:${t.id}`, kind: "task", source_id: "todohd", area: "TodoHD", title, last_activity_at: now.getTime(), state, task_json: t }).run();
}

const tool = (db: Db, name: string) => localTools(db, () => now).find((t) => t.name === name)!;
const run = (db: Db, name: string, input: unknown) => JSON.parse(tool(db, name).run(input));
const search = (db: Db, input: unknown) => run(db, "search_mail", input) as { conversations: { itemId: string; subject: string; excerpt: string; summary: string; from: string; lastActivity: string }[] };

test("offers the four tools with plain object schemas", () => {
  const list = localTools(testDb(), () => now);
  expect(list.map((t) => t.name)).toEqual(["search_mail", "read_mail", "calendar", "tasks"]);
  for (const t of list) expect(t.input_schema).toMatchObject({ type: "object", additionalProperties: false });
});

test("search_mail finds by subject, summary, sender and body text, newest first, at most 10", () => {
  const db = testDb();
  seedMail(db, { title: "Venue quote", activity: "2026-12-01T09:00:00" });
  seedMail(db, { title: "Other", summary: "Asks about the venue deposit", activity: "2026-12-02T09:00:00" });
  seedMail(db, { title: "Third", name: "Venue Manager", address: "desk@example.test", activity: "2026-12-03T09:00:00" });
  seedMail(db, { title: "Fourth", address: "hello@venue.example.test", activity: "2026-12-04T09:00:00" });
  seedMail(db, { title: "Fifth", msgs: [{ text: "Is the VENUE free?" }], activity: "2026-12-05T09:00:00" });
  seedMail(db, { title: "Unrelated", msgs: [{ text: "Nothing here." }] });
  expect(search(db, { text: "venue" }).conversations.map((c) => c.subject)).toEqual(["Fifth", "Fourth", "Third", "Other", "Venue quote"]);

  for (let i = 0; i < 12; i++) seedMail(db, { title: `Gig ${i}`, activity: `2026-11-${String(10 + i)}T09:00:00` });
  expect(search(db, { text: "gig" }).conversations).toHaveLength(10);
  expect(search(db, { text: "gig" }).conversations[0]!.subject).toBe("Gig 11");
});

test("search_mail narrows by sender and by date, and treats % and _ as plain characters", () => {
  const db = testDb();
  seedMail(db, { title: "Old", name: "Kim Dube", address: "kim@example.test", activity: "2026-12-01T10:00:00" });
  seedMail(db, { title: "On the day", name: "Kim Dube", address: "kim@example.test", activity: "2026-12-10T23:30:00" });
  seedMail(db, { title: "Later", name: "Kim Dube", address: "kim@example.test", activity: "2026-12-11T00:00:00" });
  seedMail(db, { title: "Percent 100%", name: "Lee Ng", address: "lee@example.test" });
  expect(search(db, { from: "kim" }).conversations).toHaveLength(3);
  expect(search(db, { from: "dube", since: "2026-12-10", until: "2026-12-10" }).conversations.map((c) => c.subject)).toEqual(["On the day"]);
  expect(search(db, { since: "2026-12-11", from: "kim" }).conversations.map((c) => c.subject)).toEqual(["Later"]);
  expect(search(db, { text: "%" }).conversations.map((c) => c.subject)).toEqual(["Percent 100%"]);
  expect(search(db, { text: "_" }).conversations).toHaveLength(0);
});

test("search_mail gives the first 300 characters of the newest message, or an empty excerpt once text is deleted", () => {
  const db = testDb();
  seedMail(db, { title: "Long", msgs: [{ text: "older" }, { text: "x".repeat(400) }] });
  seedMail(db, { title: "Gone", msgs: [{ text: null }] });
  const found = search(db, { text: "o" }).conversations;
  expect(found.find((c) => c.subject === "Long")!.excerpt).toBe("x".repeat(300));
  expect(found.find((c) => c.subject === "Gone")!.excerpt).toBe("");
  expect(found[0]!.lastActivity).toBe("2026-12-14T09:00:00+02:00");
});

test("search_mail skips messages marked spam", () => {
  const db = testDb();
  seedMail(db, { title: "Clean", msgs: [{ text: "cheap watches" }] });
  seedMail(db, { title: "Marked", msgs: [{ text: "cheap watches", spam: true }] });
  seedMail(db, { title: "Mixed", msgs: [{ text: "cheap watches", spam: true, at: "2026-12-14T08:00:00" }, { text: "fine reply", at: "2026-12-14T09:00:00" }] });
  expect(search(db, { text: "cheap watches" }).conversations.map((c) => c.subject)).toEqual(["Clean"]);
  expect(search(db, { text: "marked" }).conversations).toHaveLength(0);
});

test("search_mail with no field returns an error object", () => {
  const db = testDb();
  for (const input of [{}, { text: "" }, { since: "yesterday", text: "a" }, { text: "a", extra: 1 }, "text", null]) {
    expect(run(db, "search_mail", input).error).toBeString();
  }
  expect(run(db, "search_mail", {}).error).toContain("at least one");
});

test("read_mail returns newest first, cuts text at 8000 characters, and says \"No such mail.\" for an unknown id", () => {
  const db = testDb();
  const id = seedMail(db, {
    title: "Thread",
    msgs: [
      { text: "first", at: "2026-12-14T08:00:00" },
      { text: "a".repeat(6000), at: "2026-12-14T09:00:00", attachments: [{ name: "rider.pdf", type: "application/pdf" }] },
      { text: "b".repeat(6000), at: "2026-12-14T10:00:00" },
    ],
  });
  const out = run(db, "read_mail", { itemId: id });
  expect(out.subject).toBe("Thread");
  expect(out.itemId).toBe(id);
  expect(out.messages).toHaveLength(2); // the oldest is past the cut
  expect(out.messages[0].receivedAt).toBe("2026-12-14T10:00:00+02:00");
  expect(out.messages[0].text).toBe("b".repeat(6000));
  expect(out.messages[1].text).toBe(`${"a".repeat(2000)}\nrider.pdf (application/pdf)`);
  expect(run(db, "read_mail", { itemId: `mail:${MAILBOX}:ffffffffffffffff` })).toEqual({ error: "No such mail." });
  expect(run(db, "read_mail", {}).error).toBeString();
});

test("read_mail does not read a task item as mail", () => {
  const db = testDb();
  seedTask(db, "Book the van");
  expect(run(db, "read_mail", { itemId: db.select().from(items).get()!.id })).toEqual({ error: "No such mail." });
});

test("calendar returns stored events in the range and the seven-day note", () => {
  const db = testDb();
  const ev = (id: string, title: string, start: string, o: { allDay?: number; calendar?: string | null } = {}) =>
    db.insert(calendar_events).values({ id, title, starts_at: at(start).getTime(), ends_at: at(start).getTime() + HOUR, calendar: o.calendar === undefined ? "Work" : o.calendar, all_day: o.allDay ?? 0 }).run();
  ev("e2", "Example Night", "2026-12-15T19:00:00");
  ev("e1", "Soundcheck", "2026-12-14T16:00:00");
  ev("e3", "Day off", "2026-12-16T00:00:00", { allDay: 1, calendar: null });
  const all = run(db, "calendar", {});
  expect(all.note).toBe("Only the next seven days are known.");
  expect(all.events.map((e: { title: string }) => e.title)).toEqual(["Soundcheck", "Example Night", "Day off"]);
  expect(all.events[0]).toEqual({ title: "Soundcheck", startsAt: "2026-12-14T16:00:00+02:00", endsAt: "2026-12-14T17:00:00+02:00", calendar: "Work", allDay: false });
  expect(all.events[2]).toMatchObject({ calendar: "", allDay: true });
  expect(run(db, "calendar", { from: "2026-12-15", to: "2026-12-15" }).events.map((e: { title: string }) => e.title)).toEqual(["Example Night"]);
  expect(run(db, "calendar", { from: "2026-12-15" }).events).toHaveLength(2);
  expect(run(db, "calendar", { to: "2026-12-14" }).events).toHaveLength(1);
  expect(run(db, "calendar", { from: "15 Dec" }).error).toBeString();
});

test("tasks returns open task items only", () => {
  const db = testDb();
  seedTask(db, "Pay the venue", { project: "Admin", priority: 1, due: { date: "2026-12-15", time: "09:30" }, deadline: "2026-12-20", blocked: true });
  seedTask(db, "Book the van", { due: { date: "2026-12-16", time: null } });
  seedTask(db, "Finished", {}, "done");
  seedMail(db, { title: "Not a task" });
  const out = run(db, "tasks", {});
  expect(out.tasks).toEqual([
    { title: "Book the van", project: "Admin", priority: 4, due: "2026-12-16", deadline: null, blocked: false },
    { title: "Pay the venue", project: "Admin", priority: 1, due: "2026-12-15 09:30", deadline: "2026-12-20", blocked: true },
  ]);
  expect(run(db, "tasks", { a: 1 }).error).toBeString();
});
