import { eq, sql } from "drizzle-orm";
import type { Db } from "./db/open";
import { mailboxes, sources } from "./db/schema";
import { INSECURE, NO_CLIENT_ID, NO_HOST, NO_PASSWORD, OTHER, REFUSED, SIGN_IN_AGAIN, SLOW, UNREACHABLE } from "./mail/imap";

const MIN = 60_000;
const FIXED: Record<string, string> = { todohd: "TodoHD", calendar: "calendar", ai: "AI" };

// Null for a mail source whose mailbox is gone.
function label(db: Db, sourceId: string): string | null {
  if (!sourceId.startsWith("mail:")) return FIXED[sourceId] ?? sourceId;
  return db.select({ label: mailboxes.label }).from(mailboxes).where(eq(mailboxes.id, sourceId.slice(5))).get()?.label ?? null;
}

// Both refresh the label, so a renamed mailbox reads right in the next alert. Neither marks a removed mailbox:
// a collect that ends after the removal must not bring its source row back.
export function markOk(db: Db, sourceId: string, now: Date): void {
  const name = label(db, sourceId);
  if (name === null) return;
  const set = { label: name, last_ok_at: now.getTime(), failing_since: null, last_error: null };
  db.insert(sources).values({ id: sourceId, ...set }).onConflictDoUpdate({ target: sources.id, set }).run();
}

export function markFailed(db: Db, sourceId: string, error: string, now: Date): void {
  const name = label(db, sourceId);
  if (name === null) return;
  const at = now.getTime();
  const set = { label: name, last_error: error.slice(0, 200) };
  db.insert(sources).values({ id: sourceId, ...set, failing_since: at })
    .onConflictDoUpdate({ target: sources.id, set: { ...set, failing_since: sql`coalesce(${sources.failing_since}, ${at})` } }).run();
}

const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5); // local time

// The sentence a mailbox alert ends with. "Sign in again." only when the server or provider refused the sign-in or no
// secret is held; the collector's own words ("timeout", "no secret") and anything unknown never show.
const SIGN_IN = [REFUSED, SIGN_IN_AGAIN, NO_PASSWORD, "no secret"];
const SAID = [UNREACHABLE, INSECURE, SLOW, NO_HOST, NO_CLIENT_ID];
const mailReason = (error: string | null) =>
  error !== null && SIGN_IN.includes(error) ? "Sign in again." : error === "timeout" ? SLOW : error !== null && SAID.includes(error) ? error : OTHER;
// The status codes of a key that does not work or an account that cannot pay.
// The key or the account: 401 key, 402 billing or used-up credit, 403 permission, spend_limit the tier's monthly cap.
const KEY_REFUSED = ["401", "402", "403", "spend_limit"];
// A 400 is a spend limit set on the account or used-up credit, or a fault in the request Vesper built: it blames neither the key
// nor says mail is not sorted, since only the brief may be failing.
const REQUEST_REFUSED = "Anthropic refused my request. Check that your Anthropic account has credit and is under its spend limit. If it is, the fault is in Vesper.";

type Row = typeof sources.$inferSelect;

export function alerts(db: Db, now: Date): string[] {
  const t = now.getTime();
  const rows = db.select().from(sources).all().sort((a, b) => a.label.localeCompare(b.label));
  const late = (r: Row) => r.failing_since !== null && t - r.failing_since > 30 * MIN;
  // A source never read alerts on its first failure, without a time; one read before waits 30 minutes.
  const failed = (r: Row, what: string, reason: string) =>
    r.failing_since === null ? [] : r.last_ok_at === null ? [`I have not been able to read ${what}. ${reason}`]
      : late(r) ? [`I have not been able to read ${what} since ${hhmm(r.failing_since)}. ${reason}`] : [];
  const todohd = rows.find((r) => r.id === "todohd");
  const ai = rows.find((r) => r.id === "ai");
  const calendar = rows.find((r) => r.id === "calendar")?.last_ok_at;
  return [
    ...rows.filter((r) => r.id.startsWith("mail:")).flatMap((r) => failed(r, `the ${r.label} mailbox`, mailReason(r.last_error))),
    ...(todohd ? failed(todohd, "TodoHD", todohd.last_error ?? "") : []),
    ...(ai?.failing_since != null && ai.last_error === "400" ? [REQUEST_REFUSED]
      : ai?.failing_since != null && KEY_REFUSED.includes(ai.last_error ?? "")
      ? ["Anthropic refused my AI key. Check the key and your Anthropic account. New mail is not being sorted."]
      : ai && late(ai) ? [`I have not been able to reach the AI since ${hhmm(ai.failing_since!)}. New mail is not being sorted.`] : []),
    ...(calendar != null && t - calendar > 60 * MIN ? [`I have not received the calendar since ${hhmm(calendar)}.`] : []),
  ];
}
