import { and, asc, desc, eq, exists, gte, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import type { Db } from "../db/open";
import { calendar_events, items, messages } from "../db/schema";
import { maskMail } from "../mask";
import { spamItems } from "../sort";
import type { TodoTask } from "../tasks/types";

export type LocalToolName = "search_mail" | "read_mail" | "calendar" | "tasks";
// run gives a JSON string for maskJson. Mail text is already masked with its subject (a keyword may be only in the
// subject), and masked before it is cut, so a cut cannot leave half a number unmasked.
export interface LocalTool { name: LocalToolName; description: string; input_schema: Record<string, unknown>; run(input: unknown): string }

const FOUND = 10, EXCERPT = 300, READ_CAP = 8000;
const date = z.iso.date();
const NOTE = "Only the next seven days are known.";

// Local time with its offset, e.g. 2026-12-14T09:00:00+02:00. The process runs in the owner's zone.
export function localIso(ms: number): string {
  const d = new Date(ms), p = (n: number) => String(Math.trunc(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${off < 0 ? "-" : "+"}${p(a / 60)}:${p(a % 60)}`;
}
// The start of a local day, and of the day after it.
const dayStart = (ymd: string, plus = 0) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y!, m! - 1, d! + plus).getTime(); };
const range = (col: SQLiteColumn, from?: string, to?: string): SQL[] => [...(from ? [gte(col, dayStart(from))] : []), ...(to ? [lt(col, dayStart(to, 1))] : [])];

// shortcut: LIKE scans every row, move to SQLite FTS5 if search gets slow.
const like = (col: SQLiteColumn, s: string) => sql`${col} like ${`%${s.replace(/[\\%_]/g, "\\$&")}%`} escape '\\'`;

const Search = z.strictObject({ text: z.string().min(1).optional(), from: z.string().min(1).optional(), since: date.optional(), until: date.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Give at least one of text, from, since or until.");
const Read = z.strictObject({ itemId: z.string().min(1) });
const Calendar = z.strictObject({ from: date.optional(), to: date.optional() });
const Tasks = z.strictObject({});

const fail = (e: z.ZodError) => JSON.stringify({ error: e.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ") });
// Checks the input, then runs `body`. A bad input is an answer the model can read and correct, not an exception.
const checked = <T>(schema: z.ZodType<T>, body: (v: T) => unknown) => (input: unknown): string => {
  const r = schema.safeParse(input);
  return r.success ? JSON.stringify(body(r.data)) : fail(r.error);
};

const dateProp = (what: string) => ({ type: "string", format: "date", description: what });
const object = (properties: Record<string, unknown>) => ({ type: "object", properties, additionalProperties: false });

export function localTools(db: Db, _now: () => Date): LocalTool[] {
  const from = (name: string | null, address: string | null) => name || address || "";
  const newest = (id: string) => db.select().from(messages).where(eq(messages.item_id, id)).orderBy(desc(messages.received_at), desc(messages.id));

  return [
    {
      name: "search_mail",
      description: `Search the owner's mail conversations in Vesper's local store. Give at least one of text, from, since or until. Text matches the subject, summary, sender and message text, ignoring case. Dates are local days, matched on the last activity. Returns at most ${FOUND} conversations, newest first, each with a short excerpt. Mail marked as spam is never found. Use read_mail for a whole conversation.`,
      input_schema: object({
        text: { type: "string", minLength: 1, description: "Words to find" },
        from: { type: "string", minLength: 1, description: "Part of a sender name or address" },
        since: dateProp("First day, YYYY-MM-DD"),
        until: dateProp("Last day, YYYY-MM-DD"),
      }),
      run: checked(Search, (v) => {
        const sender = (p: string) => or(like(items.from_name, p), like(items.from_address, p),
          exists(db.select({ x: sql`1` }).from(messages).where(and(eq(messages.item_id, items.id), eq(messages.spam, 0), or(like(messages.from_name, p), like(messages.from_address, p))))))!;
        const where = and(
          eq(items.kind, "mail"),
          notInArray(items.id, spamItems(db)),
          ...range(items.last_activity_at, v.since, v.until),
          v.from ? sender(v.from) : undefined,
          v.text ? or(like(items.title, v.text), like(items.summary, v.text), sender(v.text),
            exists(db.select({ x: sql`1` }).from(messages).where(and(eq(messages.item_id, items.id), eq(messages.spam, 0), like(messages.text, v.text))))) : undefined,
        );
        const found = db.select().from(items).where(where).orderBy(desc(items.last_activity_at), desc(items.id)).limit(FOUND).all();
        return {
          conversations: found.map((i) => {
            const m = newest(i.id).get();
            const subject = maskMail(i.title, m?.text ?? "")[0]; // as one, so neither hides the other's keyword
            return {
              itemId: i.id, area: i.area ?? "", from: from(i.from_name, i.from_address), subject, lastActivity: localIso(i.last_activity_at),
              summary: i.summary ?? "", state: i.state, excerpt: maskMail(m?.subject ?? i.title, m?.text ?? "")[1].slice(0, EXCERPT),
            };
          }),
        };
      }),
    },
    {
      name: "read_mail",
      description: `Read one mail conversation by its itemId from search_mail. Returns its messages newest first. The text is cut at ${READ_CAP} characters in all, and attachments are listed as name (type).`,
      input_schema: object({ itemId: { type: "string", description: "The itemId of a conversation" } }),
      run: checked(Read, ({ itemId }) => {
        const item = db.select().from(items).where(and(eq(items.id, itemId), eq(items.kind, "mail"))).get();
        if (!item) return { error: "No such mail." };
        let left = READ_CAP;
        const out: { from: string; receivedAt: string; text: string }[] = [];
        const rows = newest(itemId).all();
        for (const m of rows) {
          if (left <= 0) break;
          const text = maskMail(m.subject, m.text ?? "")[1].slice(0, left);
          left -= text.length;
          const files = (m.attachments as { name: string; type: string }[]).map((a) => `${a.name} (${a.type})`);
          out.push({ from: from(m.from_name, m.from_address), receivedAt: localIso(m.received_at), text: [text, ...files].filter(Boolean).join("\n") });
        }
        return { itemId, subject: maskMail(item.title, rows[0]?.text ?? "")[0], messages: out };
      }),
    },
    {
      name: "calendar",
      description: "List the owner's stored calendar events, ordered by start. Give from and/or to (local days, YYYY-MM-DD, both included) to narrow them. Only the next seven days are known.",
      input_schema: object({ from: dateProp("First day, YYYY-MM-DD"), to: dateProp("Last day, YYYY-MM-DD") }),
      run: checked(Calendar, (v) => ({
        events: db.select().from(calendar_events).where(and(...range(calendar_events.starts_at, v.from, v.to))).orderBy(asc(calendar_events.starts_at), asc(calendar_events.id)).all()
          .map((e) => ({ title: e.title, startsAt: localIso(e.starts_at), endsAt: localIso(e.ends_at), calendar: e.calendar ?? "", allDay: e.all_day === 1 })),
        note: NOTE,
      })),
    },
    {
      name: "tasks",
      description: "List the owner's open TodoHD tasks with project, priority (1 is the highest, 4 the lowest), due, deadline and whether blocked. Takes no input.",
      input_schema: object({}),
      run: checked(Tasks, () => ({
        tasks: db.select().from(items).where(and(eq(items.kind, "task"), eq(items.state, "open"))).orderBy(asc(items.title), asc(items.id)).all().map((i) => {
          const t = i.task_json as TodoTask | null;
          return { title: i.title, project: t?.project ?? "", priority: t?.priority ?? null, due: t?.due ? (t.due.time ? `${t.due.date} ${t.due.time}` : t.due.date) : null, deadline: t?.deadline ?? null, blocked: t?.blocked ?? false };
        }),
      })),
    },
  ];
}
