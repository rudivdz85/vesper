import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseMail, threadKey } from "./parse";

const D = new Date("2026-12-10T08:00:00Z");
const fb = { id: "mb1:1", date: D };
const load = (name: string) => readFileSync(fileURLToPath(new URL(`../../fixtures/mail/${name}.eml`, import.meta.url)));
const parse = (name: string, f = fb) => parseMail(load(name), f);
const hugeHtml = () => Buffer.from(`From: a@example.test\r\nSubject: Big\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body>${"<p>Lots of words in a paragraph.</p>".repeat(Math.ceil(5_000_000 / 35))}</body></html>`);

test("plain", async () =>
  expect(await parse("plain")).toMatchObject({
    fromAddress: "sam@example.test",
    fromName: "Sam Okafor",
    subject: "Load-in on Saturday",
    messageId: "load-in-1@example.test",
    text: expect.stringContaining("before 12:00"),
  }));

test("html-only gives readable text without tags", async () => {
  const t = (await parse("html-only")).text;
  expect(t).toContain("Quarterly numbers");
  expect(t).not.toContain("<");
  expect(t).not.toContain("alert");
  expect(t).not.toContain("color: red");
});

test("a reply shares its conversation", async () => {
  const reply = await parse("reply");
  expect(reply.references).toEqual(["load-in-1@example.test"]);
  expect(reply.inReplyTo).toBe("load-in-1@example.test");
  expect(threadKey(reply)).toBe(threadKey(await parse("plain")));
});

test("encoded subject is decoded", async () => expect((await parse("encoded-subject")).subject).toBe("Привет, планы"));

test("missing ids fall back", async () => {
  const p = await parse("no-ids", { id: "mb1:42", date: D });
  expect(p).toMatchObject({ messageId: "mb1:42", date: D, inReplyTo: null, references: [], fromName: "ana@example.test" });
  expect(threadKey(p)).toBe("mb1:42");
});

test("empty body", async () => {
  const p = await parse("empty");
  expect(p.text).toBe("");
  expect(p).toMatchObject({ messageId: "mb1:1", date: D });
});

test("attachments are names and types only", async () => expect((await parse("attachment")).attachments).toEqual([{ name: "quote.pdf", type: "application/pdf" }]));

test("text is capped at 20000 characters", async () => {
  const p = await parseMail(hugeHtml(), fb);
  expect(p.text.length).toBeLessThanOrEqual(20000);
});

test("garbage does not throw", async () => {
  const p = await parseMail(Buffer.from([0xff, 0x00, 0xfe]), fb);
  expect(p).toMatchObject({ messageId: "mb1:1", date: D });
});

const htmlMail = (html: string, extra = "") =>
  Buffer.from(`From: bank@example.test\r\nMessage-ID: <t1@example.test>\r\nSubject: Your details\r\n${extra}Content-Type: text/html; charset=utf-8\r\n\r\n${html}`);

test("table cells are kept apart, so a keyword is not glued to its value", async () => {
  const t = (await parseMail(htmlMail("<table><tr><td>Account number</td><td>62 8123 4567 8</td></tr><tr><td>Password</td><td>hunter2X!</td></tr><tr><td>Code<td>482913</table>"), fb)).text;
  expect(t).toContain("Account number 62 8123 4567 8");
  expect(t).toContain("Password hunter2X!");
  expect(t).toContain("Code 482913");
  expect(t).not.toContain("Passwordhunter2X!");
});

test("a plain text part is kept as it is when the mail also has a table", async () => {
  const mime = `MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nPlain words here.\r\n--b\r\nContent-Type: text/html\r\n\r\n<table><tr><td>Other</td><td>words</td></tr></table>\r\n--b--\r\n`;
  expect((await parseMail(Buffer.from(`From: a@example.test\r\nMessage-ID: <t2@example.test>\r\n${mime}`), fb)).text.trim()).toBe("Plain words here.");
});

// Fixes 2: an HTML body with attachments beside it.
const PNG = Buffer.from("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D6A4D20000000049454E44AE426082", "hex").toString("base64");
const multipart = (type: string, parts: string[]) =>
  Buffer.from(`From: billing@example.test\r\nMessage-ID: <m${parts.length}${type.length}@example.test>\r\nSubject: Invoice\r\nMIME-Version: 1.0\r\nContent-Type: ${type}; boundary=b\r\n\r\n${parts.map((p) => `--b\r\n${p}\r\n`).join("")}--b--\r\n`);
const htmlPart = '<p>Pay R500 by Friday or the service stops.</p><img src="cid:logo@example.test" alt="Example logo">';
const pdfPart = "Content-Type: application/pdf; name=invoice.pdf\r\nContent-Disposition: attachment; filename=invoice.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK";

test("an HTML-only mail with a PDF keeps its text", async () => {
  const p = await parseMail(multipart("multipart/mixed", [`Content-Type: text/html; charset=utf-8\r\n\r\n${htmlPart}`, pdfPart]), fb);
  expect(p.text).toContain("Pay R500 by Friday or the service stops.");
  expect(p.attachments).toEqual([{ name: "invoice.pdf", type: "application/pdf" }]);
});

test("an inline picture does not fill the text", async () => {
  const picture = `Content-Type: image/png\r\nContent-ID: <logo@example.test>\r\nContent-Disposition: inline; filename=logo.png\r\nContent-Transfer-Encoding: base64\r\n\r\n${PNG}`;
  const t = (await parseMail(multipart("multipart/related", [`Content-Type: text/html; charset=utf-8\r\n\r\n${htmlPart}`, picture]), fb)).text;
  expect(t).toContain("Pay R500 by Friday or the service stops.");
  expect(t).not.toContain("data:");
  expect(t).not.toContain(PNG.slice(0, 20));
  expect(t.length).toBeLessThan(200);
});

test("plain and HTML with an attachment keep the plain text", async () => {
  const alternative = "Content-Type: multipart/alternative; boundary=a\r\n\r\n--a\r\nContent-Type: text/plain\r\n\r\nPlain: pay R500 by Friday.\r\n--a\r\nContent-Type: text/html\r\n\r\n<p>HTML: pay R500 by Friday.</p>\r\n--a--";
  const t = (await parseMail(multipart("multipart/mixed", [alternative, pdfPart]), fb)).text;
  expect(t.trim()).toBe("Plain: pay R500 by Friday.");
});

const tagged = (subject: string, headers: string[] = []) =>
  Buffer.from([`From: offers@example.test`, `Subject: ${subject}`, ...headers, "Content-Type: text/plain", "", "Payment failed, act now."].join("\r\n"));

test("each server spam mark is read: X-Spam-Flag, X-Spam-Status, a subject tag, the $Junk flag", async () => {
  expect((await parseMail(tagged("Payment failed", ["X-Spam-Flag: yes"]), fb)).spam).toBe(true);
  expect((await parseMail(tagged("Payment failed", ["X-Spam-Status: Yes, score=7.4 required=5.0"]), fb)).spam).toBe(true);
  for (const tag of ["***SPAM***", "**spam**", "*Spam*", "[SPAM]", "{spam}", "(SPAM)", "***JUNK***", "**junk**", "*Junk*", "[junk]", "{JUNK}", "(Junk)"]) {
    expect({ tag, spam: (await parseMail(tagged(`  ${tag} Payment failed`), fb)).spam }).toEqual({ tag, spam: true });
  }
  expect((await parseMail(tagged("Payment failed"), fb, ["\\Seen", "$Junk"])).spam).toBe(true);
  expect((await parseMail(tagged("Payment failed"), fb, ["Junk"])).spam).toBe(true);
  expect((await parseMail(Buffer.from([0xff, 0x00, 0xfe]), fb, ["$Junk"])).spam).toBe(true); // unreadable, still marked by its flag
});

test("near misses are not spam marks", async () => {
  for (const subject of ["Spam report for March", "Re: [SPAM] Payment failed", "[SPAMMY] offers", "SPAM: Payment failed", "[Spam"]) {
    expect({ subject, spam: (await parseMail(tagged(subject), fb)).spam }).toEqual({ subject, spam: false });
  }
  expect((await parseMail(tagged("Payment failed", ["X-Spam-Flag: NO", "X-Spam-Status: No, score=0.2 required=5.0"]), fb, ["$NotJunk", "\\Seen"])).spam).toBe(false);
  expect((await parse("plain")).spam).toBe(false);
});

test("Reply-To, To and Cc are read and lowercased, To first", async () => {
  const p = await parseMail(Buffer.from([
    "From: Sam Okafor <sam@example.test>",
    "Reply-To: Bookings <Bookings@Example.test>",
    "To: Jo Mensah <JO@example.test>, info@harbour.example.test",
    "Cc: ops@harbour.example.test, jo@example.test",
    "Subject: Load-in", "Message-ID: <a1@example.test>", "", "Hello.",
  ].join("\r\n")), { id: "x", date: new Date() });
  expect(p.replyTo).toBe("bookings@example.test");
  expect(p.to).toEqual(["jo@example.test", "info@harbour.example.test", "ops@harbour.example.test"]);
});

test("no Reply-To and no recipients give null and []", async () => {
  const p = await parseMail(Buffer.from("From: sam@example.test\r\nSubject: x\r\n\r\nHi"), { id: "x", date: new Date() });
  expect(p.replyTo).toBeNull();
  expect(p.to).toEqual([]);
});

test("a repeated Cc header (two address objects) is flattened", async () => {
  const p = await parseMail(Buffer.from("From: sam@example.test\r\nTo: a@example.test\r\nCc: b@example.test\r\nCc: c@example.test\r\nSubject: x\r\n\r\nHi"), { id: "x", date: new Date() });
  expect(p.to).toEqual(["a@example.test", "b@example.test", "c@example.test"]);
});
