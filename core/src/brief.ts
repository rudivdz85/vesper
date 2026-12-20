import { and, desc, eq, gt, gte, inArray, lt, lte, notExists, notInArray, type SQL } from "drizzle-orm";
import type { Db } from "./db/open";
import { briefs, calendar_events, corrections, items, messages } from "./db/schema";
import { acceptedRules } from "./learning/rules";
import { mask, maskMail } from "./mask";
import type { BriefOutput, Model } from "./model/types";
import { buildView, candidates, dayTime, hhmm, ymd } from "./rank";
import { getSettings, type Settings } from "./settings";
import { spamItems } from "./sort";

type Kind = "morning" | "evening";
const TOP = 30, NEEDS_YOU = 5;
const FAILED = "I could not write a summary this time.";

// The next of the two brief times strictly after now: today's or tomorrow's.
export function nextBriefAt(now: Date, s: Settings): Date {
  const times = [0, 1].flatMap((day) => [s.morningBrief, s.eveningBrief].map((t) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, Number(t.slice(0, 2)), Number(t.slice(3)))));
  return times.filter((t) => t > now).sort((a, b) => a.getTime() - b.getTime())[0]!;
}

// True once the brief is stored (or already was). A model error (the network, the service) stores nothing and returns
// false, so the caller can try again, unless this is the last try: then the fallback is stored, as for any other failure.
// `day` is the scheduler tick's time: a brief whose tick came before midnight is that day's brief, however late it runs.
export async function runBrief(
  db: Db, model: Model, kind: Kind, now: Date, emit: (e: { type: "brief"; kind: Kind }) => void, last = true, day = now,
): Promise<boolean> {
  const forDate = ymd(day), t = now.getTime();
  if (db.select().from(briefs).where(and(eq(briefs.kind, kind), eq(briefs.for_date, forDate))).get()) return true;

  db.update(items).set({ state: "open", state_changed_at: t, later_until: null })
    .where(and(eq(items.state, "later"), lte(items.later_until, t))).run();

  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const nextMidnight = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const dayAfter = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 2).getTime();
  const eventsWhere = (when: SQL | undefined) => db.select().from(calendar_events).where(when)
    .orderBy(calendar_events.starts_at, calendar_events.id).all()
    .map((e) => ({ title: mask(e.title), startsAt: e.all_day === 1 ? "all day" : hhmm(new Date(e.starts_at)), calendar: mask(e.calendar ?? "") }));
  const receivedAt = (itemId: string) => db.select({ at: messages.received_at }).from(messages).where(eq(messages.item_id, itemId))
    .orderBy(desc(messages.received_at)).limit(1).get()?.at;
  // Marked mail never reaches a model, not even one the owner brought back: the panel still shows it.
  const spam = new Set(spamItems(db).all().map((r) => r.id));
  const top = candidates(db, now).filter((c) => !spam.has(c.id)).slice(0, TOP);
  const result = await model.brief({
    kind,
    now: dayTime(day, now),
    priorities: mask(getSettings(db).priorities),
    rules: acceptedRules(db).map((r) => mask(r.rule)),
    candidates: top.map((c) => {
      const [title, line] = maskMail(c.title, c.line); // as one, so neither hides the other's keyword
      const at = c.kind === "mail" ? receivedAt(c.id) : undefined;
      return { itemId: c.id, kind: c.kind, area: mask(c.area), title, line, urgency: c.urgency, ...(at !== undefined && { receivedAt: dayTime(new Date(at)) }) };
    }),
    calendar: eventsWhere(and(lt(calendar_events.starts_at, nextMidnight), gt(calendar_events.ends_at, midnight))), // all that overlaps today
    // Only what starts tomorrow: tonight's late event keeps tonight's start time, so it stays today's.
    ...(kind === "evening" && { calendarTomorrow: eventsWhere(and(gte(calendar_events.starts_at, nextMidnight), lt(calendar_events.starts_at, dayAfter))) }),
    // Closed today, except what the owner closed with "This did not need me": that was dismissed, not done.
    doneToday: kind === "morning" ? [] : db.select({ title: items.title }).from(items)
      .where(and(inArray(items.state, ["done", "handled_elsewhere"]), gte(items.state_changed_at, midnight), notInArray(items.id, spamItems(db)),
        notExists(db.select().from(corrections).where(and(eq(corrections.item_id, items.id), eq(corrections.verdict, "not_needed"), gte(corrections.created_at, items.state_changed_at))))))
      .orderBy(items.state_changed_at, items.id).all().map((i) => mask(i.title)),
  });

  if (!result.ok && result.reason === "error" && !last) return false;

  let row: { summary: string; first_item_id: string | null; needs_you: BriefOutput["needsYou"] };
  if (result.ok) {
    // The answer is untrusted: only ids that were sent count.
    const known = new Set(top.map((c) => c.id));
    const asked = result.value.firstItemId;
    const first = asked !== null && known.has(asked) ? asked : top[0]?.id ?? null;
    const seen = new Set<string>();
    const needs = result.value.needsYou.filter((n) => {
      const keep = known.has(n.itemId) && n.itemId !== first && !seen.has(n.itemId);
      seen.add(n.itemId);
      return keep;
    }).slice(0, NEEDS_YOU);
    row = { summary: result.value.summary, first_item_id: first, needs_you: needs };
  } else {
    const view = buildView(db, now);
    row = { summary: FAILED, first_item_id: view.first?.id ?? null, needs_you: view.needsYou.map((i) => ({ itemId: i.id, line: i.line })) };
  }
  db.insert(briefs).values({ kind, for_date: forDate, created_at: t, ...row }).run();
  emit({ type: "brief", kind });
  return true;
}
