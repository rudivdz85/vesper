import type { ImapSession, OpenSession } from "./collect";

// An in-memory inbox behind the ImapSession interface, for tests and the seed script.
export function fakeSession() {
  let nextUid = 1;
  const inbox = new Map<number, { date: Date; flags: string[]; source: Buffer }>();
  const sent: { inReplyTo: string; date: Date }[] = [];
  const outbox = new Map<number, { date: Date; source: Buffer }>(); // the Sent folder's messages
  let nextSentUid = 1;
  let hasSent = true;
  const sorted = (uids: Iterable<number>) => [...uids].sort((a, b) => a - b);

  const session: ImapSession = {
    inbox: async () => ({ uidValidity: fake.uidValidity }),
    recentUids: async (since, max) => sorted([...inbox].filter(([, m]) => m.date >= since).map(([uid]) => uid)).slice(-max),
    async *fetch(uids) {
      for (const uid of sorted(Array.isArray(uids) ? uids : [...inbox.keys()].filter((u) => u > uids.after))) {
        const m = inbox.get(uid);
        if (!m) continue;
        fake.fetched.push(uid);
        yield { uid, flags: [...m.flags], source: m.source };
      }
    },
    inboxFlags: async (uids) => new Map(uids.filter((u) => inbox.has(u)).map((u) => [u, [...inbox.get(u)!.flags]])),
    sentReplyTargets: async (since) => new Set(sent.filter((s) => s.date >= since).map((s) => s.inReplyTo)),
    sentMail: async (cursor, since, max) => {
      if (!hasSent) return null;
      const again = !cursor || cursor.uidValidity !== fake.sentUidValidity;
      const uids = again ? sorted([...outbox].filter(([, m]) => m.date >= since).map(([uid]) => uid)).slice(-max) : sorted(outbox.keys()).filter((u) => u > cursor.after);
      fake.sentFetched.push(...uids);
      return { uidValidity: fake.sentUidValidity, uidNext: nextSentUid, mail: uids.map((uid) => ({ uid, source: outbox.get(uid)!.source })) };
    },
    close: async () => { fake.closed++; },
  };

  const fake = {
    uidValidity: 1,
    fetched: [] as number[], // every uid fetched, in order
    closed: 0,
    sentUidValidity: 1,
    sentFetched: [] as number[], // every Sent uid handed out, in order
    session,
    open: (async () => session) as OpenSession,
    /** Delivers a message to the inbox; `date` is the server's arrival date. Returns its uid. */
    add(source: Buffer, date: Date, flags: string[] = []): number {
      inbox.set(nextUid, { date, flags: [...flags], source });
      return nextUid++;
    },
    flag(uid: number, flag: string) { inbox.get(uid)?.flags.push(flag); },
    remove(uid: number) { inbox.delete(uid); },
    /** Records a Sent message replying to `inReplyTo` (a bare Message-ID). */
    reply(inReplyTo: string, date: Date) { sent.push({ inReplyTo, date }); },
    /** Delivers a message to the Sent folder; `date` is the server's date for it. Returns its uid. */
    addSent(source: Buffer, date: Date): number {
      outbox.set(nextSentUid, { date, source });
      return nextSentUid++;
    },
    sentUids: () => sorted(outbox.keys()),
    /** The Sent folder's uid validity goes up and its messages get new uids. */
    renumberSent() {
      fake.sentUidValidity++;
      const all = sorted(outbox.keys()).map((u) => outbox.get(u)!);
      outbox.clear();
      nextSentUid += 100; // uids are never reused
      for (const m of all) outbox.set(nextSentUid++, m);
    },
    /** The mailbox has no folder marked \\Sent. */
    noSent() { hasSent = false; },
    /** The server renumbers: uidValidity goes up and every message gets a new uid, counting from `from`. */
    renumber(from = nextUid) {
      fake.uidValidity++;
      const all = sorted(inbox.keys()).map((u) => inbox.get(u)!);
      inbox.clear();
      nextUid = from;
      for (const m of all) inbox.set(nextUid++, m);
    },
  };
  return fake;
}
