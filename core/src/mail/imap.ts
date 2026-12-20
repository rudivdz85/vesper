import { ImapFlow, type ImapFlowError, type ImapFlowOptions, type SearchObject } from "imapflow";
import type { MailboxRow } from "../db/schema";
import type { ImapSession, OpenSession } from "./collect";
import { accessTokenFor, PROVIDERS, ProviderUnreachable, type Provider } from "./oauth";
import { parseMail } from "./parse";

// Only reading calls: the type checker refuses anything else on the client, and imap.test.ts guards the source.
export type ImapClient = Pick<ImapFlow, "connect" | "mailboxOpen" | "search" | "fetch" | "list" | "logout" | "close" | "on" | "messageLimit">;

const DAY = 86_400_000;
const SOURCE_CAP = 1_000_000; // a partial fetch: attachments past this are not downloaded
const BATCH = 200; // new mail read per run after a cursor, so a long absence cannot outlast the collector's time limit
const SET_CHARS = 4000; // well under the 8192-octet command line RFC 7162 section 4 asks clients to stay within

// Shown to the owner as the mailbox's last error. Never the server's text, the host, the address or the password.
export const NO_PASSWORD = "I do not have the password for this mailbox.";
export const NO_HOST = "I do not know which server this mailbox is on.";
export const REFUSED = "The mail server did not accept the password.";
export const UNREACHABLE = "I could not reach the mail server.";
export const INSECURE = "The mail server did not offer a secure connection, so I did not sign in.";
export const SLOW = "The mail server took too long to answer.";
export const OTHER = "Something went wrong while I was reading this mailbox.";
export const SIGN_IN_AGAIN = "Sign-in for this mailbox no longer works. Sign in again.";
export const NO_CLIENT_ID = "The client id for this sign-in is not set in Settings.";

/** What a Microsoft or Google mailbox needs to turn its refresh token into an access token. Read at each open. */
export interface SignIn { clientId(kind: Provider): string; googleClientSecret(): string | undefined; fetch?: typeof fetch; now(): Date }

// A fresh Error with a fixed sentence and no cause, so nothing from the original can travel on.
export function plain(e: unknown): Error {
  const err = (e instanceof Error ? e : {}) as ImapFlowError;
  const code = err.code ?? "";
  if (err.authenticationFailed) return new Error(REFUSED);
  if (err.tlsFailed || /CERT|TLS|SSL|UNABLE_TO_VERIFY/.test(code)) return new Error(INSECURE);
  if (["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT", "ETIMEOUT", "ETIMEDOUT"].includes(code)) return new Error(SLOW);
  if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "ECONNRESET", "ECONNABORTED", "EPIPE", "NoConnection"].includes(code)) return new Error(UNREACHABLE);
  return new Error(OTHER);
}

// Sorted, without duplicates, runs written as a:b, split so no set is longer than SET_CHARS.
export function uidSets(uids: number[]): string[] {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const sets: string[] = [];
  let set = "";
  for (let i = 0; i < sorted.length; i++) {
    const from = sorted[i]!;
    while (sorted[i + 1] === sorted[i]! + 1) i++;
    const part = from === sorted[i] ? `${from}` : `${from}:${sorted[i]}`;
    if (set && set.length + 1 + part.length > SET_CHARS) {
      sets.push(set);
      set = "";
    }
    set = set ? `${set},${part}` : part;
  }
  return set ? [...sets, set] : sets;
}

async function safe<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (e) {
    throw plain(e);
  }
}

// Signs in and connects. Generic over the client so another module can ask for a client type this one never names.
export async function connectClient<C extends Pick<ImapFlow, "connect" | "close">>(newClient: (options: ImapFlowOptions) => C, signIn: SignIn, mailbox: MailboxRow, secret: string): Promise<C> {
  // For a Microsoft or Google mailbox the secret is the refresh token, and the server is the provider's.
  const kind = mailbox.kind;
  if (!secret) throw new Error(kind === "password" ? NO_PASSWORD : SIGN_IN_AGAIN);
  let host: string, port: number, auth: { user: string; pass: string } | { user: string; accessToken: string };
  if (kind === "password") {
    if (!mailbox.host) throw new Error(NO_HOST);
    [host, port, auth] = [mailbox.host, mailbox.port ?? 993, { user: mailbox.address, pass: secret }];
  } else {
    const clientId = signIn.clientId(kind);
    if (!clientId) throw new Error(NO_CLIENT_ID);
    const deps = { clientSecret: signIn.googleClientSecret(), fetch: signIn.fetch, now: signIn.now() };
    // Only a refused or unreadable answer means the sign-in is gone; an unreachable provider is like an unreachable server.
    const accessToken = await accessTokenFor(kind, clientId, secret, deps).catch((e: unknown) => {
      throw new Error(e instanceof ProviderUnreachable ? UNREACHABLE : SIGN_IN_AGAIN);
    });
    [host, port, auth] = [PROVIDERS[kind].host, PROVIDERS[kind].port, { user: mailbox.address, accessToken }];
  }
  let client: C | undefined;
  try {
    client = newClient({
      host,
      port,
      // 993 is TLS from the first byte; any other port must upgrade with STARTTLS before the password is sent, or connect() fails.
      ...(port === 993 ? { secure: true } : { secure: false, doSTARTTLS: true }),
      tls: { rejectUnauthorized: true },
      // ID tells the server ImapFlow's name and version only: false drops the default vendor, support URL and OS fields.
      clientInfo: { vendor: false, "support-url": false, os: false, "os-version": false },
      disableCompression: true, // COMPRESS=DEFLATE over Bun's zlib is untested against a live server
      auth,
      logger: false, // its default logger writes protocol traffic
      // Well inside the collector's 120 seconds.
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    await client.connect();
  } catch (e) {
    client?.close();
    const err = plain(e);
    throw kind !== "password" && err.message === REFUSED ? new Error(SIGN_IN_AGAIN) : err;
  }
  return client;
}

export function imapOpener(newClient: (options: ImapFlowOptions) => ImapClient, signIn: SignIn): OpenSession {
  return async (mailbox, secret) => session(await connectClient(newClient, signIn, mailbox, secret));
}

function session(c: ImapClient): ImapSession {
  const examine = (path: string) => c.mailboxOpen(path, { readOnly: true }); // EXAMINE: the server allows no change
  // A server over its message limit (RFC 9738) answers for the highest uids only and says so; ImapFlow passes that
  // on only as this event. A cut inbox answer must fail the read: uids left out would read as mail that left the
  // inbox, or the cursor would jump past mail never read. A cut answer that holds the newest uids asked for is fine.
  let cut = false;
  c.on("messageLimit", () => { cut = true; });
  const whole = <T>(answer: T) => {
    if (cut) throw new Error("answer cut at the message limit");
    return answer;
  };
  const search = async (query: SearchObject, cutIsFine = false) => {
    cut = false;
    const uids = await c.search(query, { uid: true });
    if (!uids) throw new Error("search refused");
    return (cutIsFine ? uids : whole(uids)).sort((a, b) => a - b);
  };
  // One UID FETCH per packed set, never more uids than the advertised limit, so no command line grows with the
  // number of uids and no answer is cut.
  async function* fetchUids(uids: number[], query: { flags?: true; source?: { maxLength: number }; headers?: string[] }, cutIsFine = false) {
    const sorted = [...new Set(uids)].sort((a, b) => a - b);
    const per = c.messageLimit || sorted.length || 1;
    for (let i = 0; i < sorted.length; i += per) {
      for (const set of uidSets(sorted.slice(i, i + per))) {
        cut = false;
        yield* c.fetch(set, { uid: true, ...query }, { uid: true });
        if (!cutIsFine) whole(null);
      }
    }
  }
  // An EXISTS count can be missing (select.js leaves it unset when the server sends none it can read): only a
  // count of 0 is an empty folder.
  const empty = async (path: string) => (await examine(path)).exists === 0;

  // The lowest BATCH uids above the cursor. Under an advertised limit the search walks uid windows no wider than
  // the limit, so none can be cut; without one, or without UIDNEXT to stop at, it is one "n:*" search.
  // "n:*" answers the newest message even when its uid is below n, hence the filter.
  async function newUids(after: number, uidNext: number | undefined): Promise<number[]> {
    const limit = c.messageLimit;
    if (!limit || !uidNext) return (await search({ uid: `${after + 1}:*` })).filter((uid) => uid > after).slice(0, BATCH);
    const found: number[] = [];
    // shortcut: a gap of many windows above the cursor costs one search each, upgrade to ESEARCH MIN if that is ever slow.
    for (let from = after + 1; from < uidNext && found.length < BATCH; from += limit) {
      found.push(...(await search({ uid: `${from}:${Math.min(from + limit, uidNext) - 1}` })));
    }
    return found.slice(0, BATCH);
  }

  // Each inbox call selects the inbox itself: sentReplyTargets leaves the Sent folder selected.
  return {
    inbox: () => safe(async () => {
      const { uidValidity } = await examine("INBOX");
      if (!uidValidity) throw new Error("no uidvalidity");
      return { uidValidity: Number(uidValidity) };
    }),

    recentUids: (since, max) => safe(async () => {
      if (await empty("INBOX")) return [];
      // A cut search holds the newest uids, which is what is asked for here.
      return (await search(since.getTime() > 0 ? { since } : { all: true }, true)).slice(-max);
    }),

    async *fetch(wanted) {
      try {
        const { exists, uidNext } = await examine("INBOX");
        if (exists === 0) return;
        // The collector's cursor stops at the last uid read, so the rest come next run.
        const uids = Array.isArray(wanted) ? wanted : await newUids(wanted.after, uidNext);
        const keep = new Set(uids);
        // ImapFlow sends BODY.PEEK[]<0.SOURCE_CAP>: PEEK leaves \Seen unset.
        for await (const m of fetchUids(uids, { flags: true, source: { maxLength: SOURCE_CAP } })) {
          if (!m.source || !keep.has(m.uid)) continue;
          yield { uid: m.uid, flags: [...(m.flags ?? [])], source: m.source };
        }
      } catch (e) {
        throw plain(e);
      }
    },

    inboxFlags: (uids) => safe(async () => {
      const flags = new Map<number, string[]>();
      if (uids.length === 0) return flags;
      // No early return on an empty-looking inbox: an empty map marks every open conversation handled elsewhere.
      await examine("INBOX");
      const asked = new Set(uids);
      for await (const m of fetchUids(uids, { flags: true })) {
        if (asked.has(m.uid)) flags.set(m.uid, [...(m.flags ?? [])]);
      }
      return flags;
    }),

    sentReplyTargets: (since) => safe(async () => {
      const targets = new Set<string>();
      const sent = (await c.list()).find((f) => f.specialUse === "\\Sent");
      if (!sent) return targets;
      if (await empty(sent.path)) return targets;
      // A day earlier: SINCE compares calendar days, and the server's day may start before the UTC one ImapFlow sends.
      // A cut answer keeps the newest sent mail; a reply it leaves out only leaves a conversation open.
      const uids = await search({ since: new Date(Math.max(since.getTime(), Date.now() - 30 * DAY) - DAY) }, true);
      for await (const m of fetchUids(uids, { headers: ["in-reply-to"] }, true)) {
        // The same parser that stores inbox Message-IDs, so both sides are bare in the same way.
        const id = m.headers && (await parseMail(m.headers, { id: "", date: since })).inReplyTo;
        if (id) targets.add(id);
      }
      return targets;
    }),

    sentMail: (cursor, since, max) => safe(async () => {
      const sent = (await c.list()).find((f) => f.specialUse === "\\Sent");
      if (!sent) return null;
      const { uidValidity, uidNext, exists } = await examine(sent.path);
      if (!uidValidity) throw new Error("no uidvalidity");
      const validity = Number(uidValidity);
      // UIDNEXT is the next uid to be given, so the newest existing one is uidNext - 1; without it, ask for the newest.
      const next = uidNext ?? (exists === 0 ? 1 : Math.max(0, ...(await search({ uid: "*" }, true))) + 1);
      if (exists === 0) return { uidValidity: validity, uidNext: next, mail: [] };
      // A day earlier, as in sentReplyTargets. A cut search keeps the newest uids, which is what the first read wants.
      const uids = !cursor || cursor.uidValidity !== validity
        ? (await search({ since: new Date(since.getTime() - DAY) }, true)).slice(-max)
        : await newUids(cursor.after, uidNext);
      const mail: { uid: number; source: Buffer }[] = [];
      const keep = new Set(uids);
      for await (const m of fetchUids(uids, { source: { maxLength: SOURCE_CAP } })) {
        if (m.source && keep.has(m.uid)) mail.push({ uid: m.uid, source: m.source });
      }
      return { uidValidity: validity, uidNext: next, mail };
    }),

    async close() {
      try {
        await c.logout();
      } catch {
        /* the socket is closed below either way */
      } finally {
        c.close();
      }
    },
  };
}

export const openImapSession = (signIn: SignIn): OpenSession => imapOpener((options) => {
  const client = new ImapFlow(options);
  // An error after connect closes the connection and fails the pending call; left unheard, it would crash the core.
  client.on("error", () => {});
  return client;
}, signIn);
