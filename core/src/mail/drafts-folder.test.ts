import { expect, spyOn, test } from "bun:test";
import type { ImapFlowOptions } from "imapflow";
import type { MailboxRow } from "../db/schema";
import { draftAppender, draftsPath, NO_DRAFTS, NOT_ACCEPTED, type DraftClient } from "./drafts-folder";
import { OTHER, REFUSED, UNREACHABLE, type SignIn } from "./imap";

const RAW = Buffer.from("From: jo@example.test\r\nTo: sam@example.test\r\nSubject: Re: Hello\r\n\r\nThanks.");
const signIn: SignIn = { clientId: () => "cid", googleClientSecret: () => "made-up-client-secret", now: () => new Date() };
const box: MailboxRow = {
  id: "m1", address: "jo@example.test", label: "Harbour", area: "Events", kind: "password",
  host: "imap.example.test", port: 993, added_at: 0, cursor_uid: null, uid_validity: null, sent_cursor_uid: null, sent_uid_validity: null, sent_read_at: null,
};
const folder = (path: string, o: { name?: string; parentPath?: string; specialUse?: string; specialUseSource?: string } = {}) => ({
  path, name: o.name ?? path, parentPath: o.parentPath ?? "",
  ...(o.specialUse ? { specialUse: o.specialUse, specialUseSource: o.specialUseSource ?? "extension" } : {}),
});

type Folders = ReturnType<typeof folder>[];
// A stand-in for ImapFlow that records every call; list() answers with `folders`.
function fake(o: { folders?: Folders; appended?: false; connectError?: Error; listError?: Error; appendError?: Error; logoutError?: Error } = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const client = {
    on() { calls.push({ method: "on", args: [] }); return client; },
    async connect() { calls.push({ method: "connect", args: [] }); if (o.connectError) throw o.connectError; },
    async list() { calls.push({ method: "list", args: [] }); if (o.listError) throw o.listError; return o.folders ?? [folder("INBOX"), folder("Drafts")]; },
    async append(...args: unknown[]) {
      calls.push({ method: "append", args });
      if (o.appendError) throw o.appendError;
      return o.appended ?? { destination: "Drafts", uid: 1 };
    },
    async logout() { calls.push({ method: "logout", args: [] }); if (o.logoutError) throw o.logoutError; },
    close() { calls.push({ method: "close", args: [] }); },
  } as unknown as DraftClient;
  let options: ImapFlowOptions | undefined;
  const append = draftAppender((opts) => { options = opts; return client; }, signIn);
  return { calls, append, get options() { return options; }, names: () => calls.map((c) => c.method) };
}

test("draftsPath takes the folder marked \\Drafts, else a top-level Drafts, else none", () => {
  expect(draftsPath([{ path: "INBOX", name: "INBOX", parentPath: "" }, { path: "[Gmail]/Drafts", name: "Drafts", parentPath: "[Gmail]", specialUse: "\\Drafts", specialUseSource: "extension" }])).toBe("[Gmail]/Drafts");
  expect(draftsPath([{ path: "drafts", name: "drafts", parentPath: "" }])).toBe("drafts");
  expect(draftsPath([{ path: "Archive/Drafts", name: "Drafts", parentPath: "Archive" }])).toBeNull();
  // ImapFlow also sets specialUse from a folder's name at any depth: only the server's own mark counts.
  const byName = { specialUse: "\\Drafts", specialUseSource: "name" };
  expect(draftsPath([folder("Archive/Drafts", { name: "Drafts", parentPath: "Archive", ...byName })])).toBeNull();
  expect(draftsPath([folder("Clients/Draft", { name: "Draft", parentPath: "Clients", ...byName })])).toBeNull();
  expect(draftsPath([folder("X", { name: "X", specialUse: "\\Drafts", specialUseSource: "user" })])).toBeNull();
  // Hosted servers keep the owner's folders under INBOX.
  expect(draftsPath([folder("INBOX"), folder("INBOX.Drafts", { name: "Drafts", parentPath: "INBOX", ...byName })])).toBe("INBOX.Drafts");
  expect(draftsPath([folder("inbox/DRAFTS", { name: "DRAFTS", parentPath: "inbox" })])).toBe("inbox/DRAFTS");
  expect(draftsPath([folder("INBOX.Work.Drafts", { name: "Drafts", parentPath: "INBOX.Work" })])).toBeNull();
  // The marked folder wins over a top-level one that is not marked.
  expect(draftsPath([folder("Drafts"), folder("Entwürfe", { specialUse: "\\Drafts" })])).toBe("Entwürfe");
});

test("a draft is appended once, to the Drafts folder, flagged as a seen draft", async () => {
  const f = fake();
  await f.append(box, "hunter2-app-password", RAW);
  const appends = f.calls.filter((c) => c.method === "append");
  expect(appends).toEqual([{ method: "append", args: ["Drafts", RAW, ["\\Draft", "\\Seen"]] }]);
  expect(f.names().slice(-2)).toEqual(["logout", "close"]);
  expect(f.names().indexOf("list")).toBeLessThan(f.names().indexOf("append"));
});

test("no Drafts folder: nothing is appended", async () => {
  const f = fake({ folders: [folder("INBOX"), folder("Archive/Drafts", { name: "Drafts", parentPath: "Archive" })] });
  await expect(f.append(box, "secret", RAW)).rejects.toThrow(NO_DRAFTS);
  expect(f.names()).not.toContain("append");
  expect(f.names().slice(-2)).toEqual(["logout", "close"]);
});

test("a refused append says the server did not accept the draft", async () => {
  const refused = fake({ appended: false });
  await expect(refused.append(box, "secret", RAW)).rejects.toThrow(NOT_ACCEPTED);
  expect(refused.names().slice(-2)).toEqual(["logout", "close"]);

  const SERVER_TEXT = "NO [OVERQUOTA] mailbox for jo@example.test is full";
  for (const o of [{ appendError: new Error(SERVER_TEXT) }, { listError: new Error(SERVER_TEXT) }]) {
    const f = fake(o);
    const error = await f.append(box, "secret", RAW).catch((e: Error) => e);
    expect((error as Error).message).toBe(NOT_ACCEPTED);
    expect((error as Error).cause).toBeUndefined();
    expect(f.names().slice(-2)).toEqual(["logout", "close"]);
  }
});

test("a failed append logs one line with the error's name and IMAP code, never its message", async () => {
  const SERVER_TEXT = "NO [OVERQUOTA] mailbox for jo@example.test is full";
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await fake({ appendError: Object.assign(new Error(SERVER_TEXT), { serverResponseCode: "OVERQUOTA" }) }).append(box, "secret", RAW).catch(() => {});
    await fake({ listError: Object.assign(new TypeError(SERVER_TEXT), { code: "NoConnection" }) }).append(box, "secret", RAW).catch(() => {});
    expect(log.mock.calls).toEqual([["vesper-core: put in Drafts failed: Error OVERQUOTA"], ["vesper-core: put in Drafts failed: TypeError NoConnection"]]);
    for (const [line] of log.mock.calls) {
      expect(line).toMatch(/^vesper-core: put in Drafts failed: \w+( \w+)?$/);
      expect(line).not.toContain("mailbox for");
      expect(line).not.toContain("jo@example.test");
    }
  } finally {
    log.mockRestore();
  }
});

test("an error from logout does not replace the real error", async () => {
  const f = fake({ appended: false, logoutError: new Error("socket gone") });
  await expect(f.append(box, "secret", RAW)).rejects.toThrow(NOT_ACCEPTED);
  expect(f.names().slice(-2)).toEqual(["logout", "close"]);
  // And a failed logout after a good append is not a failed draft.
  const ok = fake({ logoutError: new Error("socket gone") });
  await ok.append(box, "secret", RAW);
  expect(ok.names().slice(-2)).toEqual(["logout", "close"]);
});

test("a refused password keeps the reader's sentence", async () => {
  const f = fake({ connectError: Object.assign(new Error("NO [AUTHENTICATIONFAILED] bad for jo@example.test"), { authenticationFailed: true }) });
  await expect(f.append(box, "wrong", RAW)).rejects.toThrow(REFUSED);
  expect(f.names()).toEqual(["connect", "close"]); // connectClient's own cleanup; no list, no append
  const down = fake({ connectError: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  await expect(down.append(box, "secret", RAW)).rejects.toThrow(UNREACHABLE);
  const odd = fake({ connectError: new Error("boom") });
  await expect(odd.append(box, "secret", RAW)).rejects.toThrow(OTHER);
});

test("it connects as the reader does: TLS, no logging, short timeouts, a missing password stops it", async () => {
  const f = fake();
  await f.append(box, "secret", RAW);
  expect(f.options).toMatchObject({ host: "imap.example.test", port: 993, secure: true, logger: false, tls: { rejectUnauthorized: true }, auth: { user: "jo@example.test", pass: "secret" } });
  const none = fake();
  await expect(none.append(box, "", RAW)).rejects.toThrow("I do not have the password for this mailbox.");
  expect(none.calls).toEqual([]);
});

// Every way to reach append: client.append(...), client["append"](...) and client['append'](...).
const appends = (src: string) => src.match(/\.append\b|\[\s*(["'`])append\1\s*\]/g)?.length ?? 0;

test("the append guard sees dot and bracket calls, and nothing that only starts with append", () => {
  for (const call of ['client.append(path, raw)', 'client["append"](path, raw)', "client['append'](path, raw)", "client [ 'append' ] (path)"]) expect(appends(call)).toBe(1);
  for (const other of ["list.appendChild(node)", 'client["appendix"]', "const append = 1;", '"append"']) expect(appends(other)).toBe(0);
});

test("the Drafts module calls no other writing method and opens no folder", async () => {
  const src = await Bun.file(new URL("./drafts-folder.ts", import.meta.url)).text();
  expect(appends(src)).toBe(1);
  for (const banned of ["messageFlagsAdd", "messageFlagsRemove", "messageFlagsSet", "messageMove", "messageCopy", "messageDelete", "mailboxCreate", "mailboxDelete", "mailboxOpen"]) expect(src).not.toContain(banned);
});

test("only the core's startup and the API import the Drafts module, and nothing else appends", async () => {
  const root = new URL("..", import.meta.url).pathname; // core/src
  const importers: string[] = [];
  const appenders: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan({ cwd: root })) {
    if (file.endsWith(".test.ts")) continue;
    const src = await Bun.file(`${root}/${file}`).text();
    if (src.includes("drafts-folder")) importers.push(file);
    if (appends(src) > 0) appenders.push(file);
  }
  const allowed = ["main.ts", "api.ts", "mail/drafts-folder.ts"];
  for (const file of importers) expect(allowed).toContain(file);
  expect(appenders).toEqual(["mail/drafts-folder.ts"]);
});
