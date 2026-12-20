import { simpleParser } from "mailparser";

export interface ParsedMail { messageId: string; inReplyTo: string | null; references: string[]; fromName: string; fromAddress: string; subject: string; date: Date; text: string; attachments: { name: string; type: string }[]; spam: boolean; replyTo: string | null; to: string[] }

const TEXT_CAP = 20000;
const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

function failed(fallback: { id: string; date: Date }): ParsedMail {
  return { messageId: fallback.id, inReplyTo: null, references: [], fromName: "", fromAddress: "", subject: "", date: fallback.date, text: "", attachments: [], spam: false, replyTo: null, to: [] };
}

// The mail server's own spam tag at the start of a subject: the word inside stars or brackets, so "Spam report" is not one.
const SPAM_TAG = /^\s*(?:(\*{1,3})(?:spam|junk)\1|\[(?:spam|junk)\]|\{(?:spam|junk)\}|\((?:spam|junk)\))/i;
const header = (headers: Map<string, unknown>, name: string) => [headers.get(name) ?? []].flat().map((v) => String(v).trim());

// True when the mail server marked the mail as spam: by a header, a subject tag or an IMAP flag.
// shortcut: Microsoft's SCL header (X-MS-Exchange-Organization-SCL) is not read, upgrade if marked mail still arrives from a Microsoft mailbox.
export function markedSpam(headers: Map<string, unknown>, subject: string, flags: string[]): boolean {
  return header(headers, "x-spam-flag").some((v) => /^yes$/i.test(v)) || header(headers, "x-spam-status").some((v) => /^yes\b/i.test(v)) ||
    SPAM_TAG.test(subject) || flags.some((f) => /^\$?junk$/i.test(f));
}

// mailparser's HTML conversion runs table cells together ("Passwordhunter2X!"), which hides a keyword from mask(). When
// the text came from the HTML (the two differ only in whitespace), the HTML is converted again, through mailparser itself,
// with a space before each cell and a line break before each row. A mail whose only body is HTML beside attachments comes
// with no text at all; its HTML is converted the same way.
// shortcut: a mail with both a plain part and an HTML part outside an alternative keeps run-together cells, upgrade if such mail shows them.
async function cellsApart(html: string | false | undefined, text: string): Promise<string> {
  const empty = !text.trim();
  if (!html || (!empty && !/<t[dh][\s>]/i.test(html))) return text;
  const apart = html.replace(/<t[dh][\s>]/gi, " $&").replace(/<tr[\s>]/gi, "<br>$&");
  const again = (await simpleParser(`Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(apart).toString("base64")}`)).text ?? "";
  const squeeze = (s: string) => s.replace(/\s+/g, "");
  return empty || squeeze(again) === squeeze(text) ? again.trim() : text;
}

// To and Cc each come as one address object or an array of them. shortcut: a group's members are not read, upgrade if group mail matters.
const addresses = (...fields: unknown[]): string[] => [...new Set(
  (fields.flat().filter(Boolean) as { value: { address?: string }[] }[]).flatMap((o) => o.value.map((a) => (a.address ?? "").toLowerCase()).filter(Boolean)),
)];

// Async because mailparser has no synchronous parse; the promise never rejects.
export async function parseMail(source: Buffer, fallback: { id: string; date: Date }, flags: string[] = []): Promise<ParsedMail> {
  try {
    const p = await simpleParser(source, { skipImageLinks: true }); // an inline picture stays a cid: link, not a data: URL
    const from = p.from?.value[0];
    const address = (from?.address ?? "").toLowerCase();
    return {
      messageId: bare(p.messageId ?? "") || fallback.id,
      inReplyTo: bare(p.inReplyTo ?? "") || null,
      references: [p.references ?? []].flat().map(bare).filter(Boolean),
      fromName: from?.name || address,
      fromAddress: address,
      subject: p.subject ?? "",
      date: p.date && !Number.isNaN(p.date.getTime()) ? p.date : fallback.date,
      text: (await cellsApart(p.html, p.text ?? "")).slice(0, TEXT_CAP),
      // Names and types only: content is never kept.
      attachments: p.attachments.map((a) => ({ name: a.filename ?? "", type: a.contentType })),
      spam: markedSpam(p.headers, p.subject ?? "", flags),
      replyTo: addresses(p.replyTo)[0] ?? null,
      to: addresses(p.to, p.cc),
    };
  } catch {
    return { ...failed(fallback), spam: markedSpam(new Map(), "", flags) };
  }
}

export function threadKey(p: ParsedMail): string {
  return p.references[0] ?? p.inReplyTo ?? p.messageId;
}
