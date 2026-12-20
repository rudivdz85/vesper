import { eq } from "drizzle-orm";
import type { Db } from "./db/open";
import { jobs as table } from "./db/schema";

// every is minutes, dailyAt is "HH:mm". A run that answers false has not happened yet: it is not recorded, so it is due again next tick.
export interface Job { every?: number; dailyAt?: () => string; run: (now: Date) => Promise<void | false> }

export const todayAt = (now: Date, hhmm: string) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));

export function createScheduler(db: Db, jobs: Record<string, Job>): { tick(now: Date): Promise<void> } {
  const running = new Set<string>();

  function due(name: string, job: Job, now: Date): boolean {
    const row = db.select().from(table).where(eq(table.name, name)).get();
    if (job.dailyAt) {
      const slot = todayAt(now, job.dailyAt());
      const last = row?.last_run ?? 0;
      return now >= slot && (last < slot.getTime() || last > now.getTime()); // a last_run in the future is a clock gone wrong
    }
    if (job.every) {
      const next = row?.next_run;
      return next == null || now.getTime() >= next || next - now.getTime() > job.every * 60_000; // never wait longer than one interval
    }
    return false;
  }

  const message = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 200) || "error";

  const nextRun = (name: string) => db.select({ next: table.next_run }).from(table).where(eq(table.name, name)).get()?.next;

  // `before` is the next run time as the run began. If it was cleared during the run (a secret saved), it stays cleared.
  // shortcut: a clear while a job that was already due on a cleared time runs is not seen, upgrade if setup shows the wait.
  function record(name: string, job: Job, now: Date, error: string | null, before: number | null | undefined) {
    const cleared = before != null && nextRun(name) == null;
    // The next run counts from this tick, so a job overdue by hours runs once.
    const set = { last_run: now.getTime(), last_error: error, next_run: job.every && !cleared ? now.getTime() + job.every * 60_000 : null };
    db.insert(table).values({ name, ...set }).onConflictDoUpdate({ target: table.name, set }).run();
  }

  return {
    async tick(now) {
      for (const [name, job] of Object.entries(jobs)) {
        if (running.has(name)) continue;
        try {
          if (!due(name, job, now)) continue;
          running.add(name);
          const before = nextRun(name);
          let error: string | null = null, done = true;
          try { done = (await job.run(now)) !== false; } catch (e) { error = message(e); }
          if (done) record(name, job, now, error, before);
        } catch (e) {
          // Trouble before or after the run (a bad setting, the database): leave a trace, and never stop the other jobs.
          try {
            const last_error = message(e);
            db.insert(table).values({ name, last_error }).onConflictDoUpdate({ target: table.name, set: { last_error } }).run();
          } catch { /* nothing more can be done */ }
        } finally {
          running.delete(name);
        }
      }
    },
  };
}
