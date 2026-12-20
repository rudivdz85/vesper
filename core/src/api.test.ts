import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { simpleParser } from "mailparser";
import { createApi, type ApiDeps } from "./api";
import { ASK_SENTENCES, AskBusy, CHANGE_SENTENCES, ChangeStale, type Asker, type AskTurn } from "./ask/ask";
import { nextBriefAt } from "./brief";
import type { Db } from "./db/open";
import { calendar_events, corrections, drafts, interrupts, items, jobs, learned_rules, mailboxes, messages, reviews, sender_rules, sent_mail, sources, writing } from "./db/schema";
import { testDb } from "./db/testing";
import { createEvents, type Events, type VesperEvent } from "./events";
import { createSecrets, type Secrets } from "./secrets";
import { getSettings, putSettings } from "./settings";
import { NotConfigured } from "./tasks/todohd";
import type { TodoClient, TodoTask } from "./tasks/types";
import { APPS } from "./apps/apps";
import { AppError, appSentences, type AppClient } from "./apps/client";

const at = (s: string) => {
  const [d, t] = s.includes(" ") ? s.split(" ") : ["2026-12-14", s];
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = t!.split(":").map(Number);
  return new Date(y!, mo! - 1, da!, h!, mi!);
};
const ms = (s: string) => at(s).getTime();
const now = at("10:00");

// uiDir sits one level below a folder that holds a file that must never be served.
const tmp = mkdtempSync(join(tmpdir(), "vesper-api-"));
const uiDir = join(tmp, "ui");
mkdirSync(uiDir);
writeFileSync(join(uiDir, "index.html"), "<p>panel</p>");
writeFileSync(join(tmp, "package.json"), "outside-ui");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let db: Db, secrets: Secrets, seen: VesperEvent[], live: number, calls: { complete: string[]; add: [string, string][] };
let app: ReturnType<typeof createApi>;
// A token endpoint that grants a made-up refresh token. No real provider is ever called.
let tokenCalls: string[] = [];
const REFRESH = "made-up-refresh-token";
const tokenFetch = (async (url: string | URL) => {
  tokenCalls.push(String(url));
  return new Response(JSON.stringify({ access_token: "made-up-access", token_type: "Bearer", expires_in: 3600, refresh_token: REFRESH }), { status: 200 });
}) as unknown as typeof fetch;
const mailId = "mail:m1:abc", taskId = "todohd:t-repeat", onceId = "todohd:t-once";
const auth = { Authorization: "Bearer t" };

function task(id: string): TodoTask {
  return { id, content: id, project: "Admin", priority: 2, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null };
}

// The routes are tested against fakes whose behaviour each test sets; no model or Truth is ever reached.
const KEY = "made-up-truth-key";
let appended: [string, string, Buffer][], appendFn: () => Promise<void>;
let decideFn: (id: string, confirm: boolean) => Promise<AskTurn>, decided: [string, boolean][];
let askFn: (question: string) => Promise<AskTurn>, linkFn: (code: string) => Promise<string>, asked: string[], openIds: (string | undefined)[];
const asker: Asker = { ask: (q, open) => { asked.push(q); openIds.push(open); return askFn(q); }, decide: (id, confirm) => { decided.push([id, confirm]); return decideFn(id, confirm); }, state: () => ({ turns: [], pending: "Is the crew early?" }) };
const apps = [{ app: APPS[0]!, link: (code: string) => linkFn(code) } as AppClient];
const { CODE_REFUSED, DOWN: TRUTH_DOWN } = appSentences(APPS[0]!);
const turn = (question: string): AskTurn => ({ question, answer: "Yes.", sources: ["mail"], items: [], drafted: [] });

// The spy never reaches a mail server: it records the mailbox's id, the secret and the raw message.
const appendSpy: ApiDeps["appendDraft"] = async (mailbox, secret, raw) => { appended.push([mailbox.id, secret, raw]); await appendFn(); };

function setup(todo: Partial<TodoClient> = {}) {
  asked = [];
  openIds = [];
  appended = [];
  appendFn = async () => {};
  askFn = async (q) => turn(q);
  decided = [];
  decideFn = async (_id, confirm) => turn(confirm ? "Assign task" : "Not now");
  linkFn = async () => KEY;
  db = testDb();
  db.insert(mailboxes).values({ id: "m1", address: "jo@example.test", label: "Harbour", area: "Studio", kind: "password", added_at: 0 }).run();
  db.insert(items).values([
    { id: mailId, kind: "mail", source_id: "mail:m1", area: "Studio", title: "Load-in on Saturday", from_name: "Sam Okafor", from_address: "sam@example.test",
      last_activity_at: ms("09:00"), sort_kind: "info", urgency: "whenever", summary: "Crew before noon.", confidence: 0.9, sorted_at: ms("09:00") },
    { id: taskId, kind: "task", source_id: "todohd", area: "Studio", title: "Water the plants", last_activity_at: ms("08:00"), task_json: task("t-repeat") },
    { id: onceId, kind: "task", source_id: "todohd", area: "Studio", title: "Send the invoice", last_activity_at: ms("08:00"), task_json: task("t-once") },
  ]).run();
  const msg = { item_id: mailId, mailbox_id: "m1", from_address: "sam@example.test", subject: "Load-in on Saturday", attachments: [], flags: [] };
  db.insert(messages).values([
    { ...msg, uid: 2, message_id: "b@example.test", from_name: "Sam Okafor", received_at: ms("09:00"), text: null },
    { ...msg, uid: 1, message_id: "a@example.test", from_name: "Sam Okafor", received_at: ms("08:30"), text: "Can the crew come early?" },
  ]).run();
  db.insert(interrupts).values({ item_id: mailId, sent_at: ms("09:01") }).run();
  db.insert(sources).values({ id: "mail:m1", label: "Harbour", last_ok_at: ms("09:00") }).run();

  const events = createEvents();
  seen = [];
  events.subscribe((e) => seen.push(e));
  live = 0;
  const counted: Events = { emit: events.emit, subscribe(fn) { live++; const off = events.subscribe(fn); return () => { live--; off(); }; } };
  secrets = createSecrets({});
  calls = { complete: [], add: [] };
  const client: TodoClient = {
    fetchTasks: async () => ({ open: [], completed: [] }),
    addTask: async (content, description) => { calls.add.push([content, description]); return { id: "new" }; },
    completeTask: async (id) => { calls.complete.push(id); return id === "t-repeat" ? "recurring" : "ok"; },
    ...todo,
  };
  tokenCalls = [];
  app = createApi({ token: "t", db, events: counted, secrets, todo: client, asker, apps, uiDir, now: () => now, fetch: tokenFetch, appendDraft: appendSpy });
}
beforeEach(() => setup());

const send = (method: string) => (path: string, body: unknown) =>
  app.request(path, { method, headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const post = send("POST"), put = send("PUT");
const del = (path: string) => app.request(path, { method: "DELETE", headers: auth });
const getJson = async (path: string) => (await app.request(path, { headers: auth })).json();
const get = (db: Db, id: string) => db.select().from(items).where(eq(items.id, id)).get()!;
const dumpDb = (db: Db) => JSON.stringify(
  db.all<{ name: string }>(sql`select name from sqlite_master where type = 'table'`).map((t) => db.all(sql.raw(`select * from "${t.name}"`))),
);

test("every /api route needs the token", async () => { for (const p of ["/api/view", "/api/settings", "/api/mailboxes", "/api/events"]) expect((await app.request(p)).status).toBe(401); });
test("a wrong bearer value is refused, and only /api/events takes the token in the query", async () => {
  for (const Authorization of ["Bearer x", "Bearer ", "", "t", "Bearer t extra"]) {
    expect((await app.request("/api/health", { headers: { Authorization } })).status).toBe(401);
  }
  expect((await app.request("/api/view?token=t")).status).toBe(401);
  expect((await app.request("/api/events?token=x")).status).toBe(401);
  const ok = await app.request("/api/health", { headers: auth });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ ok: true });
});
test("events accept the token in the query", async () => {
  const res = await app.request("/api/events?token=t");
  expect(res.status).toBe(200);
  await res.body?.cancel();
});
test("events stream named events as JSON and unsubscribe when the client goes away", async () => {
  const res = await app.request("/api/events?token=t");
  expect(res.headers.get("Content-Type")).toBe("text/event-stream");
  const reader = res.body!.getReader();
  await Bun.sleep(0);
  expect(live).toBe(1);
  await post(`/api/items/${mailId}/action`, { action: "done" });
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('event: view\ndata: {"type":"view"}\n\n');
  await reader.cancel();
  await Bun.sleep(0);
  expect(live).toBe(0);
});

test("the event stream turns off the server's idle timeout for itself only", async () => {
  const timeouts: [string, number][] = [];
  const server = { timeout: (req: Request, seconds: number) => { timeouts.push([new URL(req.url).pathname, seconds]); } };
  await app.request("/api/view", { headers: auth }, server);
  const res = await app.request("/api/events?token=t", {}, server);
  expect(timeouts).toEqual([["/api/events", 0]]);
  await res.body?.cancel();
});
test("static files are served from uiDir without a token", async () => {
  const res = await app.request("/");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("<p>panel</p>");
  expect((await app.request("/missing.js")).status).toBe(404);
});
test("a path that tries to leave uiDir is not served", async () => {
  for (const p of ["/..%2f..%2fpackage.json", "/..%2fpackage.json", "/../package.json", "/%2e%2e/package.json", "/..\\package.json"]) {
    const res = await app.request(p);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("outside-ui");
  }
});

test("a NUL in a static path is a plain 404 and nothing is logged", async () => {
  const log = spyOn(console, "error");
  try {
    const res = await app.request("/index.html%00.js");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

test("a mailbox body with a password is refused", async () => expect((await post("/api/mailboxes", { address: "a@example.test", password: "x" })).status).toBe(400));
test("a mailbox body with a secret is refused and nothing is stored", async () => {
  const res = await post("/api/mailboxes", { address: "a@example.test", label: "Dock", area: "Studio", kind: "password", host: "imap.example.test", port: 993, secret: "hunter2" });
  expect(res.status).toBe(400);
  expect(await res.text()).not.toContain("hunter2");
  expect(db.select().from(mailboxes).all()).toHaveLength(1);
});
test("a mailbox is added with a generated id and a lower-cased address", async () => {
  const res = await post("/api/mailboxes", { address: "Lee@Example.TEST", label: "Dock", area: "Studio", kind: "password", host: "imap.example.test", port: 993 });
  expect(res.status).toBe(201);
  const row = await res.json();
  expect(row.address).toBe("lee@example.test");
  expect(row.id).not.toBe("");
  expect((await getJson("/api/mailboxes")).map((m: { id: string }) => m.id)).toEqual(["m1", row.id]);
  expect(seen).toContainEqual({ type: "view" });
});
test("deleting a mailbox removes its items, messages, interrupts, source and secret, and keeps corrections", async () => {
  secrets.set("mail:m1", "pw-one");
  await post(`/api/items/${mailId}/action`, { action: "needed" });
  const sentRow = (mailbox_id: string, uid: number) => ({ mailbox_id, uid, message_id: `s${uid}@example.test`, from_address: "jo@example.test", to_addresses: [], subject: "Re", sent_at: 1, text: "Sent" });
  db.insert(sent_mail).values([sentRow("m1", 1), sentRow("m2", 2)]).run();
  db.insert(writing).values([{ mailbox_id: "m1", note: "a" }, { mailbox_id: "m2", note: "b" }]).run();
  db.insert(drafts).values([
    { item_id: mailId, answers_message_id: "b@example.test", body: "Draft", written_at: 1 },
    { item_id: taskId, answers_message_id: "t", body: "Not this mailbox's", written_at: 1 },
  ]).run();
  expect((await del("/api/mailboxes/m1")).status).toBe(200);
  expect(db.select().from(drafts).all().map((d) => d.item_id)).toEqual([taskId]);
  expect(db.select().from(sent_mail).all().map((r) => r.mailbox_id)).toEqual(["m2"]);
  expect(db.select().from(writing).all().map((r) => r.mailbox_id)).toEqual(["m2"]);
  expect(db.select().from(mailboxes).all()).toEqual([]);
  expect(db.select().from(items).all().map((i) => i.id).sort()).toEqual([onceId, taskId]);
  expect(db.select().from(messages).all()).toEqual([]);
  expect(db.select().from(interrupts).all()).toEqual([]);
  expect(db.select().from(sources).all()).toEqual([]);
  expect(secrets.get("mail:m1")).toBeUndefined();
  expect(db.select().from(corrections).all()).toHaveLength(1);
});

test("secrets are never stored", async () => {
  expect((await put("/api/secrets/anthropic", { value: "sk-test" })).status).toBe(204);
  expect(secrets.get("anthropic")).toBe("sk-test");
  expect(dumpDb(db)).toContain("Load-in on Saturday"); // the dump does read the stored rows
  expect(dumpDb(db)).not.toContain("sk-test");
  for (const p of ["/api/view", "/api/settings", "/api/mailboxes"]) expect(await (await app.request(p, { headers: auth })).text()).not.toContain("sk-test");
  expect((await getJson("/api/view")).alerts).not.toContain("I have no AI key. Add one in Settings.");
  expect((await del("/api/secrets/anthropic")).status).toBe(204);
  expect(secrets.get("anthropic")).toBeUndefined();
});
test("an unknown secret key is refused", async () => {
  for (const key of ["openai", "mail:nope", "mail:"]) expect((await put(`/api/secrets/${key}`, { value: "x" })).status).toBe(400);
  expect((await put("/api/secrets/anthropic", { value: "" })).status).toBe(400);
  expect((await put("/api/secrets/mail:m1", { value: "pw" })).status).toBe(204);
  expect((await put("/api/secrets/todohd", { value: "pw" })).status).toBe(204);
  expect((await put("/api/secrets/truth", { value: "pw" })).status).toBe(204);
  expect((await put("/api/secrets/dynasty", { value: "pw" })).status).toBe(204);
  expect((await put("/api/secrets/google_client_secret", { value: "pw" })).status).toBe(204);
});

test("done on a repeating task explains itself", async () => {
  const res = await post(`/api/items/${taskId}/action`, { action: "done" });   // fake todo returns "recurring"
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "This task repeats. Complete it in TodoHD." });
  expect(get(db, taskId).state).toBe("open");
});
test("done on a task completes it in TodoHD by the task's own id", async () => {
  expect((await post(`/api/items/${onceId}/action`, { action: "done" })).status).toBe(200);
  expect(calls.complete).toEqual(["t-once"]);
  expect(get(db, onceId).state).toBe("done");
  expect(get(db, onceId).state_changed_at).toBe(now.getTime());
});
test("when TodoHD cannot be reached the answer is 502 and nothing changes", async () => {
  const fail = async () => { throw new Error("TodoHD is not connected"); };
  setup({ completeTask: fail, addTask: fail });
  for (const [id, action] of [[onceId, "done"], [mailId, "add_task"]] as const) {
    const res = await post(`/api/items/${id}/action`, { action });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "I could not reach TodoHD. Nothing was changed." });
  }
  expect(get(db, onceId).state).toBe("open");
  expect(get(db, mailId).task_added_at).toBeNull();
  expect(seen).toEqual([]);
});
test("mail-only actions are refused on a task", async () => {
  for (const action of ["not_needed", "needed", "add_task"]) expect((await post(`/api/items/${taskId}/action`, { action })).status).toBe(400);
  expect(get(db, taskId).pinned).toBe(0);
  expect(db.select().from(corrections).all()).toEqual([]);
});
test("an unknown action is a 400 and an unknown item a 404", async () => {
  expect((await post(`/api/items/${mailId}/action`, { action: "archive" })).status).toBe(400);
  expect((await post("/api/items/nope/action", { action: "done" })).status).toBe(404);
  expect((await app.request("/api/items/nope", { headers: auth })).status).toBe(404);
});
test("done on mail marks it done and emits view", async () => {
  expect((await post(`/api/items/${mailId}/action`, { action: "done" })).status).toBe(200);
  expect(get(db, mailId).state).toBe("done");
  expect(seen).toEqual([{ type: "view" }]);
});
test("later hides until the next brief", async () => {
  expect((await post(`/api/items/${mailId}/action`, { action: "later" })).status).toBe(200);
  const row = get(db, mailId);
  expect(row.state).toBe("later");
  expect(row.later_until).toBe(nextBriefAt(now, getSettings(db)).getTime());
  expect(row.later_until).toBe(ms("18:00"));
});
test("add_task sends the title and summary to TodoHD and records it", async () => {
  expect((await post(`/api/items/${mailId}/action`, { action: "add_task" })).status).toBe(200);
  expect(calls.add).toEqual([["Load-in on Saturday", "Crew before noon."]]);
  expect(get(db, mailId).task_added_at).toBe(now.getTime());
  expect(get(db, mailId).state).toBe("open");
});
test("add_task twice creates one TodoHD task", async () => {
  for (let i = 0; i < 2; i++) {
    const res = await post(`/api/items/${mailId}/action`, { action: "add_task" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  }
  expect(calls.add).toHaveLength(1);
  expect(get(db, mailId).task_added_at).toBe(now.getTime());
});
test("a task item without a stored task is refused before TodoHD is called", async () => {
  db.update(items).set({ task_json: null }).where(eq(items.id, onceId)).run();
  const res = await post(`/api/items/${onceId}/action`, { action: "done" });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "That request is not valid." });
  expect(calls.complete).toEqual([]);
  expect(get(db, onceId).state).toBe("open");
});
test("not_needed stores a correction and marks the mail done", async () => {
  await post(`/api/items/${mailId}/action`, { action: "not_needed" });
  expect(get(db, mailId).state).toBe("done");
  expect(db.select().from(corrections).all()).toEqual([
    { id: 1, item_id: mailId, verdict: "not_needed", from_address: "sam@example.test", subject: "Load-in on Saturday", summary: "Crew before noon.", created_at: now.getTime() },
  ]);
});
test("needed pins and stores a correction", async () => {
  db.update(items).set({ state: "done" }).where(eq(items.id, mailId)).run();
  expect((await post(`/api/items/${mailId}/action`, { action: "needed" })).status).toBe(200);
  const row = get(db, mailId);
  expect(row.pinned).toBe(1);
  expect(row.state).toBe("open");
  expect(db.select().from(corrections).all()).toEqual([
    { id: 1, item_id: mailId, verdict: "needed", from_address: "sam@example.test", subject: "Load-in on Saturday", summary: "Crew before noon.", created_at: now.getTime() },
  ]);
  expect((await getJson("/api/view")).first.id).toBe(mailId);
});

test("opening an item marks it seen", async () => {
  const body = await getJson(`/api/items/${mailId}`);
  expect(body.item).toMatchObject({ id: mailId, kind: "mail", title: "Load-in on Saturday", from: "Sam Okafor", fromAddress: "sam@example.test" });
  expect(body.messages).toEqual([
    { messageId: "a@example.test", from: "Sam Okafor", fromAddress: "sam@example.test", subject: "Load-in on Saturday", receivedAt: at("08:30").toISOString(), text: "Can the crew come early?" },
    { messageId: "b@example.test", from: "Sam Okafor", fromAddress: "sam@example.test", subject: "Load-in on Saturday", receivedAt: at("09:00").toISOString(), text: "" },
  ]);
  expect(body.task).toBeNull();
  expect(get(db, mailId).seen_at).toBe(now.getTime());
  expect(seen).toEqual([{ type: "view" }]);
  db.update(items).set({ seen_at: 1 }).where(eq(items.id, mailId)).run();
  await getJson(`/api/items/${mailId}`);
  expect(get(db, mailId).seen_at).toBe(1);
  expect(seen).toHaveLength(1);
  expect((await getJson(`/api/items/${taskId}`)).task).toEqual(task("t-repeat"));
});
test("items lists a bucket and refuses an unknown one", async () => {
  expect((await getJson("/api/items?bucket=handled")).map((i: { id: string }) => i.id)).toEqual([mailId]);
  expect(await getJson("/api/items?bucket=can_wait")).toEqual([]);
  expect((await app.request("/api/items?bucket=all", { headers: auth })).status).toBe(400);
});

test("PUT /api/settings changes settings and refuses setupCompletedAt", async () => {
  const res = await put("/api/settings", { morningBrief: "06:30" });
  expect(res.status).toBe(200);
  expect((await res.json()).morningBrief).toBe("06:30");
  expect(seen).toEqual([{ type: "view" }]);
  expect((await put("/api/settings", { setupCompletedAt: 1 })).status).toBe(400);
  expect((await put("/api/settings", { morningBrief: "25:00" })).status).toBe(400);
  expect(getSettings(db).setupCompletedAt).toBeNull();
});
test("setup complete is set once", async () => {
  expect((await post("/api/setup/complete", {})).status).toBe(200);
  expect(getSettings(db).setupCompletedAt).toBe(now.getTime());
  app = createApi({ token: "t", db, events: createEvents(), secrets, todo: {} as TodoClient, asker, apps, uiDir, now: () => at("11:00"), appendDraft: appendSpy });
  expect((await post("/api/setup/complete", {})).status).toBe(200);
  expect(getSettings(db).setupCompletedAt).toBe(now.getTime());
});
test("a sender rule is stored lower-cased and replaces the old one", async () => {
  expect((await post("/api/sender-rules", { address: "Lee@Example.test", rule: "always_show" })).status).toBe(200);
  expect((await post("/api/sender-rules", { address: "lee@example.TEST", rule: "never_interrupt" })).status).toBe(200);
  expect(db.select().from(sender_rules).all()).toEqual([{ address: "lee@example.test", rule: "never_interrupt" }]);
  expect((await post("/api/sender-rules", { address: "lee@example.test", rule: "block" })).status).toBe(400);
});
test("calendar replace", async () => {
  const ev = (id: string, startsAt: string) => ({ id, title: `Meeting ${id}`, startsAt, endsAt: "2026-12-14T15:00:00+02:00", calendar: "Work", allDay: false });
  expect((await put("/api/calendar", { events: [ev("a", "2026-12-14T11:00:00+02:00"), ev("b", "2026-12-14T12:00:00+02:00")] })).status).toBe(200);
  expect((await put("/api/calendar", { events: [ev("c", "2026-12-14T13:00:00+02:00")] })).status).toBe(200);
  expect(db.select().from(calendar_events).all()).toEqual([
    { id: "c", title: "Meeting c", starts_at: ms("13:00"), ends_at: ms("15:00"), calendar: "Work", all_day: 0 },
  ]);
  expect(db.select().from(sources).where(eq(sources.id, "calendar")).get()?.last_ok_at).toBe(now.getTime());
  expect((await put("/api/calendar", { events: [ev("d", "tomorrow")] })).status).toBe(400);
  expect(db.select().from(calendar_events).all()).toHaveLength(1);
});

const MARK = "LEAK-MARKER-7f3a";
const startSignIn = async (provider = "microsoft") => {
  putSettings(db, { microsoftClientId: "cid-ms", googleClientId: "cid-g" });
  const res = await post(`/api/oauth/${provider}/start`, { address: "Jo@Example.test" });
  expect(res.status).toBe(200);
  return (await res.json()) as { flowId: string; url: string };
};
const callback = (query: string) => app.request(`/oauth/callback?${query}`);
const plainPage = (res: Response) => {
  expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
};

test("start answers a flow id and a consent address for the lower-cased address", async () => {
  const { flowId, url } = await startSignIn();
  const u = new URL(url);
  expect(u.searchParams.get("state")).toBe(flowId);
  expect(u.searchParams.get("client_id")).toBe("cid-ms");
  expect(u.searchParams.get("login_hint")).toBe("jo@example.test");
});

test("start refuses an unknown provider, a missing client id, a google sign-in with no client secret, and a bad address", async () => {
  const refused = async (provider: string, body: unknown, error: string) => {
    const res = await post(`/api/oauth/${provider}/start`, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
  };
  await refused("yahoo", { address: "a@example.test" }, "I do not know that kind of sign-in.");
  await refused("microsoft", { address: "a@example.test" }, "The Microsoft client id is not set in Settings.");
  await refused("google", { address: "a@example.test" }, "The Google client id is not set in Settings.");
  putSettings(db, { microsoftClientId: "cid-ms", googleClientId: "cid-g" });
  await refused("google", { address: "a@example.test" }, "The Google client secret is not stored.");
  await refused("microsoft", { address: "not an address" }, "That request is not valid.");
  expect((await app.request("/api/oauth/microsoft/start", { method: "POST", body: JSON.stringify({ address: "a@example.test" }) })).status).toBe(401);
});

test("the callback finishes the flow, the result is handed over once, and nothing is stored", async () => {
  // A static file at the same path must not shadow the route.
  mkdirSync(join(uiDir, "oauth"), { recursive: true });
  writeFileSync(join(uiDir, "oauth", "callback"), "static file");
  secrets.set("google_client_secret", "made-up-client-secret");
  const { flowId } = await startSignIn("google");
  const res = await callback(`state=${flowId}&code=made-up-code`);
  expect(res.status).toBe(200);
  plainPage(res);
  expect(await res.text()).toBe("You can close this window and go back to Vesper.");
  expect(tokenCalls).toEqual(["https://oauth2.googleapis.com/token"]);
  expect(dumpDb(db)).not.toContain(REFRESH);
  const first = await app.request(`/api/oauth/${flowId}`, { headers: auth });
  expect(first.headers.get("Cache-Control")).toBe("no-store");
  expect(await first.json()).toEqual({ status: "done", refreshToken: REFRESH });
  expect((await app.request(`/api/oauth/${flowId}`, { headers: auth })).status).toBe(404);
  // The same callback again finishes nothing.
  expect((await callback(`state=${flowId}&code=made-up-code`)).status).toBe(400);
  expect(tokenCalls).toHaveLength(1);
});

test("the callback needs no launch token while the result route does", async () => {
  const { flowId } = await startSignIn();
  expect((await app.request(`/api/oauth/${flowId}`)).status).toBe(401);
  expect((await callback(`state=${flowId}&code=made-up-code`)).status).toBe(200);
  expect((await app.request("/api/oauth/no-such-flow", { headers: auth })).status).toBe(404);
});

test("the callback with an unknown state, or none, answers 400 and reflects nothing from the query", async () => {
  const { flowId } = await startSignIn();
  for (const query of [`state=${MARK}&code=${MARK}&error=${MARK}&error_description=${MARK}`, `code=${MARK}`, `error=${MARK}`, ""]) {
    const res = await callback(query);
    expect(res.status).toBe(400);
    plainPage(res);
    const body = await res.text();
    expect(body).toBe("I am not waiting for this sign-in. Start it again from Vesper.");
    expect(body).not.toContain(MARK);
  }
  expect(tokenCalls).toHaveLength(0);
  expect(await getJson(`/api/oauth/${flowId}`)).toEqual({ status: "pending" });
});

test("the callback lifts the server's idle timeout for itself, so a slow token exchange still gets its page", async () => {
  const timeouts: [string, number][] = [];
  const server = { timeout: (req: Request, seconds: number) => { timeouts.push([new URL(req.url).pathname, seconds]); } };
  const { flowId } = await startSignIn();
  await app.request("/api/view", { headers: auth }, server);
  const res = await app.request(`/oauth/callback?state=${flowId}&code=made-up-code`, {}, server);
  expect(res.status).toBe(200);
  expect(timeouts).toEqual([["/oauth/callback", 20]]);
});

test("the callback with error=access_denied fails the flow without asking for a token", async () => {
  const { flowId } = await startSignIn();
  const res = await callback(`state=${flowId}&error=access_denied&error_description=${MARK}`);
  expect(res.status).toBe(200);
  plainPage(res);
  const body = await res.text();
  expect(body).toBe("Sign-in did not work. You can close this window and go back to Vesper.");
  expect(body).not.toContain(MARK);
  expect(tokenCalls).toHaveLength(0);
  expect(await getJson(`/api/oauth/${flowId}`)).toEqual({ status: "failed", error: "Sign-in was cancelled or refused. Try again." });
});

test("a failed exchange tells the page sign-in did not work", async () => {
  app = createApi({ token: "t", db, events: createEvents(), secrets, todo: {} as TodoClient, asker, apps, uiDir, now: () => now, appendDraft: appendSpy, fetch: (async () => new Response(MARK, { status: 400 })) as unknown as typeof fetch });
  const { flowId } = await startSignIn();
  const res = await callback(`state=${flowId}&code=made-up-code`);
  expect(res.status).toBe(200);
  const body = await res.text();
  expect(body).toBe("Sign-in did not work. You can close this window and go back to Vesper.");
  expect(body).not.toContain(MARK);
  expect(await getJson(`/api/oauth/${flowId}`)).toEqual({ status: "failed", error: "I could not finish signing in. Try again." });
});

test("saving any secret makes the mail and task jobs due at the next tick", async () => {
  db.insert(jobs).values([{ name: "mail", next_run: ms("10:05"), last_run: ms("10:00") }, { name: "tasks", next_run: ms("10:05") }, { name: "brief.morning", last_run: ms("07:00") }]).run();
  expect((await put("/api/secrets/mail:m1", { value: "new-password" })).status).toBe(204);
  expect(db.select().from(jobs).all().map((j) => [j.name, j.next_run])).toEqual([["mail", null], ["tasks", null], ["brief.morning", null]]);
  expect(db.select().from(jobs).where(eq(jobs.name, "mail")).get()!.last_run).toBe(ms("10:00"));
});

test("Add to TodoHD says when TodoHD is not connected, and sends an empty subject as (No subject)", async () => {
  setup({ addTask: async () => { throw new NotConfigured(); } });
  expect(await (await post(`/api/items/${mailId}/action`, { action: "add_task" })).json()).toEqual({ error: "TodoHD is not connected. Add it in Settings." });
  expect(get(db, mailId).task_added_at).toBeNull();
  setup();
  db.update(items).set({ title: "  " }).where(eq(items.id, mailId)).run();
  await post(`/api/items/${mailId}/action`, { action: "add_task" });
  expect(calls.add).toEqual([["(No subject)", "Crew before noon."]]);
});

test("a new mailbox's area joins Areas when it is missing, once", async () => {
  putSettings(db, { areas: ["Studio"] });
  const body = (area: string) => ({ address: "lee@example.test", label: "Dock", area, kind: "password", host: "imap.example.test", port: 993 });
  await post("/api/mailboxes", body("Events"));
  await post("/api/mailboxes", body("Studio"));
  await post("/api/mailboxes", body("Events"));
  await post("/api/mailboxes", body("  "));
  expect(getSettings(db).areas).toEqual(["Studio", "Events"]);
});

test("an opened mail carries its suggested next step", async () => {
  db.update(items).set({ next_step: "Confirm the crew time." }).where(eq(items.id, mailId)).run();
  expect((await getJson(`/api/items/${mailId}`)).nextStep).toBe("Confirm the crew time.");
  db.update(items).set({ next_step: "" }).where(eq(items.id, mailId)).run();
  expect((await getJson(`/api/items/${mailId}`)).nextStep).toBeNull();
});

test("older handled items come 100 at a time, and a bad offset is refused", async () => {
  db.update(items).set({ sorted_at: ms("2026-12-12 09:00") }).where(eq(items.id, mailId)).run();
  expect(await getJson("/api/items?bucket=handled")).toEqual([]);
  expect(await getJson("/api/items?bucket=handled_older&offset=0")).toEqual({ items: [expect.objectContaining({ id: mailId })], more: false });
  expect(await getJson("/api/items?bucket=handled_older&offset=1")).toEqual({ items: [], more: false });
  for (const offset of ["", "-1", "x", "1.5"]) expect((await app.request(`/api/items?bucket=handled_older&offset=${offset}`, { headers: auth })).status).toBe(400);
});

test("POST /api/ask returns the turn, trimmed, and gives the request 70 s", async () => {
  const timeouts: number[] = [];
  const res = await app.request("/api/ask", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ question: "  Is the crew early?  " }) },
    { timeout: (_req: Request, s: number) => { timeouts.push(s); } });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(turn("Is the crew early?"));
  expect(asked).toEqual(["Is the crew early?"]);
  expect(timeouts).toEqual([70]);
});
test("the ask route passes the open item", async () => {
  expect((await post("/api/ask", { question: "Make it shorter", openItemId: mailId })).status).toBe(200);
  expect((await post("/api/ask", { question: "Hello" })).status).toBe(200);
  expect(openIds).toEqual([mailId, undefined]);
  for (const openItemId of ["", "x".repeat(301), 5, null]) expect((await post("/api/ask", { question: "Hi", openItemId })).status).toBe(400);
  expect((await post("/api/ask", { question: "Hi", openItemId: "x".repeat(300) })).status).toBe(200);
  expect(asked).toHaveLength(3);
});
test("a blank or 2001-character question is 400, and 2000 is fine", async () => {
  for (const body of [{ question: "" }, { question: "   " }, { question: "x".repeat(2001) }, { question: 5 }, {}, { question: "hi", extra: 1 }]) {
    const res = await post("/api/ask", body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That request is not valid." });
  }
  expect(asked).toEqual([]);
  expect((await post("/api/ask", { question: `  ${"x".repeat(2000)}  ` })).status).toBe(200);
  expect(asked).toEqual(["x".repeat(2000)]);
});
test("a second question while one runs is 409 with BUSY", async () => {
  askFn = async () => { throw new AskBusy(); };
  const res = await post("/api/ask", { question: "Again?" });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: ASK_SENTENCES.BUSY });
});
test("POST /api/ask/change returns the turn and gives the request 30 s", async () => {
  const timeouts: number[] = [];
  const res = await app.request("/api/ask/change", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ id: "c1", confirm: true }) },
    { timeout: (_req: Request, s: number) => { timeouts.push(s); } });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(turn("Assign task"));
  expect((await post("/api/ask/change", { id: "c1", confirm: false })).status).toBe(200);
  expect(decided).toEqual([["c1", true], ["c1", false]]);
  expect(timeouts).toEqual([30]);
  expect(asked).toEqual([]); // the button never goes through ask
});
test("a change that is no longer waiting is 409 with the stale sentence", async () => {
  decideFn = async () => { throw new ChangeStale(CHANGE_SENTENCES.STALE); };
  const res = await post("/api/ask/change", { id: "old", confirm: true });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "That change is no longer waiting. Ask again." });
});
test("a change decision while a question runs is 409 with BUSY", async () => {
  decideFn = async () => { throw new AskBusy(); };
  const res = await post("/api/ask/change", { id: "c1", confirm: true });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: ASK_SENTENCES.BUSY });
});
test("a bad change body is 400 and decides nothing", async () => {
  for (const body of [{}, { id: "c1" }, { confirm: true }, { id: "", confirm: true }, { id: "x".repeat(101), confirm: true }, { id: 5, confirm: true }, { id: "c1", confirm: "yes" }, { id: "c1", confirm: 1 }, { id: "c1", confirm: true, extra: 1 }]) {
    expect((await post("/api/ask/change", body)).status).toBe(400);
  }
  expect(decided).toEqual([]);
  expect((await post("/api/ask/change", { id: "x".repeat(100), confirm: true })).status).toBe(200);
});
test("GET /api/ask returns turns and pending", async () => {
  expect(await getJson("/api/ask")).toEqual({ turns: [], pending: "Is the crew early?" });
});

test("POST /api/apps/truth/link returns the key with Cache-Control no-store", async () => {
  const codes: string[] = [];
  linkFn = async (code) => { codes.push(code); return KEY; };
  const res = await post("/api/apps/truth/link", { code: "123456" });
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ key: KEY });
  expect(codes).toEqual(["123456"]);
});
test("a link for an app that is not in the list is 400 and calls nothing", async () => {
  linkFn = async () => { throw new Error("must not be called"); };
  expect((await post("/api/apps/nope/link", { code: "123456" })).status).toBe(400);
});
test("a code that is not 6 digits is 400", async () => {
  const codes: string[] = [];
  linkFn = async (code) => { codes.push(code); return KEY; };
  for (const code of ["12345", "1234567", "12345a", " 123456", "", 123456]) expect((await post("/api/apps/truth/link", { code })).status).toBe(400);
  expect((await post("/api/apps/truth/link", {})).status).toBe(400);
  expect(codes).toEqual([]);
});
test("an AppError is 502 with its sentence, CODE_REFUSED is 400, anything else is TRUTH_DOWN", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  linkFn = async () => { throw new AppError("Save Truth's address first."); };
  let res = await post("/api/apps/truth/link", { code: "123456" });
  expect([res.status, await res.json()]).toEqual([502, { error: "Save Truth's address first." }]);
  linkFn = async () => { throw new AppError(CODE_REFUSED); };
  res = await post("/api/apps/truth/link", { code: "123456" });
  expect([res.status, await res.json()]).toEqual([400, { error: CODE_REFUSED }]);
  linkFn = async () => { throw new Error(`boom with ${KEY}`); };
  res = await post("/api/apps/truth/link", { code: "123456" });
  expect([res.status, await res.json()]).toEqual([502, { error: TRUTH_DOWN }]);
  expect(JSON.stringify(log.mock.calls)).not.toContain(KEY);
  log.mockRestore();
});
test("the ask and link routes need the launch token", async () => {
  for (const [method, path] of [["POST", "/api/ask"], ["GET", "/api/ask"], ["POST", "/api/ask/change"], ["POST", "/api/apps/truth/link"]] as const) {
    expect((await app.request(path, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined })).status).toBe(401);
  }
  expect(asked).toEqual([]);
  expect(decided).toEqual([]);
});

// Drafts: the opened mail carries its draft, and Put in Drafts is the one route that adds it to a mailbox.
const NO_DRAFT = "There is no draft to put in Drafts.";
const putDraft = (o: Partial<typeof drafts.$inferInsert> = {}) =>
  db.insert(drafts).values({ item_id: mailId, answers_message_id: "b@example.test", body: "Yes, the crew can come at nine.", written_at: ms("09:30"), ...o }).run();
const draftRow = () => db.select().from(drafts).where(eq(drafts.item_id, mailId)).get();

test("an opened mail carries its draft", async () => {
  expect((await getJson(`/api/items/${mailId}`)).draft).toBeNull();
  putDraft();
  expect((await getJson(`/api/items/${mailId}`)).draft).toEqual({ body: "Yes, the crew can come at nine.", inDrafts: false, older: false });
  expect((await getJson(`/api/items/${taskId}`)).draft).toBeNull();
});

test("Put in Drafts appends the composed reply once and records it", async () => {
  putDraft();
  secrets.set("mail:m1", "made-up-password");
  seen.length = 0;
  const res = await post(`/api/items/${mailId}/draft`, {});
  expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
  expect(appended).toHaveLength(1);
  const [mailboxId, secret, raw] = appended[0]!;
  expect([mailboxId, secret]).toEqual(["m1", "made-up-password"]);
  const mail = await simpleParser(raw);
  expect(mail.subject).toBe("Re: Load-in on Saturday");
  expect(mail.text).toContain("Yes, the crew can come at nine.");
  expect(draftRow()!.put_at).toBe(now.getTime());
  expect(seen).toEqual([{ type: "view" }]);

  const again = await post(`/api/items/${mailId}/draft`, {});
  expect([again.status, await again.json()]).toEqual([200, { ok: true }]);
  expect(appended).toHaveLength(1);
  expect((await getJson(`/api/items/${mailId}`)).draft).toMatchObject({ inDrafts: true });
});

test("a draft rewritten while the append runs is not marked as put", async () => {
  putDraft();
  appendFn = async () => { db.update(drafts).set({ body: "A newer draft.", written_at: ms("09:45"), put_at: null }).where(eq(drafts.item_id, mailId)).run(); };
  seen.length = 0;
  const res = await post(`/api/items/${mailId}/draft`, {});
  expect([res.status, await res.json()]).toEqual([200, { ok: true }]); // the server did accept the old text
  expect(draftRow()).toMatchObject({ body: "A newer draft.", put_at: null });
  expect(seen).toEqual([]);
  appendFn = async () => {};
  await post(`/api/items/${mailId}/draft`, {}); // the newer draft can still be put
  expect(appended).toHaveLength(2);
  expect(draftRow()!.put_at).toBe(now.getTime());
});

test("Put in Drafts passes an empty secret when none is stored, so the sign-in step says so", async () => {
  putDraft();
  await post(`/api/items/${mailId}/draft`, {});
  expect(appended[0]![1]).toBe("");
});

test("Put in Drafts without a draft says so", async () => {
  for (const setUp of [() => {}, () => putDraft({ body: null, failure: "failed", tries: 2 })]) {
    db.delete(drafts).run();
    setUp();
    const res = await post(`/api/items/${mailId}/draft`, {});
    expect([res.status, await res.json()]).toEqual([409, { error: NO_DRAFT }]);
  }
  expect(appended).toEqual([]);
});

test("a failed append gives its sentence and records nothing", async () => {
  putDraft();
  appendFn = async () => { throw new Error("I could not reach the mail server."); };
  seen.length = 0;
  const res = await post(`/api/items/${mailId}/draft`, {});
  expect([res.status, await res.json()]).toEqual([502, { error: "I could not reach the mail server." }]);
  expect(draftRow()!.put_at).toBeNull();
  expect(seen).toEqual([]);
});

test("Put in Drafts on a task is refused, and on a removed mailbox's item is not found", async () => {
  expect((await post(`/api/items/${taskId}/draft`, {})).status).toBe(400);
  expect((await post("/api/items/nope/draft", {})).status).toBe(404);
  putDraft();
  expect((await del("/api/mailboxes/m1")).status).toBe(200);
  expect((await post(`/api/items/${mailId}/draft`, {})).status).toBe(404);
  expect(db.select().from(drafts).all()).toEqual([]);
  expect(appended).toEqual([]);
});

test("an error logs the route's pattern and the error's name, never the ids in the path", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    (db as unknown as { $client: { close(): void } }).$client.close();
    const res = await app.request(`/api/items/${encodeURIComponent(mailId)}`, { headers: auth });
    expect(res.status).toBe(500);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^vesper-core: GET \/api\/items\/:id failed: \w+$/)]);
  } finally {
    log.mockRestore();
  }
});

test("writing lists every mailbox with its note and rules", async () => {
  db.insert(mailboxes).values({ id: "m2", address: "lee@example.test", label: "Dock", area: "Events", kind: "password", added_at: 5 }).run();
  const reply = (uid: number) => ({ mailbox_id: "m2", uid, message_id: `w${uid}@example.test`, in_reply_to: `<q${uid}@example.test>`, from_address: "lee@example.test", to_addresses: [], subject: "Re", sent_at: uid, text: `Thanks ${uid}` });
  db.insert(sent_mail).values([1, 2, 3, 4, 5].map(reply)).run();
  db.insert(writing).values({ mailbox_id: "m2", note: "Short and warm.", note_at: ms("08:00"), rules: "No exclamation marks." }).run();

  expect(await getJson("/api/writing")).toEqual([
    { mailboxId: "m1", label: "Harbour", note: null, noteAt: null, rules: "", enoughMail: false },
    { mailboxId: "m2", label: "Dock", note: "Short and warm.", noteAt: new Date(ms("08:00")).toISOString(), rules: "No exclamation marks.", enoughMail: true },
  ]);
});
test("saving rules changes only the rules", async () => {
  db.insert(writing).values({ mailbox_id: "m1", note: "Short and warm.", note_at: 7, rules: "Old." }).run();
  expect(await (await put("/api/writing/m1", { rules: "Sign off with Jo." })).json()).toEqual({ ok: true });
  expect(db.select().from(writing).all()).toEqual([{ mailbox_id: "m1", note: "Short and warm.", note_at: 7, note_tried_at: null, rules: "Sign off with Jo." }]);

  db.delete(writing).run(); // a mailbox with no row yet gets one, with no note
  expect((await put("/api/writing/m1", { rules: "" })).status).toBe(200);
  expect(db.select().from(writing).all()).toEqual([{ mailbox_id: "m1", note: null, note_at: null, note_tried_at: null, rules: "" }]);

  const missing = await put("/api/writing/nope", { rules: "x" });
  expect([missing.status, await missing.json()]).toEqual([404, { error: "I could not find that mailbox." }]);
  expect((await put("/api/writing/m1", { rules: "x", note: "y" })).status).toBe(400);
  expect((await put("/api/writing/m1", { rules: 3 })).status).toBe(400);
});
test("rules are limited to 4,000 characters", async () => {
  expect((await put("/api/writing/m1", { rules: "a".repeat(4000) })).status).toBe(200);
  expect((await put("/api/writing/m1", { rules: "a".repeat(4001) })).status).toBe(400);
  expect(db.select().from(writing).get()!.rules).toHaveLength(4000);
});

// The learning cycle: answer a suggestion, list the accepted rules, remove one.
const CLOSED = { error: "This suggestion is no longer open." };
const seedReview = (rule = "Mail about parking can wait.", forDate = "2026-12-13") => {
  const review_id = db.insert(reviews).values({ for_date: forDate, created_at: now.getTime() - 1000, outcome: "rules", mails: 10, shown_not_needed: 3, needed_hidden: 0 }).returning().get().id;
  return db.insert(learned_rules).values({ review_id, rule, evidence: "e", status: "offered", created_at: 1 }).returning().get().id;
};
const rows = () => db.select().from(learned_rules).all();

test("Yes accepts, then the rule is listed", async () => {
  const id = seedReview();
  expect(await getJson("/api/learned-rules")).toEqual([]);
  const before = seen.length;
  const res = await post(`/api/learned-rules/${id}`, { answer: "yes" });
  expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
  expect(await getJson("/api/learned-rules")).toEqual([{ id, rule: "Mail about parking can wait." }]);
  expect(seen.slice(before)).toEqual([{ type: "view" }]);
  expect(((await getJson("/api/view")) as { review: { suggestions: unknown[] } }).review.suggestions).toEqual([]);
});

test("a second answer is refused with 409 and changes nothing", async () => {
  const id = seedReview();
  await post(`/api/learned-rules/${id}`, { answer: "yes" });
  const before = rows(), events = seen.length;
  const res = await post(`/api/learned-rules/${id}`, { answer: "no" });
  expect([res.status, await res.json()]).toEqual([409, CLOSED]);
  expect(rows()).toEqual(before);
  expect(seen.length).toBe(events);
});

test("an expired suggestion is refused", async () => {
  const old = seedReview("Old rule.");
  db.insert(reviews).values({ for_date: "2026-12-14", created_at: now.getTime(), outcome: "no_rules", mails: 0, shown_not_needed: 0, needed_hidden: 0 }).run();
  const res = await post(`/api/learned-rules/${old}`, { answer: "yes" });
  expect([res.status, await res.json()]).toEqual([409, CLOSED]);
  expect(rows()[0]!.status).toBe("offered");
});

test("a missing suggestion is 404, and a bad id or body is 400", async () => {
  seedReview();
  const missing = await post("/api/learned-rules/999", { answer: "yes" });
  expect([missing.status, await missing.json()]).toEqual([404, CLOSED]);
  expect((await post("/api/learned-rules/abc", { answer: "yes" })).status).toBe(400);
  expect((await post("/api/learned-rules/1", { answer: "maybe" })).status).toBe(400);
  expect((await post("/api/learned-rules/1", { answer: "yes", extra: 1 })).status).toBe(400);
  expect(rows()[0]!.status).toBe("offered");
});

test("Remove takes the rule off the list", async () => {
  const id = seedReview();
  await post(`/api/learned-rules/${id}`, { answer: "yes" });
  const before = seen.length;
  const res = await del(`/api/learned-rules/${id}`);
  expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
  expect(await getJson("/api/learned-rules")).toEqual([]);
  expect(seen.length).toBe(before + 1);
  const again = await del(`/api/learned-rules/${id}`);
  expect([again.status, await again.json()]).toEqual([404, { error: "I could not find that rule." }]);
  expect((await del("/api/learned-rules/x")).status).toBe(400);
});

test("the routes need the launch token", async () => {
  const id = seedReview();
  expect((await app.request("/api/learned-rules")).status).toBe(401);
  expect((await app.request(`/api/learned-rules/${id}`, { method: "POST", body: JSON.stringify({ answer: "yes" }) })).status).toBe(401);
  expect((await app.request(`/api/learned-rules/${id}`, { method: "DELETE" })).status).toBe(401);
  expect(rows()[0]!.status).toBe("offered");
});
