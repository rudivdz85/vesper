import { expect, spyOn, test } from "bun:test";
import { createTodoHdClient, NotConfigured } from "./todohd";
import type { TodoTask } from "./types";

const TOKEN = "tok-secret-9f3";
const task: TodoTask = { id: "t1", content: "Water the plants", project: "Home", priority: 2, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fake(reply: (url: string, init: RequestInit) => Response | Promise<Response> = () => json({})) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string | URL, init: RequestInit) => { calls.push({ url: String(url), init }); return reply(String(url), init); }) as unknown as typeof fetch;
  return { f, calls };
}
const client = (f: typeof fetch, base = "https://todo.example.test", token: string | undefined = TOKEN) =>
  createTodoHdClient({ baseUrl: () => base, token: () => token, fetch: f });
const failure = async (p: Promise<unknown>) => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as Error);

test("the client sends the bearer token and maps a 409 to 'recurring'", async () => {
  const { f, calls } = fake(() => json({ error: "recurring" }, 409));
  expect(await client(f).completeTask("t1")).toBe("recurring");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://todo.example.test/api/vesper/tasks/t1/complete");
  expect(calls[0]!.init.method).toBe("POST");
  expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
});

test("complete: 2xx is ok, 404 is ok (the task is gone), anything else throws", async () => {
  for (const [status, expected] of [[200, "ok"], [404, "ok"]] as const) {
    expect(await client(fake(() => json({ ok: true }, status)).f).completeTask("t1")).toBe(expected);
  }
  for (const status of [401, 500, 503]) await failure(client(fake(() => json({}, status)).f).completeTask("t1"));
});

test("a plain-http address is refused and fetch is never called", async () => {
  for (const base of ["http://todo.example.test", "ftp://todo.example.test", "not a url", "//todo.example.test", "http://localhost.evil.test", "http://127.0.0.1.evil.test", "http://evil.test/localhost"]) {
    const { f, calls } = fake();
    const e = await failure(client(f, base).fetchTasks(new Date(0)));
    expect(e.message).toBe("The TodoHD address must start with https://.");
    expect(calls).toHaveLength(0);
  }
});

test("an address with a username or password is refused and fetch is never called", async () => {
  for (const base of ["https://user:pw@todo.example.test", "https://user@todo.example.test", "http://:pw@localhost:3000"]) {
    const { f, calls } = fake();
    expect((await failure(client(f, base).fetchTasks(new Date(0)))).message).toBe("The TodoHD address must start with https://.");
    expect(calls).toHaveLength(0);
  }
});

test("http is allowed for localhost and 127.0.0.1", async () => {
  for (const base of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
    const { f, calls } = fake(() => json({ open: [], completed: [] }));
    await client(f, base).fetchTasks(new Date(0));
    expect(calls[0]!.url.startsWith(`${base}/api/vesper/tasks?since=`)).toBe(true);
  }
});

test("a missing address or token throws NotConfigured without a request", async () => {
  const make = (baseUrl: string, token: string | undefined) => (f: typeof fetch) => createTodoHdClient({ baseUrl: () => baseUrl, token: () => token, fetch: f });
  for (const c of [make("", TOKEN), make("https://todo.example.test", undefined), make("https://todo.example.test", "")]) {
    const { f, calls } = fake();
    expect(await failure(c(f).fetchTasks(new Date(0)))).toBeInstanceOf(NotConfigured);
    expect(await failure(c(f).addTask("a", "b"))).toBeInstanceOf(NotConfigured);
    expect(await failure(c(f).completeTask("t1"))).toBeInstanceOf(NotConfigured);
    expect(calls).toHaveLength(0);
  }
});

test("requests follow no redirects and have a timeout", async () => {
  const { f, calls } = fake(() => json({ open: [], completed: [] }));
  await client(f).fetchTasks(new Date(0));
  expect(calls[0]!.init.redirect).toBe("error");
  expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
});

test("the timeout is 15 seconds", async () => {
  const timeout = spyOn(AbortSignal, "timeout");
  try {
    await client(fake(() => json({ open: [], completed: [] })).f).fetchTasks(new Date(0));
    expect(timeout).toHaveBeenCalledWith(15_000);
  } finally { timeout.mockRestore(); }
});

test("a trailing slash and a path prefix in the address build the right URL", async () => {
  const { f, calls } = fake(() => json({ open: [], completed: [] }));
  await client(f, "https://todo.example.test/").fetchTasks(new Date("2026-12-14T08:00:00Z"));
  await client(f, "https://todo.example.test/app/?x=1#top").fetchTasks(new Date("2026-12-14T08:00:00Z"));
  expect(calls.map((c) => c.url)).toEqual([
    "https://todo.example.test/api/vesper/tasks?since=2026-12-14T08%3A00%3A00.000Z",
    "https://todo.example.test/app/api/vesper/tasks?since=2026-12-14T08%3A00%3A00.000Z",
  ]);
});

test("the task id is percent-encoded and a dot id cannot climb out of the path", async () => {
  const { f, calls } = fake(() => json({ ok: true }));
  await client(f, "https://todo.example.test/app").completeTask("a b/c?d");
  expect(calls[0]!.url).toBe("https://todo.example.test/app/api/vesper/tasks/a%20b%2Fc%3Fd/complete");
  for (const id of ["..", ".", ""]) await failure(client(f).completeTask(id));
  expect(calls).toHaveLength(1);
});

test("fetchTasks reads the list, ignores unknown fields and rejects a malformed answer", async () => {
  const list = { open: [{ ...task, extra: "x", due: { date: "2026-12-14", time: null } }], completed: [{ id: "t0", content: "Old", completedAt: "2026-12-13T10:00:00Z", more: 1 }] };
  const got = await client(fake(() => json(list)).f).fetchTasks(new Date(0));
  expect(got).toEqual({ open: [{ ...task, due: { date: "2026-12-14", time: null } }], completed: [{ id: "t0", content: "Old", completedAt: "2026-12-13T10:00:00Z" }] });
  for (const bad of [{ open: [{ ...task, priority: 9 }], completed: [] }, { open: [{ ...task, id: 5 }], completed: [] }, { open: [] }, [], "x"]) {
    await failure(client(fake(() => json(bad)).f).fetchTasks(new Date(0)));
  }
  await failure(client(fake(() => new Response("<html>", { status: 200 })).f).fetchTasks(new Date(0)));
  await failure(client(fake(() => json({ error: "busy" }, 503)).f).fetchTasks(new Date(0)));
});

test("an error thrown by the client holds neither the token nor the response body", async () => {
  const body = `leaked BODY-MARKER ${TOKEN}`;
  const errors = [
    await failure(client(fake(() => new Response(body, { status: 500 })).f).fetchTasks(new Date(0))),
    await failure(client(fake(() => new Response(body, { status: 200 })).f).fetchTasks(new Date(0))),
    await failure(client(fake(() => json({ id: body, extra: body }, 400)).f).addTask("a", "b")),
    await failure(client(fake(() => { throw new Error(`connect failed ${TOKEN} https://todo.example.test/?k=${TOKEN}`); }).f).fetchTasks(new Date(0))),
    await failure(client(fake(() => new Response(body, { status: 500 })).f, "https://todo.example.test/?k=QUERY-MARKER").completeTask("t1")),
  ];
  for (const e of errors) {
    expect(e.message).not.toContain(TOKEN);
    expect(e.message).not.toContain("BODY-MARKER");
    expect(e.message).not.toContain("QUERY-MARKER");
    expect(e.cause).toBeUndefined();
    expect(String(e.stack)).not.toContain(TOKEN);
  }
});

test("addTask posts the JSON and cuts content to 500 and description to 5000", async () => {
  const { f, calls } = fake(() => json({ id: "n1" }));
  expect(await client(f).addTask("c".repeat(600), "d".repeat(6000))).toEqual({ id: "n1" });
  expect(calls[0]!.url).toBe("https://todo.example.test/api/vesper/tasks");
  expect(calls[0]!.init.method).toBe("POST");
  expect((calls[0]!.init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  const sent = JSON.parse(String(calls[0]!.init.body));
  expect(sent.content).toHaveLength(500);
  expect(sent.description).toHaveLength(5000);
  await client(f).addTask("short", "");
  expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ content: "short", description: "" });
});

test("addTask throws on a non-2xx answer or an answer without an id", async () => {
  await failure(client(fake(() => json({ error: "bad" }, 400)).f).addTask("a", "b"));
  await failure(client(fake(() => json({ nope: 1 })).f).addTask("a", "b"));
});

const list = (...open: unknown[]) => fake(() => json({ open, completed: [] })).f;
const read = (f: typeof fetch) => client(f).fetchTasks(new Date(0));

test("the date fields must have the form rank.ts compares: YYYY-MM-DD dates, an HH:mm time, a parseable snooze", async () => {
  const ok = [
    {}, { due: { date: "2026-12-14", time: "09:30" } }, { due: { date: "2026-12-14", time: null } }, { deadline: "2026-12-31" },
    { snoozedUntil: "2026-12-14T09:00:00.000Z" }, { snoozedUntil: "2026-12-14T09:00" }, { duration: 30 },
  ];
  for (const patch of ok) expect((await read(list({ ...task, ...patch }))).open).toHaveLength(1);
  const bad = [
    { due: { date: "", time: null } }, { due: { date: "tomorrow", time: null } }, { due: { date: "2026-12-1", time: null } },
    { due: { date: "2026-12-14T09:00", time: null } }, { due: { date: "2026-12-14", time: "9am" } }, { due: { date: "2026-12-14", time: "" } },
    { deadline: "" }, { deadline: "soon" }, { snoozedUntil: "" }, { snoozedUntil: "later" },
  ];
  for (const patch of bad) await failure(read(list({ ...task, ...patch })));
});

test("a task needs a non-empty id and content", async () => {
  await failure(read(list({ ...task, content: "" })));
  await failure(read(list({ ...task, id: "" })));
});

test("an answer that lists the same id twice is rejected", async () => {
  await failure(read(list(task, { ...task, content: "Same id" })));
  expect((await read(list(task, { ...task, id: "t2" }))).open).toHaveLength(2);
});
