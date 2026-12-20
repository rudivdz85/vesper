import { and, asc, desc, eq, gt, gte, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "./db/open";
import { briefs, calendar_events, items, mailboxes, sender_rules, sources, type ItemRow } from "./db/schema";
import { readyDrafts } from "./drafts/draft";
import { alerts as sourceAlerts } from "./health";
import { overCap } from "./model/spend";
import type { Urgency } from "./model/types";
import { getSettings } from "./settings";
import { reviewView, type ReviewDto } from "./learning/view";
import { isUnsorted, spamItems } from "./sort";
import type { TodoTask } from "./tasks/types";

export interface ItemDto { id: string; kind: "mail" | "task"; area: string; title: string; from: string | null; fromAddress: string | null; line: string; urgency: Urgency | null; unsorted: boolean; draftReady?: true }
export interface ViewDto {
  now: string; alerts: string[]; summary: string | null; first: ItemDto | null;
  today: { title: string; startsAt: string; calendar: string; allDay: boolean }[];
  needsYou: ItemDto[]; handledCount: number; canWaitCount: number;
  sources: { id: string; label: string; lastOkAt: string | null; failing: boolean }[];
  iconState: "idle" | "needs_you" | "source_failing";
  review: ReviewDto | null;
}

const HOUR = 3_600_000, DAY = 24 * HOUR;
const BRIEF_HOLDS = 12 * HOUR;
const NEEDS_YOU = 5;
const OLDER_PAGE = 100;
const SETUP = "Setup is not finished, so I will not interrupt you. Finish it in Settings.";
const NO_CALENDAR = "I have not received your calendar. Allow Vesper under Calendars in System Settings, Privacy & Security.";

interface Ctx { now: number; today: string; inTwoDays: string; alwaysShow: Set<string>; areas: string[]; spam: Set<string> }

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; // local date
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
// The one form every model is given a date in: "Monday 2026-12-14 07:00", local. A late brief keeps its tick's day with the real time.
export const dayTime = (day: Date, time = day) => `${day.toLocaleDateString("en-US", { weekday: "long" })} ${ymd(day)} ${hhmm(time)}`;
const taskOf = (item: ItemRow) => item.task_json as TodoTask | null;

function isCandidate(item: ItemRow, c: Ctx): boolean {
  if (item.pinned === 1) return true;
  if (c.spam.has(item.id)) return false; // a spam mark outranks the sender rule: senders are forged
  if (item.kind === "mail") {
    return isUnsorted(item) || item.sort_kind === "needs_reply" || item.sort_kind === "needs_action" || c.alwaysShow.has((item.from_address ?? "").toLowerCase());
  }
  const t = taskOf(item);
  if (!t || t.blocked || (t.snoozedUntil !== null && Date.parse(t.snoozedUntil) > c.now)) return false;
  return (t.due !== null && t.due.date <= c.today) || (t.deadline !== null && t.deadline <= c.inTwoDays);
}

// The weights. Each step is larger than everything the steps below it can add, which guarantees:
// - mail urgency: now > today > this_week > whenever (steps of 100); unsorted mail with no urgency ranks as today, so it is shown
// - an always_show sender (+30) outranks another sender at equal urgency, whatever the kind
// - a reply (+20) outranks an action (+10) at equal urgency
// - a task with a deadline today or passed (350) outranks one with a do-date today or passed (300), which outranks
//   one whose deadline is within two days (250); a "now" mail (400) still outranks every task
// - a task's priority adds P1 +30, P2 +20, P3 +10, P4 0, less than the 50 between deadline and do-date
// - area order from settings.areas adds at most 9, below every other step; an area not in the list adds 0
const URGENCY: Record<Urgency, number> = { now: 400, today: 300, this_week: 200, whenever: 100 };
const KIND: Record<string, number> = { needs_reply: 20, needs_action: 10 };

function score(item: ItemRow, c: Ctx): number {
  const i = c.areas.indexOf(item.area ?? "");
  const area = i < 0 ? 0 : (9 * (c.areas.length - i)) / c.areas.length;
  if (item.kind === "mail") {
    const sender = c.alwaysShow.has((item.from_address ?? "").toLowerCase()) ? 30 : 0;
    return (URGENCY[item.urgency as Urgency] ?? URGENCY.today) + sender + (KIND[item.sort_kind ?? ""] ?? 0) + area;
  }
  const t = taskOf(item);
  if (!t) return area;
  const deadline = t.deadline === null ? 0 : t.deadline <= c.today ? 350 : t.deadline <= c.inTwoDays ? 250 : 0;
  const due = t.due !== null && t.due.date <= c.today ? 300 : 0;
  return Math.max(deadline, due) + (4 - t.priority) * 10 + area;
}

// Everything the panel is built from, read once.
export const alwaysShowOf = (db: Db) => new Set(db.select().from(sender_rules).where(eq(sender_rules.rule, "always_show")).all().map((r) => r.address.toLowerCase()));
const shownAlways = (item: ItemRow, c: Ctx) => c.alwaysShow.has((item.from_address ?? "").toLowerCase());

function state(db: Db, now: Date) {
  const t = now.getTime();
  const c: Ctx = {
    now: t, today: ymd(now), inTwoDays: ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2)),
    alwaysShow: alwaysShowOf(db), areas: getSettings(db).areas, spam: new Set(spamItems(db).all().map((r) => r.id)),
  };
  // shortcut: reads every open item on each call; move the candidate rules into SQL if open items reach tens of thousands
  const open = db.select().from(items).where(eq(items.state, "open")).all();
  const pool = new Map(open.filter((i) => isCandidate(i, c)).map((i) => [i.id, i]));
  const byScore = [...pool.values()].sort((a, b) => score(b, c) - score(a, c) || b.last_activity_at - a.last_activity_at || a.id.localeCompare(b.id));

  const brief = db.select().from(briefs).orderBy(desc(briefs.created_at), desc(briefs.id)).limit(1).get();
  const holds = brief !== undefined && t - brief.created_at < BRIEF_HOLDS;
  // Fresh: sorted after the brief was written, so the brief never saw it (its own date can be older).
  const fresh = byScore.filter((i) => i.kind === "mail" && i.urgency === "now" && (i.sorted_at ?? -Infinity) > (brief?.created_at ?? -Infinity));
  const picks = holds ? [brief.first_item_id, ...brief.needs_you.map((n) => n.itemId)].flatMap((id) => (id !== null && pool.has(id) ? [pool.get(id)!] : [])) : [];
  const ranked = [...new Set([...fresh, ...picks, ...byScore])];

  const [first = null, ...rest] = ranked;
  const needsYou = rest.filter((i) => i.kind === "task" || i.pinned === 1 || isUnsorted(i) || shownAlways(i, c) || i.urgency === "now" || i.urgency === "today").slice(0, NEEDS_YOU);
  const canWait = rest.filter((i) => !needsYou.includes(i));

  const closed = db.select().from(items).where(and(inArray(items.state, ["done", "handled_elsewhere"]), gte(items.state_changed_at, t - DAY))).all();
  // Information and noise count for 24 hours after sorting, like closed items; older ones load on request (olderHandled).
  const handled = [...open.filter((i) => i.kind === "mail" && (i.sort_kind === "info" || i.sort_kind === "noise") && !pool.has(i.id) && (i.sorted_at ?? 0) >= t - DAY), ...closed]
    .sort((a, b) => b.last_activity_at - a.last_activity_at);

  return { ranked, first, needsYou, canWait, handled, summary: holds ? brief.summary : null };
}

export const NO_SUBJECT = "(No subject)";

export function dto(item: ItemRow): ItemDto {
  const mail = item.kind === "mail";
  const title = item.title.trim() ? item.title : NO_SUBJECT; // shown only: the stored title stays as it came
  const t = taskOf(item);
  const taskLine = t?.due ? `${t.project} · ${t.due.date}${t.due.time ? ` ${t.due.time}` : ""}` : t?.project ?? "";
  return {
    id: item.id, kind: item.kind, area: item.area ?? "", title,
    from: mail ? item.from_name || item.from_address : null,
    fromAddress: mail ? item.from_address : null,
    line: mail ? item.summary || title : taskLine,
    urgency: mail ? (item.urgency as Urgency | null) : null,
    unsorted: isUnsorted(item),
  };
}

// Handled items past their 24 hours, newest first, 100 per page, so nothing is out of reach and no answer holds the whole history.
export function olderHandled(db: Db, now: Date, offset: number): { items: ItemDto[]; more: boolean } {
  const before = now.getTime() - DAY;
  const always = [...alwaysShowOf(db)];
  const rows = db.select().from(items).where(or(
    // Information and noise that is not a candidate: pinned, unsure and always-shown mail is shown elsewhere, unless marked as spam.
    and(eq(items.state, "open"), eq(items.kind, "mail"), inArray(items.sort_kind, ["info", "noise"]), lt(items.sorted_at, before), eq(items.pinned, 0),
      gte(items.confidence, 0.6), or(notInArray(sql`lower(coalesce(${items.from_address}, ''))`, always), inArray(items.id, spamItems(db)))),
    and(inArray(items.state, ["done", "handled_elsewhere"]), lt(items.state_changed_at, before)),
  )).orderBy(desc(items.last_activity_at), asc(items.id)).limit(OLDER_PAGE + 1).offset(offset).all();
  return { items: rows.slice(0, OLDER_PAGE).map(dto), more: rows.length > OLDER_PAGE };
}

export function candidates(db: Db, now: Date): ItemDto[] {
  return state(db, now).ranked.map(dto);
}

// Absent, not false, when there is no ready draft.
const withDraft = (ready: Set<string>) => (d: ItemDto): ItemDto => (ready.has(d.id) ? { ...d, draftReady: true } : d);

export function bucket(db: Db, name: "handled" | "can_wait", now: Date): ItemDto[] {
  const s = state(db, now);
  if (name === "handled") return s.handled.map(dto);
  return s.canWait.map(dto).map(withDraft(readyDrafts(db, s.canWait.map((i) => i.id))));
}

const sourceOrder = (id: string) => (id.startsWith("mail:") ? 0 : id === "todohd" ? 1 : 2);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function buildView(db: Db, now: Date, opts: { hasAiKey: boolean } = { hasAiKey: true }): ViewDto {
  const s = state(db, now);
  const ready = readyDrafts(db, [...(s.first ? [s.first.id] : []), ...s.needsYou.map((i) => i.id)]);
  const health = sourceAlerts(db, now);
  const { setupCompletedAt, spendCapZar } = getSettings(db);
  const calendarSeen = db.select({ id: sources.id }).from(sources).where(eq(sources.id, "calendar")).get() !== undefined;
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return {
    now: now.toISOString(),
    alerts: [
      ...health,
      ...(db.select({ id: mailboxes.id }).from(mailboxes).limit(1).get() ? [] : ["No mailboxes yet. Add one in Settings."]),
      ...(opts.hasAiKey ? [] : ["I have no AI key. Add one in Settings."]),
      // Neither changes the icon: both are the owner's own steps, not a source failing.
      ...(setupCompletedAt === null ? [SETUP] : calendarSeen ? [] : [NO_CALENDAR]),
      ...(overCap(db, now) ? [`I have reached this month's AI spend limit of R${spendCapZar}, so I have stopped sorting and summarising. I am still collecting.`] : []),
    ],
    summary: s.summary,
    first: s.first && withDraft(ready)(dto(s.first)),
    today: db.select().from(calendar_events).where(and(lt(calendar_events.starts_at, dayEnd), gt(calendar_events.ends_at, dayStart)))
      .orderBy(calendar_events.starts_at, calendar_events.id).all()
      .map((e) => ({ title: e.title, startsAt: new Date(e.starts_at).toISOString(), calendar: e.calendar ?? "", allDay: e.all_day === 1 })),
    needsYou: s.needsYou.map(dto).map(withDraft(ready)),
    handledCount: s.handled.length,
    canWaitCount: s.canWait.length,
    // The AI's row only feeds the alerts: it is not a source the owner reads from.
    sources: db.select().from(sources).all().filter((r) => r.id !== "ai").sort((a, b) => sourceOrder(a.id) - sourceOrder(b.id) || a.label.localeCompare(b.label))
      .map((r) => ({ id: r.id, label: r.label, lastOkAt: iso(r.last_ok_at), failing: r.failing_since !== null })),
    iconState: health.length > 0 ? "source_failing" : s.ranked.some((i) => i.urgency === "now" && i.seen_at === null) ? "needs_you" : "idle",
    review: reviewView(db, now),
  };
}
