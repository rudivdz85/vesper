import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Db } from "../db/open";
import { mailboxes, sent_mail, type SentRow } from "../db/schema";
import { mask } from "../mask";

// shortcut: header patterns for English, Afrikaans and Outlook only; add others when drafts show quoted text.
function isHeader(lines: string[], i: number): boolean {
  const line = lines[i]!;
  const joined = `${line.trimEnd()} ${(lines[i + 1] ?? "").trim()}`;
  if (line.startsWith("On ")) return line.trimEnd().endsWith("wrote:") || joined.endsWith("wrote:");
  if (line.startsWith("Op ")) return line.trimEnd().endsWith("geskryf:") || joined.endsWith("geskryf:");
  if (/^-{2,}\s*original message\s*-{2,}\s*$/i.test(line)) return true;
  return line.startsWith("From: ") && lines.slice(i + 1, i + 5).some((l) => l.startsWith("Sent: ") || l.startsWith("Date: "));
}

export function ownWords(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((_, i) => isHeader(lines, i));
  return (cut < 0 ? lines : lines.slice(0, cut)).filter((l) => !l.startsWith(">")).join("\n").trimEnd();
}

// shortcut: any two shared closing lines count as a signature (a habitual "Thanks!\nBest" would too), upgrade if drafts show real text stripped.
export function sharedEnding(texts: string[]): string | null {
  if (texts.length < 2) return null;
  const all = texts.map((t) => t.split("\n").map((l) => l.trimEnd()));
  let k = 0;
  while (all.every((l) => l.length > k) && all.every((l) => l.at(-1 - k) === all[0]!.at(-1 - k))) k++;
  const run = all[0]!.slice(all[0]!.length - k);
  while (run[0] === "") run.shift();
  return run.filter(Boolean).length >= 2 ? run.join("\n") : null;
}

export function ownAddresses(db: Db, mailboxId: string): Set<string> {
  const own = db.select({ address: mailboxes.address }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).all().map((m) => m.address);
  const sent = db.selectDistinct({ from: sent_mail.from_address }).from(sent_mail).where(eq(sent_mail.mailbox_id, mailboxId)).all().map((r) => r.from);
  return new Set([...own, ...sent].map((a) => a.toLowerCase()));
}

// shortcut: reads every sent row, text included, and signatureFor calls it again per address, upgrade by limiting in SQL once a mailbox holds thousands of replies.
export function ownReplies(db: Db, mailboxId: string, opts: { from?: string; limit?: number } = {}): { row: SentRow; words: string }[] {
  const from = opts.from?.toLowerCase();
  const out: { row: SentRow; words: string }[] = [];
  const rows = db.select().from(sent_mail)
    .where(and(eq(sent_mail.mailbox_id, mailboxId), isNotNull(sent_mail.in_reply_to), isNotNull(sent_mail.text)))
    .orderBy(desc(sent_mail.sent_at)).all();
  for (const row of rows) {
    if (out.length >= (opts.limit ?? Infinity)) break;
    if (from && row.from_address.toLowerCase() !== from) continue;
    const words = ownWords(row.text!);
    if (words) out.push({ row, words });
  }
  return out;
}

export const signatureFor = (db: Db, mailboxId: string, from: string): string | null =>
  sharedEnding(ownReplies(db, mailboxId, { from, limit: 5 }).map((r) => r.words));

// Mask before cutting, so a cut can never split a number past the masker.
export const maskAndCut = (text: string): string => mask(text).slice(0, 1500);

export function examplesFor(db: Db, mailboxId: string, person: string | null): string[] {
  const replies = ownReplies(db, mailboxId);
  const who = person?.toLowerCase();
  const toThem = (r: { row: SentRow }) => !!who && r.row.to_addresses.some((a) => a.toLowerCase() === who);
  const ordered = [...replies.filter(toThem), ...replies.filter((r) => !toThem(r))];
  const signatures = new Map<string, string | null>();
  const out: string[] = [];
  for (const { row, words } of ordered) {
    if (out.length === 6) break;
    const key = row.from_address.toLowerCase();
    if (!signatures.has(key)) signatures.set(key, signatureFor(db, mailboxId, row.from_address));
    const sig = signatures.get(key);
    // sharedEnding compares trimmed lines, so strip against the same form ("-- " delimiters and padded lines).
    const clean = words.split("\n").map((l) => l.trimEnd()).join("\n");
    const example = maskAndCut((sig && clean.endsWith(sig) ? clean.slice(0, -sig.length) : clean).trim());
    if (example) out.push(example);
  }
  return out;
}
