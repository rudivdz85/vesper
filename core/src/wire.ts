import { and, eq, gte, like } from "drizzle-orm";
import { collectMailbox, type OpenSession } from "./mail/collect";
import type { Db, MailboxRow } from "./db/open";
import { draftsRun } from "./drafts/job";
import { briefs, jobs, mailboxes, sources } from "./db/schema";
import type { Events } from "./events";
import { markFailed } from "./health";
import { maybeInterrupt } from "./interrupt";
import type { Model } from "./model/types";
import { runBrief } from "./brief";
import { runReview } from "./learning/review";
import { ymd } from "./rank";
import { purgeOldText } from "./retention";
import { createScheduler, todayAt, type Job } from "./scheduler";
import type { Secrets } from "./secrets";
import { getSettings } from "./settings";
import { sortPending } from "./sort";
import { syncTasks } from "./tasks/sync";
import type { TodoClient } from "./tasks/types";

export function wire(deps: {
  db: Db; model: Model; events: Events; secrets: Secrets; todo: TodoClient; open: OpenSession; now: () => Date; collectTimeoutMs?: number;
}): { tick(now: Date): Promise<void> } {
  const { db, model, events, secrets, open } = deps;
  const timeoutMs = deps.collectTimeoutMs ?? 120_000;

  // Mailboxes whose collect is still running after a timeout: not started again, so hung sessions never pile up.
  const pending = new Set<string>();

  async function collectOne(mailbox: MailboxRow, now: Date): Promise<void> {
    const sourceId = `mail:${mailbox.id}`;
    const secret = secrets.get(sourceId);
    if (secret === undefined) return markFailed(db, sourceId, "no secret", now);
    if (pending.has(mailbox.id)) return markFailed(db, sourceId, "timeout", now);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), timeoutMs); });
    const collect = collectMailbox(db, mailbox, secret, open, now); // never rejects
    pending.add(mailbox.id);
    const settled = () => { pending.delete(mailbox.id); };
    void collect.then(settled, settled);
    // shortcut: a hung open() is abandoned, not cancelled; the mailbox is skipped until it settles. Upgrade when open() takes an AbortSignal.
    const result = await Promise.race([collect, timeout]);
    clearTimeout(timer);
    if (result === "timeout") markFailed(db, sourceId, "timeout", now);
  }

  let mailRunning = false; // a slow mail job is skipped by the next tick, and the brief must not overtake it

  const mail: Job = {
    // A getter, so a changed setting applies at the next tick.
    get every() { return getSettings(db).mailFetchMinutes; },
    async run(now) {
      mailRunning = true;
      try {
        await Promise.allSettled(db.select().from(mailboxes).all().map((m) => collectOne(m, now)));
        const at = deps.now();
        const { sorted } = await sortPending(db, model, at);
        maybeInterrupt(db, sorted, at, events.emit);
      } finally {
        mailRunning = false;
        events.emit({ type: "view" });
      }
    },
  };

  const MIN = 60_000, GIVE_UP = 30 * MIN, RETRY = 5 * MIN, ASLEEP = 2 * MIN;
  // shortcut: the first try and the last model call live in memory, so a core restart starts the 30 minutes again; store them in jobs if restarts ever loop.
  const tries = new Map<string, { first: number; called: number; seen: number }>();

  // A brief returns false (not run yet, due again next tick) until it can be written well: an AI key and a mailbox exist,
  // the mail job is not running, a mailbox was read within mailFetchMinutes, and no model error in the last 5 minutes.
  // 30 minutes after its first try it runs with what there is. Time asleep never counts: ticks come every 30 seconds while
  // the Mac is awake, so a gap of more than 2 minutes since the last try starts the 30 minutes again.
  const brief = (kind: "morning" | "evening"): Job => ({
    dailyAt: () => getSettings(db)[kind === "morning" ? "morningBrief" : "eveningBrief"],
    async run(now) {
      // After a long sleep past the evening time only the evening brief runs.
      if (kind === "morning" && now >= todayAt(now, getSettings(db).eveningBrief)) return;
      if (secrets.get("anthropic") === undefined || !db.select({ id: mailboxes.id }).from(mailboxes).limit(1).get()) return false;
      const t = now.getTime(), key = `${kind} ${ymd(now)}`;
      const tried = tries.get(key) ?? { first: t, called: -Infinity, seen: t };
      if (t - tried.seen > ASLEEP) tried.first = t;
      tried.seen = Math.max(tried.seen, t);
      tries.set(key, tried);
      const last = t - tried.first >= GIVE_UP;
      if (!last) {
        const freshSince = t - getSettings(db).mailFetchMinutes * MIN;
        const fresh = db.select({ id: sources.id }).from(sources).where(and(like(sources.id, "mail:%"), gte(sources.last_ok_at, freshSince))).limit(1).get();
        if (mailRunning || !fresh || t - tried.called < RETRY) return false;
      }
      tried.called = t;
      // The real clock, read as the candidates are: mail sorted after this moment counts as fresh in the ranking.
      if (!(await runBrief(db, model, kind, deps.now(), events.emit, last, now))) {
        tried.seen = Math.max(tried.seen, deps.now().getTime()); // a slow call is not a sleep
        return false;
      }
      tries.delete(key);
      // Vesper drafts after each brief too (spec 5.4): a cleared next run makes the drafts job due, and it runs last in this tick.
      db.update(jobs).set({ next_run: null }).where(eq(jobs.name, "drafts")).run();
      events.emit({ type: "view" });
    },
  });

  return createScheduler(db, {
    mail,
    // The clock is read here, just before the request, as the action route stamps a Done with the same clock.
    tasks: { every: 5, async run() { if (await syncTasks(db, deps.todo, deps.now())) events.emit({ type: "view" }); } },
    "brief.morning": brief("morning"),
    "brief.evening": brief("evening"),
    retention: { dailyAt: () => "03:00", async run(now) { purgeOldText(db, now); } },
    // Last, so it runs right after each mail read in the same tick; never during one, and the mail job never waits on it.
    drafts: {
      get every() { return getSettings(db).mailFetchMinutes; },
      async run() {
        if (mailRunning) return false;
        const at = deps.now();
        if (await draftsRun({ db, model, now: deps.now }, at) > 0) events.emit({ type: "view" });
      },
    },
    // Sunday only, once that day's evening brief is stored; a day that is not Sunday is recorded as run at once.
    review: {
      dailyAt: () => getSettings(db).eveningBrief,
      async run(now) {
        if (now.getDay() !== 0) return;
        if (!db.select({ id: briefs.id }).from(briefs).where(and(eq(briefs.kind, "evening"), eq(briefs.for_date, ymd(now)))).get()) return false;
        if (await runReview(db, model, deps.now(), now)) events.emit({ type: "view" });
      },
    },
  });
}
