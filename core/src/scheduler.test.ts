import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { jobs } from "./db/schema";
import { testDb } from "./db/testing";
import { createScheduler } from "./scheduler";

const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const ms = (s: string) => at(s).getTime();
const row = (db: ReturnType<typeof testDb>, name: string) => db.select().from(jobs).where(eq(jobs.name, name)).get();

test("an overdue interval job runs once, not once per missed slot", async () => {
  const db = testDb();
  let runs = 0;
  const s = createScheduler(db, { a: { every: 5, run: async () => { runs++; } } });
  await s.tick(at("2026-12-13 22:00"));
  expect(runs).toBe(1);
  await s.tick(at("2026-12-13 22:03"));
  expect(runs).toBe(1);
  await s.tick(at("2026-12-14 07:00"));
  expect(runs).toBe(2);
  expect(row(db, "a")!.next_run).toBe(ms("2026-12-14 07:05"));
  await s.tick(at("2026-12-14 07:04"));
  expect(runs).toBe(2);
  await s.tick(at("2026-12-14 07:05"));
  expect(runs).toBe(3);
});

test("a daily job missed during sleep runs at the first tick after", async () => {
  const db = testDb();
  let runs = 0;
  const s = createScheduler(db, { d: { dailyAt: () => "07:00", run: async () => { runs++; } } });
  await s.tick(at("06:59"));
  expect(runs).toBe(0);
  await s.tick(at("09:30"));
  expect(runs).toBe(1);
  await s.tick(at("09:31"));
  expect(runs).toBe(1);
  await s.tick(at("2026-12-15 07:00"));
  expect(runs).toBe(2);
});

test("a daily job reads its time again on every tick", async () => {
  const db = testDb();
  let time = "07:00", runs = 0;
  const s = createScheduler(db, { d: { dailyAt: () => time, run: async () => { runs++; } } });
  await s.tick(at("08:00"));
  expect(runs).toBe(1);
  time = "10:00";
  await s.tick(at("09:00"));
  expect(runs).toBe(1);
  await s.tick(at("10:00"));
  expect(runs).toBe(2);
});

test("a throwing job records its error and the others still run", async () => {
  const db = testDb();
  let fail = true, sibling = 0;
  const s = createScheduler(db, {
    bad: { every: 5, run: async () => { if (fail) throw new Error("x".repeat(300)); } },
    good: { every: 5, run: async () => { sibling++; } },
  });
  await s.tick(at("10:00"));
  expect(sibling).toBe(1);
  expect(row(db, "bad")!.last_error).toBe("x".repeat(200));
  expect(row(db, "bad")!.next_run).toBe(ms("10:05")); // scheduled normally, not retried at once
  expect(row(db, "good")!.last_error).toBeNull();
  fail = false;
  await s.tick(at("10:05"));
  expect(row(db, "bad")!.last_error).toBeNull();
});

test("a job still running is not started again, and the others still run", async () => {
  const db = testDb();
  let runs = 0, other = 0;
  let release!: () => void;
  const s = createScheduler(db, {
    slow: { every: 1, run: () => (++runs === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve()) },
    other: { every: 1, run: async () => { other++; } },
  });
  const first = s.tick(at("10:00"));
  await s.tick(at("10:30")); // the slow job is due again by the clock, but still running
  expect(runs).toBe(1);
  expect(other).toBe(1); // the first tick is still waiting on the slow job, so the other ran in the second
  release();
  await first;
  await s.tick(at("10:31"));
  expect(runs).toBe(2);
});

test("jobs due in one tick run one after another, in registration order", async () => {
  const db = testDb();
  const log: string[] = [];
  const job = (n: string) => ({ every: 5, run: async () => { log.push(`${n} start`); await Promise.resolve(); log.push(`${n} end`); } });
  await createScheduler(db, { a: job("a"), b: job("b") }).tick(at("10:00"));
  expect(log).toEqual(["a start", "a end", "b start", "b end"]);
});

test("an interval job whose stored next_run is far in the future still runs at the next tick", async () => {
  const db = testDb();
  db.insert(jobs).values({ name: "a", next_run: ms("2027-12-14 10:00"), last_run: null, last_error: null }).run(); // a clock once set ahead
  let runs = 0;
  await createScheduler(db, { a: { every: 5, run: async () => { runs++; } } }).tick(at("10:00"));
  expect(runs).toBe(1);
  expect(row(db, "a")!.next_run).toBe(ms("10:05"));
});

test("a daily job whose stored last_run is in the future still runs at the next tick", async () => {
  const db = testDb();
  db.insert(jobs).values({ name: "d", next_run: null, last_run: ms("2027-12-14 10:00"), last_error: null }).run();
  let runs = 0;
  await createScheduler(db, { d: { dailyAt: () => "07:00", run: async () => { runs++; } } }).tick(at("09:00"));
  expect(runs).toBe(1);
  expect(row(db, "d")!.last_run).toBe(ms("09:00"));
});

test("a job whose every or dailyAt throws gets last_error written and the others still run", async () => {
  const db = testDb();
  let sibling = 0;
  const s = createScheduler(db, {
    badEvery: { get every(): number { throw new Error("bad settings"); }, run: async () => {} },
    badDaily: { dailyAt: () => { throw new Error("bad time"); }, run: async () => {} },
    good: { every: 5, run: async () => { sibling++; } },
  });
  await s.tick(at("10:00"));
  expect(row(db, "badEvery")!.last_error).toBe("bad settings");
  expect(row(db, "badDaily")!.last_error).toBe("bad time");
  expect(sibling).toBe(1);
});

test("a daily job that answers false is not recorded as run, and is due again at the next tick", async () => {
  const db = testDb();
  let runs = 0, ready = false;
  const s = createScheduler(db, { d: { dailyAt: () => "07:00", run: async () => { runs++; return ready ? undefined : false; } } });
  await s.tick(at("07:00"));
  expect(row(db, "d")).toBeUndefined();
  await s.tick(at("07:01"));
  expect(runs).toBe(2);
  ready = true;
  await s.tick(at("07:02"));
  expect(row(db, "d")!.last_run).toBe(ms("07:02"));
  await s.tick(at("07:03"));
  expect(runs).toBe(3);
});

test("a run time cleared while the job runs stays cleared, so the job runs again at the next tick", async () => {
  const db = testDb();
  let runs = 0, clear = false;
  const s = createScheduler(db, { mail: { every: 5, run: async () => {
    runs++;
    if (clear) db.update(jobs).set({ next_run: null }).where(eq(jobs.name, "mail")).run(); // a secret saved meanwhile
  } } });
  await s.tick(at("10:00"));
  expect(row(db, "mail")!.next_run).toBe(ms("10:05"));
  clear = true;
  await s.tick(at("10:05"));
  expect(row(db, "mail")!.next_run).toBeNull();
  expect(row(db, "mail")!.last_run).toBe(ms("10:05"));
  clear = false;
  await s.tick(at("10:06"));
  expect(runs).toBe(3);
  expect(row(db, "mail")!.next_run).toBe(ms("10:11"));
});
