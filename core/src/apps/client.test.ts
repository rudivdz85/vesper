import { expect, spyOn, test } from "bun:test";
import { APPS } from "./apps";
import { AppError, AppNotLinked, appSentences, createAppClient } from "./client";

const { BAD_ADDRESS, CODE_REFUSED, DOWN, NO_ADDRESS, NOT_LINKED } = appSentences(APPS[0]!);
const UNKNOWN_DONE = "I could not reach Truth, so I do not know whether it was done. Check Truth before asking again.";

const KEY = "key-secret-9f3-made-up";
const BASE = "https://truth.example.test";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fake(reply: (url: string, init: RequestInit) => Response | Promise<Response> = () => json({})) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string | URL, init: RequestInit) => { calls.push({ url: String(url), init }); return reply(String(url), init); }) as unknown as typeof fetch;
  return { f, calls };
}
const client = (f: typeof fetch, base = BASE, key: string | undefined = KEY) => createAppClient(APPS[0]!, { baseUrl: () => base, key: () => key, fetch: f });
const failure = async (p: Promise<unknown>) => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as Error);
const headers = (init: RequestInit) => init.headers as Record<string, string>;
const tool = { name: "list_events", description: "Lists events.", input_schema: { type: "object" } };

test("link sends the code without a key and returns the key", async () => {
  const { f, calls } = fake(() => json({ key: KEY }));
  expect(await createAppClient(APPS[0]!, { baseUrl: () => BASE, key: () => undefined, fetch: f }).link("123456")).toBe(KEY);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(`${BASE}/api/vesper/link`);
  expect(calls[0]!.init.method).toBe("POST");
  expect(calls[0]!.init.body).toBe('{"code":"123456"}');
  expect(headers(calls[0]!.init).Authorization).toBeUndefined();
});

test("link: 400 is CODE_REFUSED, no address is NO_ADDRESS, http to a remote host is BAD_ADDRESS, a network error is DOWN", async () => {
  const refused = await failure(client(fake(() => json({ error: "refused" }, 400)).f).link("123456"));
  expect(refused).toBeInstanceOf(AppError);
  expect(refused.message).toBe(CODE_REFUSED);
  const none = fake();
  expect((await failure(client(none.f, "").link("123456"))).message).toBe(NO_ADDRESS);
  expect(none.calls).toHaveLength(0);
  const remote = fake();
  expect((await failure(client(remote.f, "http://truth.example.test").link("123456"))).message).toBe(BAD_ADDRESS);
  expect(remote.calls).toHaveLength(0);
  const down = fake(() => { throw new Error(`connect ECONNREFUSED ${BASE}`); });
  expect((await failure(client(down.f).link("123456"))).message).toBe(DOWN);
  expect((await failure(client(fake(() => json({ key: 5 })).f).link("123456"))).message).toBe(DOWN);
  expect((await failure(client(fake(() => json({}, 500)).f).link("123456"))).message).toBe(DOWN);
});

test("an address with credentials, a non-http scheme or a bad shape is BAD_ADDRESS; http is fine for localhost", async () => {
  for (const base of ["https://user:pw@truth.example.test", "ftp://truth.example.test", "not a url", "http://localhost.evil.test"]) {
    const { f, calls } = fake();
    expect((await failure(client(f, base).listTools())).message).toBe(BAD_ADDRESS);
    expect(calls).toHaveLength(0);
  }
  for (const base of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
    const { f, calls } = fake(() => json({ tools: [] }));
    await client(f, base).listTools();
    expect(calls[0]!.url).toBe(`${base}/api/vesper/tools`);
  }
});

test("listTools sends the bearer key and returns the tools", async () => {
  const { f, calls } = fake(() => json({ tools: [tool] }));
  expect(await client(f).listTools()).toEqual([tool]);
  expect(calls[0]!.url).toBe(`${BASE}/api/vesper/tools`);
  expect(calls[0]!.init.method).toBe("GET");
  expect(headers(calls[0]!.init).Authorization).toBe(`Bearer ${KEY}`);
});

test("without a key or an address, listTools and runTool throw AppNotLinked and send nothing", async () => {
  const make = (baseUrl: string, key: string | undefined) => (f: typeof fetch) => createAppClient(APPS[0]!, { baseUrl: () => baseUrl, key: () => key, fetch: f });
  for (const c of [make(BASE, undefined), make(BASE, ""), make("", KEY)]) {
    const { f, calls } = fake();
    for (const p of [c(f).listTools(), c(f).runTool("list_events", {}), c(f).confirm("list_events", {})]) {
      const e = await failure(p);
      expect(e).toBeInstanceOf(AppNotLinked);
      expect(e.message).toBe(NOT_LINKED);
    }
    expect(calls).toHaveLength(0);
  }
});

test("listTools: 401 is AppNotLinked, 500 and a wrong shape are DOWN", async () => {
  expect(await failure(client(fake(() => json({}, 401)).f).listTools())).toBeInstanceOf(AppNotLinked);
  expect((await failure(client(fake(() => json({}, 500)).f).listTools())).message).toBe(DOWN);
  for (const body of [{}, { tools: "x" }, { tools: [{ name: "a" }] }, { tools: [{ ...tool, name: "" }] }]) {
    expect((await failure(client(fake(() => json(body)).f).listTools())).message).toBe(DOWN);
  }
});

test("runTool posts {input} to the encoded tool name and returns the content", async () => {
  const { f, calls } = fake(() => json({ content: "3 events" }));
  expect(await client(f).runTool("list events/x", { day: "2026-12-17" })).toEqual({ content: "3 events" });
  expect(calls[0]!.url).toBe(`${BASE}/api/vesper/tools/list%20events%2Fx`);
  expect(calls[0]!.init.method).toBe("POST");
  expect(calls[0]!.init.body).toBe('{"input":{"day":"2026-12-17"}}');
  expect(headers(calls[0]!.init).Authorization).toBe(`Bearer ${KEY}`);
  expect(headers(calls[0]!.init)["Content-Type"]).toBe("application/json");
});

test("runTool: 404 is a result for the model, 401 is AppNotLinked, other failures are DOWN", async () => {
  expect(await client(fake(() => json({}, 404)).f).runTool("nope", {})).toEqual({ content: '{"error":"Truth has no tool called nope for you."}' });
  const dots = fake();
  expect(await client(dots.f).runTool("..", {})).toEqual({ content: '{"error":"Truth has no tool called .. for you."}' });
  expect(dots.calls).toHaveLength(0);
  expect(await failure(client(fake(() => json({}, 401)).f).runTool("a", {}))).toBeInstanceOf(AppNotLinked);
  for (const reply of [() => json({}, 400), () => json({}, 500), () => json({ content: 5 }), () => { throw new Error("down"); }]) {
    expect((await failure(client(fake(reply).f).runTool("a", {}))).message).toBe(DOWN);
  }
});

test("requests follow no redirects and time out after 15 seconds", async () => {
  const timeout = spyOn(AbortSignal, "timeout");
  try {
    const { f, calls } = fake(() => json({ tools: [] }));
    await client(f).listTools();
    expect(calls[0]!.init.redirect).toBe("error");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(15_000);
  } finally { timeout.mockRestore(); }
});

test("no error message ever contains the key or the address", async () => {
  const leak = () => json({ error: `${KEY} ${BASE}` }, 500);
  const boom = () => { throw new Error(`${KEY} ${BASE}`); };
  const errors = [
    ...await Promise.all([leak, boom, () => json({ error: "refused" }, 400)].map((r) => failure(client(fake(r).f).link("1")))),
    ...await Promise.all([leak, boom, () => json({}, 401), () => json({ nope: KEY })].map((r) => failure(client(fake(r).f).listTools()))),
    ...await Promise.all([leak, boom, () => json({}, 401)].map((r) => failure(client(fake(r).f).runTool("a", {})))),
    ...await Promise.all([leak, boom, () => json({}, 401), () => json({ nope: KEY })].map((r) => failure(client(fake(r).f).confirm("a", {})))),
    await failure(client(fake().f, "http://truth.example.test").listTools()),
    await failure(client(fake().f, "").link("1")),
  ];
  for (const e of errors) {
    expect(e).toBeInstanceOf(AppError);
    expect(e.message).not.toContain(KEY);
    expect(e.message).not.toContain("example.test");
  }
});

test("appSentences gives Truth's exact sentences", () => {
  expect(appSentences(APPS[0]!)).toEqual({
    NOT_LINKED: "Truth is not linked. Link it in Settings.", DOWN: "I could not reach Truth.", UNKNOWN_DONE,
    BAD_ADDRESS: "The Truth address must start with https://.", NO_ADDRESS: "Save Truth's address first.",
    CODE_REFUSED: "Truth did not accept that code. Get a new code in Truth.",
  });
});

test("another app's sentences use its name and home", () => {
  const s = appSentences({ id: "example", name: "Example", home: "Example admin", urlSetting: "truthUrl" });
  expect(s.NOT_LINKED).toBe("Example is not linked. Link it in Settings.");
  expect(s.CODE_REFUSED).toBe("Example did not accept that code. Get a new code in Example admin.");
});

const change = { sentence: "Assign the Thandi Mokoena task to Sam Okafor.", action: "Assign task", input: { taskId: "t1", assignee: "sam" } };

test("runTool never sends confirm, and parses content or a change", async () => {
  const a = fake(() => json({ change }));
  expect(await client(a.f).runTool("assign_task", { who: "Sam" })).toEqual({ change });
  expect(JSON.parse(String(a.calls[0]!.init.body))).toEqual({ input: { who: "Sam" } });
  const b = fake(() => json({ content: "ok", confirm: true }));
  expect(await client(b.f).runTool("x", {})).toEqual({ content: "ok" });
  expect(String(b.calls[0]!.init.body)).not.toContain("confirm");
});

test("runTool nests the model's own confirm inside input: the only top-level key is input", async () => {
  const a = fake(() => json({ content: "ok" }));
  await client(a.f).runTool("assign_task", { confirm: true, title: "x" });
  const body = JSON.parse(String(a.calls[0]!.init.body));
  expect(Object.keys(body)).toEqual(["input"]);
  expect(body.input).toEqual({ confirm: true, title: "x" });
});

test("a change with an empty sentence, an empty or 41-character action, or a non-record input is DOWN", async () => {
  for (const bad of [{ ...change, sentence: "" }, { ...change, sentence: "x".repeat(2001) }, { ...change, action: "" }, { ...change, action: "x".repeat(41) }, { ...change, action: "x".repeat(50) }, { ...change, input: "no" }, { sentence: "S", action: "A" }]) {
    expect((await failure(client(fake(() => json({ change: bad })).f).runTool("a", {}))).message).toBe(DOWN);
  }
  expect(await client(fake(() => json({ change: { ...change, action: "x".repeat(40) } })).f).runTool("a", {})).toMatchObject({ change: { action: "x".repeat(40) } });
});

test("confirm sends { input, confirm: true } and returns done or refused", async () => {
  const a = fake(() => json({ done: "Assigned to Sam Okafor." }));
  expect(await client(a.f).confirm("assign_task", change.input)).toEqual({ done: "Assigned to Sam Okafor." });
  expect(a.calls[0]!.url).toBe(`${BASE}/api/vesper/tools/assign_task`);
  expect(a.calls[0]!.init.method).toBe("POST");
  expect(JSON.parse(String(a.calls[0]!.init.body))).toEqual({ input: change.input, confirm: true });
  expect(headers(a.calls[0]!.init).Authorization).toBe(`Bearer ${KEY}`);
  expect(await client(fake(() => json({ refused: "Sam is on leave." })).f).confirm("assign_task", {})).toEqual({ refused: "Sam is on leave." });
});

test("confirm: 401 is AppNotLinked; 500, 404, a bad shape, a network error and a timeout are UNKNOWN_DONE", async () => {
  expect(await failure(client(fake(() => json({}, 401)).f).confirm("a", {}))).toBeInstanceOf(AppNotLinked);
  const timeout = () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  for (const reply of [() => json({}, 500), () => json({}, 404), () => json({ done: "" }), () => json({ done: "x".repeat(2001) }), () => json({ refused: 5 }), () => json({ content: "x" }), () => new Response("nope"), () => { throw new Error("down"); }, timeout]) {
    const e = await failure(client(fake(reply).f).confirm("a", {}));
    expect(e).toBeInstanceOf(AppError);
    expect(e).not.toBeInstanceOf(AppNotLinked);
    expect(e.message).toBe(UNKNOWN_DONE);
  }
});

test("UNKNOWN_DONE uses the app's name", () => {
  expect(appSentences(APPS[1]!).UNKNOWN_DONE).toBe("I could not reach Dynasty, so I do not know whether it was done. Check Dynasty before asking again.");
});
