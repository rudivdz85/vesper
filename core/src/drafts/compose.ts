import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import MailComposer from "nodemailer/lib/mail-composer";
import type { Db } from "../db/open";
import { drafts, mailboxes, messages, sent_mail } from "../db/schema";
import { ownAddresses, signatureFor } from "./writing";

export function fromAddress(sentTo: string[] | null, own: Set<string>, mailboxAddress: string): string {
  return sentTo?.find((a) => own.has(a.toLowerCase())) ?? mailboxAddress;
}

const dateLine = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
// Stored ids are bare; a stand-in id has no "@" and is no real Message-ID.
const wrap = (ids: (string | null)[]) => ids.filter((id): id is string => !!id && id.includes("@")).map((id) => `<${id}>`);

export async function composeReply(db: Db, itemId: string, now: Date): Promise<Buffer | null> {
  const draft = db.select().from(drafts).where(eq(drafts.item_id, itemId)).get();
  if (!draft || draft.body === null) return null;
  const answered = db.select().from(messages)
    .where(and(eq(messages.item_id, itemId), eq(messages.message_id, draft.answers_message_id))).get();
  if (!answered) return null;
  const mailbox = db.select({ address: mailboxes.address }).from(mailboxes).where(eq(mailboxes.id, answered.mailbox_id)).get();
  if (!mailbox) return null;

  const from = fromAddress(answered.to_addresses, ownAddresses(db, answered.mailbox_id), mailbox.address);
  const sentRow = db.select({ name: sent_mail.from_name, address: sent_mail.from_address }).from(sent_mail)
    .where(eq(sent_mail.mailbox_id, answered.mailbox_id)).orderBy(desc(sent_mail.sent_at)).all()
    .find((r) => r.address.toLowerCase() === from.toLowerCase());
  const name = sentRow?.name && sentRow.name.toLowerCase() !== from.toLowerCase() ? sentRow.name : undefined;

  const subject = answered.subject.trim();
  const signature = signatureFor(db, answered.mailbox_id, from);
  let text = draft.body + (signature ? `\n\n${signature}` : "");
  if (answered.text !== null) {
    const who = answered.from_name || answered.from_address;
    text += `\n\nOn ${dateLine.format(answered.received_at)}, ${who} wrote:\n${answered.text.split(/\r?\n/).map((l) => `> ${l}`).join("\n")}`;
  }

  const [inReplyTo] = wrap([draft.answers_message_id]);
  // shortcut: the full References chain is not stored; store it if a mail app fails to thread Vesper's drafts.
  const references = wrap([answered.in_reply_to, draft.answers_message_id]);
  return new MailComposer({
    from: name ? { name, address: from } : from,
    to: answered.reply_to ?? answered.from_address,
    subject: subject === "" ? "Re:" : /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    inReplyTo,
    references: references.length ? references : undefined,
    messageId: `<${randomUUID()}@${from.split("@").pop()}>`,
    date: now,
    text,
  }).compile().build();
}
