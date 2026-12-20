import { expect, test } from "bun:test";
import { ImapFlow, type FetchMessageObject, type ImapFlowOptions, type ListResponse, type MailboxObject, type MessageLimitEvent } from "imapflow";
import { eq } from "drizzle-orm";
import { items, mailboxes, sources, type MailboxRow } from "../db/schema";
import { testDb } from "../db/testing";
import { collectMailbox } from "./collect";
import { imapOpener, openImapSession, uidSets, type ImapClient, type SignIn } from "./imap";

const DAY = 86_400_000;
const SECRET = "hunter2-app-password";
const HOST = "imap.example.test";
const SERVER_TEXT = "NO [AUTHENTICATIONFAILED] Invalid credentials for jo@example.test (Failure)";
let tokens = 0;
// A token endpoint that grants a fresh made-up access token, and records what it was sent.
function tokenEndpoint(status = 200) {
  const sent: { url: string; body: URLSearchParams }[] = [];
  const fetch = (async (url: string | URL, init: RequestInit) => {
    sent.push({ url: String(url), body: new URLSearchParams(String(init.body)) });
    return new Response(JSON.stringify({ access_token: `made-up-access-${++tokens}`, token_type: "Bearer", expires_in: 3600 }), { status });
  }) as unknown as typeof globalThis.fetch;
  const signIn: SignIn = { clientId: (kind) => `cid-${kind}`, googleClientSecret: () => "made-up-client-secret", fetch, now: () => new Date() };
  return { sent, signIn };
}

const box = (o: Partial<MailboxRow> = {}): MailboxRow => ({
  id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password",
  host: HOST, port: 993, added_at: 0, cursor_uid: null, uid_validity: null, sent_cursor_uid: null, sent_uid_validity: null, sent_read_at: null, ...o,
});

function mail(id: string, o: { inReplyTo?: string; date?: Date } = {}) {
  return Buffer.from([
    "From: Sam Okafor <sam@example.test>", "To: Jo Mensah <jo@example.test>", "Subject: Hello",
    `Date: ${(o.date ?? new Date()).toUTCString()}`, `Message-ID: <${id}>`,
    ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`] : []), "", "Body text.",
  ].join("\r\n"));
}

type Msg = { uid: number; date: Date; flags?: string[]; source: Buffer };
const folder = (path: string, specialUse?: string): ListResponse => ({
  path, pathAsListed: path, name: path, delimiter: "/", parent: [], parentPath: "", flags: new Set(), listed: true, subscribed: true,
  ...(specialUse ? { specialUse } : {}),
});

// A typed stand-in for ImapFlow that behaves like an IMAP server for the calls the session makes.
// The uids of `all` an IMAP sequence set names. As on a server, "*" is the newest uid and a:b means
// the same as b:a, so "n:*" with n past the newest uid still names the newest message.
function inSet(set: string, all: number[]): number[] {
  const newest = Math.max(0, ...all);
  const num = (s: string) => (s === "*" ? newest : Number(s));
  const parts = set.split(",").map((p) => p.split(":").map(num)).map(([a, b = a]) => [Math.min(a!, b), Math.max(a!, b)]);
  return all.filter((u) => parts.some(([lo, hi]) => u >= lo! && u <= hi!));
}

function fakeClient(o: {
  inbox?: Msg[]; sent?: Msg[]; folders?: ListResponse[]; unsolicited?: number; noUidValidity?: boolean; noExists?: boolean; existsSays?: number;
  /** MESSAGELIMIT the server advertises. */ messageLimit?: number;
  /** The server applies each search or fetch to this many messages at most, the highest uids, and reports the cut (RFC 9738). */ cutAt?: number;
  /** Overrides cutAt for fetches only. */ fetchCutAt?: number;
  /** The open result carries no UIDNEXT. */ noUidNext?: boolean;
  connectError?: Error; searchError?: Error; logoutError?: Error;
} = {}) {
  const boxes: Record<string, Msg[]> = { INBOX: o.inbox ?? [], "Sent Items": o.sent ?? [] };
  const calls: { method: string; args: unknown[] }[] = [];
  let selected = "";
  let options: ImapFlowOptions | undefined;
  let closed = 0;
  const uids = () => boxes[selected]!.map((m) => m.uid);
  const limitListeners: ((e: MessageLimitEvent) => void)[] = [];
  // Like a server under a message limit: only the highest `cutAt` uids are answered, and ImapFlow emits "messageLimit".
  const searchWindows: string[] = [];
  const applyLimit = (named: number[], command: string, limit = o.cutAt) => {
    if (!limit || named.length <= limit) return named;
    const kept = [...named].sort((a, b) => a - b).slice(-limit);
    for (const l of limitListeners) l({ command, limit, uid: kept[0] });
    return kept;
  };
  const client: ImapClient = {
    messageLimit: o.messageLimit ?? false,
    on(event: string | symbol, listener: (...args: any[]) => void) {
      calls.push({ method: "on", args: [event] });
      if (event === "messageLimit") limitListeners.push(listener);
      return client as unknown as ImapFlow; // on() returns the client itself
    },
    async connect() { calls.push({ method: "connect", args: [] }); if (o.connectError) throw o.connectError; },
    async mailboxOpen(path, opts) {
      calls.push({ method: "mailboxOpen", args: [path, opts] });
      selected = String(path);
      const exists = o.existsSays ?? boxes[selected]!.length;
      const mailbox = { path: selected, delimiter: "/", flags: new Set<string>(), uidValidity: 7n, uidNext: Math.max(0, ...uids()) + 1, exists, readOnly: opts?.readOnly } satisfies MailboxObject;
      if (o.noUidNext) return { ...mailbox, uidNext: undefined } as unknown as MailboxObject;
      if (o.noUidValidity) return { ...mailbox, uidValidity: undefined } as unknown as MailboxObject;
      // select.js leaves exists unset when the server sends no usable EXISTS count.
      if (o.noExists) return { ...mailbox, exists: undefined } as unknown as MailboxObject;
      return mailbox;
    },
    async search(query, opts) {
      calls.push({ method: "search", args: [query, opts] });
      if (o.searchError) throw o.searchError;
      if (query.uid !== undefined) searchWindows.push(String(query.uid));
      const named = applyLimit(query.uid === undefined ? uids() : inSet(String(query.uid), uids()), "UID SEARCH");
      return boxes[selected]!.filter((m) => named.includes(m.uid) && (!(query.since instanceof Date) || m.date >= query.since)).map((m) => m.uid);
    },
    async *fetch(range, query, opts) {
      calls.push({ method: "fetch", args: [range, query, opts] });
      for (const uid of applyLimit(inSet(String(range), uids()), "UID FETCH", o.fetchCutAt ?? o.cutAt)) {
        const m = boxes[selected]!.find((x) => x.uid === uid)!;
        const head = m.source.toString().split("\r\n\r\n")[0]!;
        const inReplyTo = head.split("\r\n").filter((l) => l.startsWith("In-Reply-To:"));
        yield {
          seq: uid, uid,
          ...(query.flags ? { flags: new Set(m.flags ?? []) } : {}),
          ...(query.source ? { source: m.source } : {}),
          ...(query.headers ? { headers: Buffer.from([...inReplyTo, "", ""].join("\r\n")) } : {}),
        } satisfies FetchMessageObject;
      }
      // A server may slip in a FETCH for another message, such as a flag change made elsewhere.
      if (o.unsolicited) yield { seq: o.unsolicited, uid: o.unsolicited, flags: new Set<string>() } satisfies FetchMessageObject;
    },
    async list() { calls.push({ method: "list", args: [] }); return o.folders ?? [folder("INBOX", "\\Inbox"), folder("Sent Items", "\\Sent")]; },
    async logout() { calls.push({ method: "logout", args: [] }); if (o.logoutError) throw o.logoutError; },
    close() { closed++; },
  };
  return {
    calls, client, searchWindows,
    get closed() { return closed; },
    get options() { return options; },
    made: 0,
    open(mailbox = box(), secret = SECRET, signIn = tokenEndpoint().signIn) {
      const fake = this;
      return imapOpener((opts) => { fake.made++; options = opts; return client; }, signIn)(mailbox, secret);
    },
  };
}

test("the IMAP module contains no writing call", async () => {
  const src = await Bun.file(new URL("./imap.ts", import.meta.url)).text();
  // The sign-in module is checked too: it must never reach the mailbox at all.
  const signIn = await Bun.file(new URL("./oauth.ts", import.meta.url)).text();
  for (const banned of ["messageFlagsAdd", "messageFlagsRemove", "messageFlagsSet", "messageMove", "messageCopy", "messageDelete", ".append(", "mailboxCreate", "mailboxDelete"]) {
    expect(src).not.toContain(banned);
    expect(signIn).not.toContain(banned);
  }
  expect(src).toContain("readOnly: true");
});

test("port 993 uses TLS, any other port must upgrade with STARTTLS, logging is off and timeouts are short", async () => {
  const tls = fakeClient();
  await tls.open(box({ port: 993 }));
  expect(tls.options).toMatchObject({ host: HOST, port: 993, secure: true, logger: false, tls: { rejectUnauthorized: true }, auth: { user: "jo@example.test", pass: SECRET } });
  expect(tls.options!.doSTARTTLS).toBeUndefined();
  for (const ms of [tls.options!.connectionTimeout!, tls.options!.greetingTimeout!, tls.options!.socketTimeout!]) expect(ms).toBeLessThanOrEqual(30_000);

  const starttls = fakeClient();
  await starttls.open(box({ port: 143 }));
  expect(starttls.options).toMatchObject({ port: 143, secure: false, doSTARTTLS: true, logger: false, tls: { rejectUnauthorized: true } });

  const unset = fakeClient();
  await unset.open(box({ port: null }));
  expect(unset.options).toMatchObject({ port: 993, secure: true });
});

test("every mailbox is opened read-only and every search and fetch uses UIDs", async () => {
  const fake = fakeClient({
    inbox: [{ uid: 3, date: new Date(), source: mail("a@example.test") }],
    sent: [{ uid: 1, date: new Date(), source: mail("b@example.test", { inReplyTo: "a@example.test" }) }],
  });
  const s = await fake.open();
  expect(await s.inbox()).toEqual({ uidValidity: 7 });
  await s.recentUids(new Date(0), 1);
  for await (const _ of s.fetch([3])) { /* drain */ }
  for await (const _ of s.fetch({ after: 0 })) { /* drain */ }
  await s.inboxFlags([3]);
  await s.sentReplyTargets(new Date(Date.now() - DAY));
  await s.sentMail(null, new Date(Date.now() - DAY), 10);
  const opens = fake.calls.filter((c) => c.method === "mailboxOpen");
  expect(opens.map((c) => c.args[0])).toContain("INBOX");
  expect(opens.map((c) => c.args[0])).toContain("Sent Items");
  for (const c of opens) expect(c.args[1]).toEqual({ readOnly: true });
  const searches = fake.calls.filter((c) => c.method === "search");
  const fetches = fake.calls.filter((c) => c.method === "fetch");
  expect(searches.length).toBeGreaterThan(0);
  expect(fetches.length).toBeGreaterThan(0);
  for (const c of searches) expect(c.args[1]).toEqual({ uid: true });
  for (const c of fetches) expect(c.args[2]).toEqual({ uid: true });
});

test("recentUids(new Date(0), 1) returns the newest uid, and [] for an empty inbox", async () => {
  const old = new Date("2001-01-01T00:00:00Z");
  const fake = fakeClient({ inbox: [4, 9, 12].map((uid) => ({ uid, date: old, source: mail(`${uid}@example.test`) })) });
  expect(await (await fake.open()).recentUids(new Date(0), 1)).toEqual([12]);
  expect(await (await fakeClient().open()).recentUids(new Date(0), 1)).toEqual([]);
});

test("recentUids keeps the newest max of the mail since the date", async () => {
  const now = Date.now();
  const fake = fakeClient({ inbox: [1, 2, 3, 4].map((uid) => ({ uid, date: new Date(now - (5 - uid) * DAY), source: mail(`${uid}@example.test`) })) });
  expect(await (await fake.open()).recentUids(new Date(now - 3.5 * DAY), 2)).toEqual([3, 4]);
});

test("fetch asks for flags and a source bounded to about 1 MB, never the whole message", async () => {
  const fake = fakeClient({ inbox: [{ uid: 5, date: new Date(), flags: ["\\Seen"], source: mail("a@example.test") }] });
  const got = [];
  for await (const m of (await fake.open()).fetch([5])) got.push(m);
  expect(got).toEqual([{ uid: 5, flags: ["\\Seen"], source: mail("a@example.test") }]);
  const [range, query] = fake.calls.find((c) => c.method === "fetch")!.args;
  expect(range).toBe("5");
  expect(query).toEqual({ uid: true, flags: true, source: { maxLength: 1_000_000 } });
});

test("fetch after the newest uid yields nothing, though the server answers n:* with the newest message", async () => {
  const fake = fakeClient({ inbox: [{ uid: 5, date: new Date(), source: mail("a@example.test") }] });
  const s = await fake.open();
  const after5 = [];
  for await (const m of s.fetch({ after: 5 })) after5.push(m.uid);
  expect(after5).toEqual([]);
  expect(fake.calls.find((c) => c.method === "search")!.args[0]).toEqual({ uid: "6:*" });
  expect(fake.calls.some((c) => c.method === "fetch")).toBe(false);
  const after4 = [];
  for await (const m of s.fetch({ after: 4 })) after4.push(m.uid);
  expect(after4).toEqual([5]);
});

test("inboxFlags omits a uid the server did not return, and ignores one it was not asked for", async () => {
  const fake = fakeClient({ inbox: [{ uid: 2, date: new Date(), flags: ["\\Answered"], source: mail("a@example.test") }], unsolicited: 40 });
  const flags = await (await fake.open()).inboxFlags([2, 3]);
  expect([...flags]).toEqual([[2, ["\\Answered"]]]);
  expect(fake.calls.find((c) => c.method === "fetch")!.args[1]).toEqual({ uid: true, flags: true });
});

test("sentReplyTargets reads headers only from the folder flagged \\Sent and returns bare ids", async () => {
  const now = new Date();
  const fake = fakeClient({
    folders: [folder("INBOX", "\\Inbox"), folder("Sent"), folder("Sent Items", "\\Sent")],
    sent: [
      { uid: 1, date: now, source: mail("r1@example.test", { inReplyTo: "a@example.test" }) },
      { uid: 2, date: now, source: mail("r2@example.test") },
    ],
  });
  const targets = await (await fake.open()).sentReplyTargets(new Date(now.getTime() - DAY));
  expect([...targets]).toEqual(["a@example.test"]);
  expect(fake.calls.filter((c) => c.method === "mailboxOpen").map((c) => c.args[0])).toEqual(["Sent Items"]);
  expect(fake.calls.find((c) => c.method === "fetch")!.args[1]).toEqual({ uid: true, headers: ["in-reply-to"] });
});

test("sentMail answers null without a \\Sent folder", async () => {
  const fake = fakeClient({ folders: [folder("INBOX", "\\Inbox"), folder("Sent")] });
  expect(await (await fake.open()).sentMail(null, new Date(Date.now() - DAY), 10)).toBeNull();
  expect(fake.calls.some((c) => c.method === "mailboxOpen")).toBe(false);
});

const sentBox = (n: number) => Array.from({ length: n }, (_, i) => ({ uid: i + 1, date: new Date(), source: mail(`s${i + 1}@example.test`) }));
const uidsOf = (a: { mail: { uid: number }[] } | null) => a!.mail.map((m) => m.uid);

test("sentMail without a cursor, or with another uid validity, takes the newest max since the date", async () => {
  const fake = fakeClient({ sent: [{ uid: 1, date: new Date(Date.now() - 9 * DAY), source: mail("old@example.test") }, ...sentBox(5).map((m) => ({ ...m, uid: m.uid + 1 }))] });
  const s = await fake.open();
  const first = await s.sentMail(null, new Date(Date.now() - DAY), 3);
  expect(first!.uidValidity).toBe(7);
  expect(first!.uidNext).toBe(7);
  expect(uidsOf(first)).toEqual([4, 5, 6]);
  expect(first!.mail[0]!.source.toString()).toContain("Message-ID: <s3@example.test>");
  expect(uidsOf(await s.sentMail({ uidValidity: 6, after: 5 }, new Date(Date.now() - DAY), 3))).toEqual([4, 5, 6]);
});

test("sentMail with a cursor takes the uids above it, at most one batch", async () => {
  const s = await fakeClient({ sent: sentBox(250) }).open();
  expect(uidsOf(await s.sentMail({ uidValidity: 7, after: 248 }, new Date(0), 3))).toEqual([249, 250]);
  const batch = uidsOf(await s.sentMail({ uidValidity: 7, after: 10 }, new Date(0), 3));
  expect(batch).toHaveLength(200);
  expect(batch[0]).toBe(11);
  expect(uidsOf(await s.sentMail({ uidValidity: 7, after: 250 }, new Date(0), 3))).toEqual([]);
});

test("sentMail on an empty Sent folder answers an empty list with its uid validity", async () => {
  const s = await fakeClient({ sent: [] }).open();
  expect(await s.sentMail(null, new Date(Date.now() - DAY), 10)).toEqual({ uidValidity: 7, uidNext: 1, mail: [] });
});

test("sentMail without UIDNEXT asks the folder for its newest uid", async () => {
  const s = await fakeClient({ sent: sentBox(4), noUidNext: true }).open();
  expect((await s.sentMail(null, new Date(0), 10))!.uidNext).toBe(5);
});

const sentSince = async (since: Date) => {
  const fake = fakeClient({ sent: [{ uid: 1, date: new Date(), source: mail("r1@example.test", { inReplyTo: "a@example.test" }) }] });
  await (await fake.open()).sentReplyTargets(since);
  return (fake.calls.find((c) => c.method === "search")!.args[0] as { since: Date }).since.getTime();
};

test("sentReplyTargets looks back 30 days at most, plus the one day IMAP's day-only SINCE needs", async () => {
  const before = Date.now();
  const since = await sentSince(new Date(0));
  expect(since).toBeGreaterThanOrEqual(before - 31 * DAY);
  expect(since).toBeLessThanOrEqual(Date.now() - 31 * DAY);
});

test("sentReplyTargets searches from one day before the date it is given", async () => {
  const given = new Date(Date.now() - 3 * DAY);
  expect(await sentSince(given)).toBe(given.getTime() - DAY);
});

test("sentReplyTargets returns an empty set when no folder has the \\Sent flag", async () => {
  const fake = fakeClient({ folders: [folder("INBOX", "\\Inbox"), folder("Sent")] });
  expect((await (await fake.open()).sentReplyTargets(new Date())).size).toBe(0);
  expect(fake.calls.some((c) => c.method === "mailboxOpen")).toBe(false);
});

test("a first read through the collector stores the inbox mail and closes the connection", async () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", host: HOST, port: 993, added_at: 0 }).run();
  const fake = fakeClient({ inbox: [{ uid: 8, date: new Date(), source: mail("a@example.test") }] });
  const mailbox = db.select().from(mailboxes).get()!;
  await collectMailbox(db, mailbox, SECRET, (m, s) => fake.open(m, s), new Date());
  expect(db.select().from(sources).where(eq(sources.id, "mail:m1")).get()!.last_error).toBeNull();
  expect(db.select().from(items).all()).toHaveLength(1);
  expect(db.select().from(mailboxes).get()!.cursor_uid).toBe(8);
  expect(fake.calls.at(-1)!.method).toBe("logout");
  expect(fake.closed).toBe(1);
});

test("the connection is closed when a step throws part-way, and when logout fails", async () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", host: HOST, port: 993, added_at: 0 }).run();
  const failing = fakeClient({ inbox: [{ uid: 1, date: new Date(), source: mail("a@example.test") }], searchError: new Error("BAD search"), logoutError: new Error("logout failed") });
  await collectMailbox(db, db.select().from(mailboxes).get()!, SECRET, (m, s) => failing.open(m, s), new Date());
  expect(failing.closed).toBe(1);
  expect(db.select().from(sources).get()!.last_error).toBe("Something went wrong while I was reading this mailbox.");

  const refused = fakeClient({ connectError: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  await expect(refused.open()).rejects.toThrow("I could not reach the mail server.");
  expect(refused.closed).toBe(1);
});

test("an error carrying server text, the host and the password comes out as a fixed sentence with none of them", async () => {
  const leaky = (props: object) => Object.assign(new Error(`${SERVER_TEXT} ${HOST} ${SECRET}`), { response: SERVER_TEXT, responseText: SERVER_TEXT, executedCommand: `A1 LOGIN jo@example.test ${SECRET}` }, props);
  const cases: [object, string][] = [
    [{ authenticationFailed: true, serverResponseCode: "AUTHENTICATIONFAILED" }, "The mail server did not accept the password."],
    [{ code: "ECONNREFUSED" }, "I could not reach the mail server."],
    [{ code: "ENOTFOUND" }, "I could not reach the mail server."],
    [{ tlsFailed: true }, "The mail server did not offer a secure connection, so I did not sign in."],
    [{ code: "CERT_HAS_EXPIRED" }, "The mail server did not offer a secure connection, so I did not sign in."],
    [{ code: "GREETING_TIMEOUT" }, "The mail server took too long to answer."],
    [{ code: "ETIMEOUT" }, "The mail server took too long to answer."],
    [{ code: "NoConnection" }, "I could not reach the mail server."], // a dropped connection is a network failure
    [{ code: "ECONNRESET" }, "I could not reach the mail server."],
    [{ code: "SOMETHING_ELSE" }, "Something went wrong while I was reading this mailbox."],
  ];
  for (const [props, sentence] of cases) {
    const fake = fakeClient({ connectError: leaky(props) });
    const err = await fake.open().then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toBe(sentence);
    expect(err!.cause).toBeUndefined();
    for (const leak of [SECRET, HOST, "jo@example.test", "AUTHENTICATIONFAILED", "LOGIN"]) expect(JSON.stringify({ ...err, message: err!.message })).not.toContain(leak);
  }
  const fake = fakeClient({ inbox: [{ uid: 1, date: new Date(), source: mail("a@example.test") }], searchError: leaky({}) });
  const s = await fake.open();
  await expect(s.recentUids(new Date(0), 1)).rejects.toThrow(/^Something went wrong while I was reading this mailbox\.$/);
});

test("a microsoft or google mailbox signs in with an access token from its refresh token, on the provider's server", async () => {
  for (const [kind, host, secretSent] of [["microsoft", "outlook.office365.com", null], ["google", "imap.gmail.com", "made-up-client-secret"]] as const) {
    const fake = fakeClient();
    const endpoint = tokenEndpoint();
    const refresh = `made-up-refresh-${kind}`;
    await fake.open(box({ kind, host: HOST, port: 143 }), refresh, endpoint.signIn);
    expect(endpoint.sent).toHaveLength(1);
    expect(endpoint.sent[0]!.body.get("refresh_token")).toBe(refresh);
    expect(endpoint.sent[0]!.body.get("client_id")).toBe(`cid-${kind}`);
    expect(endpoint.sent[0]!.body.get("client_secret")).toBe(secretSent);
    expect(fake.options).toMatchObject({ host, port: 993, secure: true, logger: false, tls: { rejectUnauthorized: true }, auth: { user: "jo@example.test", accessToken: `made-up-access-${tokens}` } });
    expect(fake.options!.auth!.pass).toBeUndefined();
    expect(fake.options!.doSTARTTLS).toBeUndefined();
    expect(JSON.stringify(fake.options)).not.toContain(refresh);
  }
});

test("a failed token refresh asks the owner to sign in again, without connecting", async () => {
  const fake = fakeClient();
  await expect(fake.open(box({ kind: "microsoft" }), "made-up-refresh-revoked", tokenEndpoint(400).signIn)).rejects.toThrow(/^Sign-in for this mailbox no longer works\. Sign in again\.$/);
  expect(fake.made).toBe(0);
  const noClient = fakeClient();
  const { signIn } = tokenEndpoint();
  await expect(noClient.open(box({ kind: "google" }), "made-up-refresh-x", { ...signIn, clientId: () => "" })).rejects.toThrow(/^The client id for this sign-in is not set in Settings\.$/);
  expect(noClient.made).toBe(0);
});

test("a refresh that cannot reach the provider says so; a refused or unreadable one asks to sign in again", async () => {
  const cases: [string, () => Response, string][] = [
    ["offline", () => { throw new TypeError("fetch failed"); }, "I could not reach the mail server."],
    ["outage", () => new Response("Service Unavailable", { status: 503 }), "I could not reach the mail server."],
    ["refused", () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }), "Sign-in for this mailbox no longer works. Sign in again."],
    ["bad shape", () => new Response(JSON.stringify({ token: "made-up" }), { status: 200 }), "Sign-in for this mailbox no longer works. Sign in again."],
  ];
  for (const [name, answer, sentence] of cases) {
    const fake = fakeClient();
    const fetch = (async () => answer()) as unknown as typeof globalThis.fetch;
    const signIn: SignIn = { ...tokenEndpoint().signIn, fetch };
    const err = await fake.open(box({ kind: "microsoft" }), `made-up-refresh-${name}`, signIn).then(() => null, (e: unknown) => e as Error);
    expect(err!.message).toBe(sentence);
    expect(err!.cause).toBeUndefined();
    expect(fake.made).toBe(0);
  }
});

test("a server that refuses the access token asks the owner to sign in again", async () => {
  const fake = fakeClient({ connectError: Object.assign(new Error(SERVER_TEXT), { authenticationFailed: true }) });
  await expect(fake.open(box({ kind: "google" }), "made-up-refresh-refused")).rejects.toThrow(/^Sign-in for this mailbox no longer works\. Sign in again\.$/);
});

test("a missing password throws a fixed sentence without connecting", async () => {
  const fake = fakeClient();
  await expect(fake.open(box(), "")).rejects.toThrow(/^I do not have the password for this mailbox\.$/);
  expect(fake.made).toBe(0);
  const noHost = fakeClient();
  await expect(noHost.open(box({ host: null }))).rejects.toThrow(/^I do not know which server this mailbox is on\.$/);
  expect(noHost.made).toBe(0);
});

// The real ImapFlow on Bun, against local sockets only: no mail server is involved.
test("the real client fails cleanly when nothing listens on the port", async () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true); // the port is now free and nothing listens on it
  const started = Date.now();
  await expect(openImapSession(tokenEndpoint().signIn)(box({ host: "127.0.0.1", port }), SECRET)).rejects.toThrow(/^I could not reach the mail server\.$/);
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("the real client refuses to sign in when a server on another port does not offer STARTTLS", async () => {
  let received = "";
  const server = Bun.listen({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open(s) { s.write("* OK IMAP4rev1 ready\r\n"); },
      data(s, d) {
        received += d.toString();
        const tag = d.toString().split(" ")[0];
        s.write(/CAPABILITY/i.test(d.toString()) ? `* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n` : `${tag} OK done\r\n`);
      },
    },
  });
  try {
    await expect(openImapSession(tokenEndpoint().signIn)(box({ host: "127.0.0.1", port: server.port }), SECRET)).rejects.toThrow(/^The mail server did not offer a secure connection, so I did not sign in\.$/);
    expect(received).not.toContain(SECRET);
    expect(received).not.toMatch(/LOGIN|AUTHENTICATE/i);
  } finally {
    server.stop(true);
  }
});

const expand = (sets: string[]) => sets.flatMap((set) => set.split(",").flatMap((p) => {
  const [a, b = a] = p.split(":").map(Number);
  return Array.from({ length: b! - a! + 1 }, (_, i) => a! + i);
}));

test("uidSets packs uids into short sequence sets", () => {
  expect(uidSets([])).toEqual([]);
  expect(uidSets([5])).toEqual(["5"]);
  expect(uidSets([9, 1, 2, 3, 7, 10])).toEqual(["1:3,7,9:10"]);
  expect(uidSets([4, 2, 4, 3, 2, 8])).toEqual(["2:4,8"]);
  const scattered = Array.from({ length: 3000 }, (_, i) => 1_000_000 + 2 * i);
  const sets = uidSets(scattered);
  expect(sets.length).toBeGreaterThan(1);
  for (const set of sets) expect(set.length).toBeLessThanOrEqual(4000);
  expect(expand(sets)).toEqual(scattered);
  expect(uidSets(Array.from({ length: 50_000 }, (_, i) => i + 1))).toEqual(["1:50000"]);
});

test("inboxFlags for 3000 scattered uids sends several short commands and returns every flag", async () => {
  const source = mail("a@example.test");
  const inbox = Array.from({ length: 3000 }, (_, i) => ({ uid: 2 * (i + 1), date: new Date(), flags: ["\\Seen"], source }));
  const fake = fakeClient({ inbox });
  const flags = await (await fake.open()).inboxFlags(inbox.map((m) => m.uid));
  const fetches = fake.calls.filter((c) => c.method === "fetch");
  expect(fetches.length).toBeGreaterThan(1);
  for (const c of fetches) expect(String(c.args[0]).length).toBeLessThanOrEqual(4000);
  expect(flags.size).toBe(3000);
  expect(flags.get(6000)).toEqual(["\\Seen"]);
});

test("fetch after a cursor reads the 200 lowest new uids at a time, in order, skipping and repeating nothing", async () => {
  const source = mail("a@example.test");
  const fake = fakeClient({ inbox: Array.from({ length: 451 }, (_, i) => ({ uid: 10 + i, date: new Date(), source })) });
  const s = await fake.open();
  let after = 10;
  const runs: number[][] = [];
  for (let run = 0; run < 4; run++) {
    const got: number[] = [];
    for await (const m of s.fetch({ after })) got.push(m.uid);
    runs.push(got);
    after = Math.max(after, ...got);
  }
  expect(runs.map((r) => r.length)).toEqual([200, 200, 50, 0]);
  expect(runs.flat()).toEqual(Array.from({ length: 450 }, (_, i) => 11 + i));
});

test("after a long absence the collector moves its cursor to the 200th new uid, not past the rest", async () => {
  const db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password", host: HOST, port: 993, added_at: 0, cursor_uid: 1, uid_validity: 7 }).run();
  const inbox = Array.from({ length: 451 }, (_, i) => ({ uid: 1 + i, date: new Date(), source: mail(`m${i}@example.test`) }));
  const fake = fakeClient({ inbox });
  await collectMailbox(db, db.select().from(mailboxes).get()!, SECRET, (m, s) => fake.open(m, s), new Date());
  expect(db.select().from(mailboxes).get()!.cursor_uid).toBe(201);
  expect(db.select().from(items).all()).toHaveLength(200);
});

test("an empty inbox gets no search and no fetch for new mail", async () => {
  const fake = fakeClient();
  const s = await fake.open();
  expect(await s.recentUids(new Date(0), 1)).toEqual([]);
  for await (const _ of s.fetch({ after: 0 })) { /* drain */ }
  for await (const _ of s.fetch([1, 2])) { /* drain */ }
  expect(fake.calls.filter((c) => c.method === "search" || c.method === "fetch")).toEqual([]);
  // inboxFlags still asks: its answer decides what has left the inbox, so it never trusts the count.
  expect((await s.inboxFlags([1])).size).toBe(0);
});

test("the server is told only the library's name and version, and compression is off", async () => {
  const fake = fakeClient();
  await fake.open();
  expect(fake.options).toMatchObject({ disableCompression: true, clientInfo: { vendor: false, "support-url": false, os: false, "os-version": false } });
  // What ImapFlow sends in ID: every field it holds whose value is not false (commands/id.js drops empty values).
  const sent = Object.entries(new ImapFlow(fake.options).clientInfo).filter(([, v]) => v);
  expect(Object.fromEntries(sent)).toEqual({ name: "imapflow", version: ImapFlow.version });
});

test("the real client keeps an error listener, so an error after connect cannot crash the core", async () => {
  const src = await Bun.file(new URL("./imap.ts", import.meta.url)).text();
  expect(src).toContain('client.on("error", () => {})');
});

test("a mailbox the server opens without a UIDVALIDITY is a plain failure", async () => {
  const fake = fakeClient({ noUidValidity: true });
  await expect((await fake.open()).inbox()).rejects.toThrow(/^Something went wrong while I was reading this mailbox\.$/);
});

const many = (n: number, flags: string[] = []) => {
  const source = mail("a@example.test");
  return Array.from({ length: n }, (_, i) => ({ uid: i + 1, date: new Date(), flags, source }));
};

test("an inbox opened without a usable message count is read, not taken as empty", async () => {
  const fake = fakeClient({ inbox: many(3, ["\\Answered"]), noExists: true });
  const s = await fake.open();
  expect([...(await s.inboxFlags([1, 2, 3])).keys()]).toEqual([1, 2, 3]);
  expect(await s.recentUids(new Date(0), 1)).toEqual([3]);
  const after = [];
  for await (const m of s.fetch({ after: 1 })) after.push(m.uid);
  expect(after).toEqual([2, 3]);
  const listed = [];
  for await (const m of s.fetch([1])) listed.push(m.uid);
  expect(listed).toEqual([1]);
});

test("inboxFlags asks the server even when the inbox reports no messages", async () => {
  const fake = fakeClient({ inbox: many(2), existsSays: 0 });
  expect([...(await (await fake.open()).inboxFlags([1, 2])).keys()]).toEqual([1, 2]);
  expect(fake.calls.filter((c) => c.method === "fetch")).toHaveLength(1);
});

test("fetches stay within the message limit the server advertises", async () => {
  const fake = fakeClient({ inbox: many(250, ["\\Seen"]), messageLimit: 100, cutAt: 100 });
  const s = await fake.open();
  const flags = await s.inboxFlags(many(250).map((m) => m.uid));
  expect(flags.size).toBe(250);
  const fetches = fake.calls.filter((c) => c.method === "fetch");
  expect(fetches.map((c) => c.args[0])).toEqual(["1:100", "101:200", "201:250"]);
});

test("a flags answer the server cut at its message limit fails the read instead of reading as gone", async () => {
  const fake = fakeClient({ inbox: many(250), cutAt: 100 }); // a limit it applies without advertising it
  const s = await fake.open();
  await expect(s.inboxFlags(many(250).map((m) => m.uid))).rejects.toThrow(/^Something went wrong while I was reading this mailbox\.$/);
});

test("a cut search for new mail fails the read when the server advertises no limit", async () => {
  const fake = fakeClient({ inbox: many(250), cutAt: 100 });
  const s = await fake.open();
  const drain = async () => { for await (const _ of s.fetch({ after: 0 })) { /* drain */ } };
  await expect(drain()).rejects.toThrow(/^Something went wrong while I was reading this mailbox\.$/);
});

const replies = (n: number) => Array.from({ length: n }, (_, i) => ({ uid: i + 1, date: new Date(), source: mail(`r${i + 1}@example.test`, { inReplyTo: `t${i + 1}@example.test` }) }));

test("a cut Sent search keeps the targets it got and does not fail", async () => {
  const fake = fakeClient({ sent: replies(150), cutAt: 100 });
  const targets = await (await fake.open()).sentReplyTargets(new Date(Date.now() - DAY));
  expect(targets.size).toBe(100);
  expect(targets.has("t150@example.test")).toBe(true); // a cut keeps the newest sent mail
});

test("a cut Sent header fetch keeps the targets it got and does not fail", async () => {
  const fake = fakeClient({ sent: replies(150), fetchCutAt: 100 });
  const targets = await (await fake.open()).sentReplyTargets(new Date(Date.now() - DAY));
  expect(targets.size).toBe(100);
  expect(targets.has("t150@example.test")).toBe(true);
});

const width = (w: string) => { const [a, b] = w.split(":").map(Number); return b! - a! + 1; };

test("with an advertised limit, new mail is searched in windows no wider than the limit, from just above the cursor", async () => {
  const fake = fakeClient({ inbox: many(2500), messageLimit: 1000, cutAt: 1000 });
  const got = [];
  for await (const m of (await fake.open()).fetch({ after: 0 })) got.push(m.uid);
  expect(got).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  expect(fake.searchWindows).toEqual(["1:1000"]);
});

test("windows walk past a gap above the cursor until they reach the next mail", async () => {
  const source = mail("a@example.test");
  const inbox = [5, ...Array.from({ length: 10 }, (_, i) => 5010 + i)].map((uid) => ({ uid, date: new Date(), source }));
  const fake = fakeClient({ inbox, messageLimit: 1000, cutAt: 1000 });
  const got = [];
  for await (const m of (await fake.open()).fetch({ after: 10 })) got.push(m.uid);
  expect(got).toEqual(Array.from({ length: 10 }, (_, i) => 5010 + i));
  expect(fake.searchWindows[0]).toBe("11:1010");
  expect(fake.searchWindows.at(-1)).toBe("5011:5019");
  for (const w of fake.searchWindows) expect(width(w)).toBeLessThanOrEqual(1000);
});

test("successive runs drain a backlog larger than the limit in order, skipping and repeating nothing", async () => {
  const fake = fakeClient({ inbox: many(2500), messageLimit: 1000, cutAt: 1000 });
  const s = await fake.open();
  let after = 0;
  const all: number[] = [];
  for (let run = 0; run < 14; run++) {
    const got: number[] = [];
    for await (const m of s.fetch({ after })) got.push(m.uid);
    all.push(...got);
    after = Math.max(after, ...got);
  }
  expect(all).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1));
  for (const w of fake.searchWindows) expect(width(w)).toBeLessThanOrEqual(1000);
});

test("without a UIDNEXT the new-mail search falls back to one n:* search", async () => {
  const fake = fakeClient({ inbox: many(50), messageLimit: 1000, noUidNext: true });
  const got = [];
  for await (const m of (await fake.open()).fetch({ after: 40 })) got.push(m.uid);
  expect(got).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  expect(fake.searchWindows).toEqual(["41:*"]);
});

test("recentUids accepts a cut search, which still holds the newest uids it asks for", async () => {
  const fake = fakeClient({ inbox: many(250), cutAt: 100 });
  const s = await fake.open();
  expect(await s.recentUids(new Date(0), 1)).toEqual([250]);
  // A cut seen earlier in the session does not fail a later read that was answered in full.
  expect((await s.inboxFlags([249, 250])).size).toBe(2);
});
