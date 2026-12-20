import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/open";
import { items, mailboxes, messages, sent_mail, type MailboxRow } from "../db/schema";
import { markFailed, markOk } from "../health";
import { getSettings } from "../settings";
import { parseMail, threadKey, type ParsedMail } from "./parse";

export interface ImapSession {
  inbox(): Promise<{ uidValidity: number }>;
  /**
   * Uids of inbox mail that arrived on or after `since`, the newest `max` of them.
   * Called with `new Date(0)` and `max` 1 it must return the newest uid in the inbox, or `[]` for an empty
   * inbox: the first read places its cursor there.
   */
  recentUids(since: Date, max: number): Promise<number[]>;
  fetch(uids: number[] | { after: number }): AsyncIterable<{ uid: number; flags: string[]; source: Buffer }>;
  /** Current flags of these inbox uids. A uid missing from the map has left the inbox. */
  inboxFlags(uids: number[]): Promise<Map<number, string[]>>;
  /**
   * Messages of the folder marked \\Sent, with their sources. With no cursor, or one whose `uidValidity` differs, the
   * newest `max` sent since `since`; otherwise a batch of the uids above `after`. `uidNext` is the folder's next uid:
   * a first read places its cursor at `uidNext - 1`, so older mail is never read later. `null` when no folder is marked \\Sent.
   */
  sentMail(cursor: { uidValidity: number; after: number } | null, since: Date, max: number): Promise<{ uidValidity: number; uidNext: number; mail: { uid: number; source: Buffer }[] } | null>;
  /** In-Reply-To values of Sent messages since `since`, as bare ids (no angle brackets). Headers only. */
  sentReplyTargets(since: Date): Promise<Set<string>>;
  close(): Promise<void>;
}
export type OpenSession = (mailbox: MailboxRow, secret: string) => Promise<ImapSession>;

export const SENT_FIRST_MAX = 500;
const DAY = 86_400_000;
const UNKNOWN_UID = 0; // IMAP uids start at 1; 0 marks a uid lost to renumbering
const sha16 = (data: string | Buffer) => createHash("sha1").update(data).digest("hex").slice(0, 16);

export async function collectMailbox(db: Db, mailbox: MailboxRow, secret: string, open: OpenSession, now: Date): Promise<{ newItemIds: string[] }> {
  const sourceId = `mail:${mailbox.id}`;
  let session: ImapSession | undefined;
  let newItemIds: string[] = [];
  try {
    session = await open(mailbox, secret);
    newItemIds = await store(db, mailbox, session, now);
    // Mail stored above stays reported even if this check fails: the cursor has already moved past it.
    await markHandledElsewhere(db, session, mailbox, now);
    await storeSent(db, session, mailbox, now);
    markOk(db, sourceId, now);
  } catch (e) {
    const text = String(e instanceof Error ? e.message : e);
    markFailed(db, sourceId, secret ? text.replaceAll(secret, "[secret]") : text, now);
  } finally {
    try { await session?.close(); } catch { /* a failed close does not undo the read */ }
  }
  return { newItemIds };
}

// Fetches new mail and stores it in one transaction. Returns the ids of the items it created.
async function store(db: Db, mailbox: MailboxRow, s: ImapSession, now: Date): Promise<string[]> {
  const t = now.getTime();
  const sourceId = `mail:${mailbox.id}`;
  const own = mailbox.address.toLowerCase();
  const isOwn = (p: ParsedMail) => p.fromAddress === own;
  const { firstReadDays, firstReadMax } = getSettings(db);
  // Read the cursor from the database, so a caller holding an old row cannot cause a second first read.
  const stored = db.select().from(mailboxes).where(eq(mailboxes.id, mailbox.id)).get() ?? mailbox;

  const { uidValidity } = await s.inbox();
  const renumbered = stored.uid_validity !== null && stored.uid_validity !== uidValidity;
  // Only the read when the mailbox was added is pre-existing; mail first seen in a renumbering re-read is new.
  const pre = stored.cursor_uid === null ? 1 : 0;

  let cursor = 0;
  let wanted: number[] | { after: number };
  if (stored.cursor_uid === null || renumbered) {
    // Start after the newest uid in the whole inbox, so mail older than the window is never read as new later.
    // Asked before the window, so mail arriving between the two calls is in the window or after the cursor.
    const newest = await s.recentUids(new Date(0), 1);
    wanted = await s.recentUids(new Date(t - firstReadDays * DAY), firstReadMax);
    cursor = Math.max(0, ...wanted, ...newest);
  } else {
    cursor = stored.cursor_uid;
    wanted = { after: cursor };
  }

  const fetched: { uid: number; flags: string[]; p: ParsedMail }[] = [];
  if (!Array.isArray(wanted) || wanted.length > 0) {
    for await (const m of s.fetch(wanted)) {
      fetched.push({ uid: m.uid, flags: m.flags, p: await parseMail(m.source, { id: `${mailbox.id}:${sha16(m.source)}`, date: now }, m.flags) });
      cursor = Math.max(cursor, m.uid);
    }
  }
  // Others' mail first, oldest first: a conversation is started by its oldest message, and an own
  // message in the same batch then finds the conversation it belongs to.
  fetched.sort((a, b) => Number(isOwn(a.p)) - Number(isOwn(b.p)) || a.p.date.getTime() - b.p.date.getTime());

  const newItemIds: string[] = [];
  db.transaction((tx) => {
    // Removed while it was being read: nothing is written for it.
    if (!tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, mailbox.id)).get()) return;
    if (renumbered) tx.update(messages).set({ uid: UNKNOWN_UID }).where(eq(messages.mailbox_id, mailbox.id)).run();
    for (const { uid, flags, p } of fetched) {
      const known = tx.select({ id: messages.id, uid: messages.uid, item_id: messages.item_id }).from(messages)
        .where(and(eq(messages.mailbox_id, mailbox.id), eq(messages.message_id, p.messageId))).get();
      if (known) {
        tx.update(messages).set({ uid, flags }).where(eq(messages.id, known.id)).run();
        // Back in the inbox under a new uid (moved back, an undone archive): a conversation that left on its
        // own returns, keeping its sorting. One the owner marked done or later stays as it is.
        if (known.uid !== uid) {
          tx.update(items).set({ state: "open", state_changed_at: t })
            .where(and(eq(items.id, known.item_id), eq(items.state, "handled_elsewhere"))).run();
        }
        continue;
      }
      const itemId = `mail:${mailbox.id}:${sha16(threadKey(p))}`;
      const item = tx.select().from(items).where(eq(items.id, itemId)).get();

      const at = Math.min(p.date.getTime(), t); // a forged future date must not pin a mail as newest
      const subject = p.subject.slice(0, 500);
      const fromName = p.fromName.slice(0, 200);
      tx.insert(messages).values({
        item_id: itemId, mailbox_id: mailbox.id, uid, message_id: p.messageId, in_reply_to: p.inReplyTo,
        from_name: fromName, from_address: p.fromAddress, subject, received_at: at, text: p.text, attachments: p.attachments, flags, spam: p.spam ? 1 : 0,
        reply_to: p.replyTo, to_addresses: p.to,
      }).run();

      // Own mail with no conversation yet (a contact form, a note to self) starts an item like any other.
      // In an existing conversation it is the owner's reply: it never reopens or re-sorts it.
      const sender = { from_name: fromName, from_address: p.fromAddress, last_activity_at: at };
      if (!item) {
        tx.insert(items).values({ id: itemId, kind: "mail", source_id: sourceId, area: mailbox.area, title: subject, state: "open", pre_existing: pre, ...sender }).run();
        newItemIds.push(itemId);
        continue;
      }
      if (isOwn(p)) continue;
      tx.update(items).set({
        ...(at >= item.last_activity_at ? sender : {}),
        state: "open", state_changed_at: item.state === "open" ? item.state_changed_at : t, pre_existing: pre,
        sort_kind: null, urgency: null, summary: null, next_step: null, confidence: null, sorted_at: null, seen_at: null,
      }).where(eq(items.id, itemId)).run();
    }
    tx.update(mailboxes).set({ cursor_uid: cursor, uid_validity: uidValidity }).where(eq(mailboxes.id, mailbox.id)).run();
  });

  return newItemIds;
}

// An open conversation the owner dealt with in their own mail app leaves: every message with a known
// uid has left the inbox, or the newest message from someone else is \Answered or was replied to from Sent.
async function markHandledElsewhere(db: Db, s: ImapSession, mailbox: MailboxRow, now: Date) {
  const t = now.getTime();
  const sourceId = `mail:${mailbox.id}`;
  const own = mailbox.address.toLowerCase();
  // A pinned item ("This needed me") stays until the owner closes it in the panel.
  const open = db.select().from(items).where(and(eq(items.source_id, sourceId), eq(items.state, "open"), eq(items.pinned, 0))).all();
  if (open.length === 0) return;
  const byItem = Map.groupBy(
    db.select({ id: messages.id, item_id: messages.item_id, uid: messages.uid, message_id: messages.message_id, from_address: messages.from_address, received_at: messages.received_at, flags: messages.flags })
      .from(messages).where(eq(messages.mailbox_id, mailbox.id)).all(),
    (m) => m.item_id,
  );
  const mine = (itemId: string) => byItem.get(itemId) ?? [];
  const knownUids = open.flatMap((i) => mine(i.id).filter((m) => m.uid !== UNKNOWN_UID).map((m) => m.uid));
  const inbox = knownUids.length > 0 ? await s.inboxFlags(knownUids) : new Map<number, string[]>();
  // The earliest open conversation, but never more than 30 days back: the Sent search must stay bounded.
  const replied = await s.sentReplyTargets(new Date(Math.max(t - 30 * DAY, Math.min(...open.map((i) => i.last_activity_at)))));

  const handled = open.filter((i) => {
    const known = mine(i.id).filter((m) => m.uid !== UNKNOWN_UID);
    if (known.length > 0 && known.every((m) => !inbox.has(m.uid))) return true;
    const newest = mine(i.id).filter((m) => m.from_address !== own).sort((a, b) => b.received_at - a.received_at || b.id - a.id)[0];
    return !!newest && ((inbox.get(newest.uid) ?? newest.flags).includes("\\Answered") || replied.has(newest.message_id));
  });
  if (handled.length === 0) return;
  // Still open: the owner may have changed it in the panel while the mailbox was being asked.
  db.update(items).set({ state: "handled_elsewhere", state_changed_at: t })
    .where(and(inArray(items.id, handled.map((i) => i.id)), eq(items.state, "open"))).run();
}

// The Sent folder's mail, for learning how the owner writes. Written in one transaction with its cursor, so a failed read changes nothing.
async function storeSent(db: Db, s: ImapSession, mailbox: MailboxRow, now: Date) {
  const t = now.getTime();
  const stored = db.select().from(mailboxes).where(eq(mailboxes.id, mailbox.id)).get();
  if (!stored) return;
  const cursor = stored.sent_cursor_uid !== null && stored.sent_uid_validity !== null ? { uidValidity: stored.sent_uid_validity, after: stored.sent_cursor_uid } : null;
  const read = await s.sentMail(cursor, new Date(t - getSettings(db).retentionDays * DAY), SENT_FIRST_MAX);
  const parsed: { uid: number; p: ParsedMail }[] = [];
  for (const m of read?.mail ?? []) parsed.push({ uid: m.uid, p: await parseMail(m.source, { id: `${mailbox.id}:${sha16(m.source)}`, date: now }) });
  db.transaction((tx) => {
    if (!tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, mailbox.id)).get()) return;
    for (const { uid, p } of parsed) {
      tx.insert(sent_mail).values({
        mailbox_id: mailbox.id, uid, message_id: p.messageId, in_reply_to: p.inReplyTo, from_address: p.fromAddress, from_name: p.fromName.slice(0, 200),
        to_addresses: p.to, subject: p.subject.slice(0, 500), sent_at: Math.min(p.date.getTime(), t), text: p.text,
      }).onConflictDoNothing().run();
    }
    // No Sent folder: only the time moves. A first read, or one of another uid validity, places the cursor on the
    // newest uid in the folder: mail older than the window or past the newest 500 is skipped on purpose.
    const after = read && read.uidValidity === cursor?.uidValidity ? cursor.after : (read?.uidNext ?? 1) - 1;
    tx.update(mailboxes).set(read ? { sent_cursor_uid: Math.max(after, ...parsed.map((m) => m.uid)), sent_uid_validity: read.uidValidity, sent_read_at: t } : { sent_read_at: t })
      .where(eq(mailboxes.id, mailbox.id)).run();
  });
}
