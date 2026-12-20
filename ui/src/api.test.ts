import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";

const fetchMock = vi.fn();
const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

class FakeEventSource {
  static last: FakeEventSource;
  listeners = new Map<string, () => void>();
  close = vi.fn();
  constructor(public url: string) { FakeEventSource.last = this; }
  addEventListener(name: string, fn: () => void) { this.listeners.set(name, fn); }
  fire(name: string) { this.listeners.get(name)?.(); }
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  window.VESPER = undefined;
});
afterEach(() => { vi.unstubAllGlobals(); fetchMock.mockReset(); });

test("requests carry the token", async () => {
  fetchMock.mockResolvedValue(reply(200, { sources: [] }));
  await api.view();
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/view");
  expect(new Headers(init.headers).get("Authorization")).toBe("Bearer dev");
});

test("window.VESPER sets the base and the token, read at call time", async () => {
  fetchMock.mockResolvedValue(reply(200, []));
  window.VESPER = { base: "http://127.0.0.1:47411", token: "launch-1" };
  await api.bucket("handled");
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("http://127.0.0.1:47411/api/items?bucket=handled");
  expect(new Headers(init.headers).get("Authorization")).toBe("Bearer launch-1");
});

test("act posts the action as JSON and returns ok", async () => {
  fetchMock.mockResolvedValue(reply(200, { ok: true }));
  expect(await api.act("item-1", "done")).toEqual({ ok: true });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/items/item-1/action");
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toEqual({ action: "done" });
});

test("act returns the error on a 409 and does not throw", async () => {
  fetchMock.mockResolvedValue(reply(409, { error: "This task repeats. Complete it in TodoHD." }));
  expect(await api.act("item-1", "done")).toEqual({ error: "This task repeats. Complete it in TodoHD." });
});

test("act returns the error on a 502 and on a 400", async () => {
  fetchMock.mockResolvedValueOnce(reply(502, { error: "I could not reach TodoHD. Nothing was changed." }));
  fetchMock.mockResolvedValueOnce(reply(400, { error: "That request is not valid." }));
  expect(await api.act("item-1", "add_task")).toEqual({ error: "I could not reach TodoHD. Nothing was changed." });
  expect(await api.act("item-1", "open")).toEqual({ error: "That request is not valid." });
});

test("putInDrafts posts to the draft route and returns ok, or the refusal", async () => {
  fetchMock.mockResolvedValueOnce(reply(200, { ok: true }));
  expect(await api.putInDrafts("item-1")).toEqual({ ok: true });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/items/item-1/draft");
  expect(init.method).toBe("POST");
  fetchMock.mockResolvedValueOnce(reply(502, { error: "The mail server did not accept the draft." }));
  expect(await api.putInDrafts("item-1")).toEqual({ error: "The mail server did not accept the draft." });
});

test("a failing method throws the server's sentence", async () => {
  fetchMock.mockResolvedValue(reply(404, { error: "I could not find that item." }));
  await expect(api.item("missing")).rejects.toThrow("I could not find that item.");
});

test("a failing method with no sentence throws a plain fallback", async () => {
  fetchMock.mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
  await expect(api.settings()).rejects.toThrow("Something went wrong. Try again.");
});

test("a network failure throws a sentence", async () => {
  fetchMock.mockRejectedValue(new TypeError("fetch failed"));
  await expect(api.view()).rejects.toThrow("I could not reach the Vesper core.");
});

test("methods that return nothing resolve to undefined", async () => {
  fetchMock.mockResolvedValue(reply(200, { address: "a@example.test", rule: "always_show" }));
  await expect(api.senderRule("a@example.test", "always_show")).resolves.toBeUndefined();
  fetchMock.mockResolvedValue(reply(200, { ok: true }));
  await expect(api.removeMailbox("m1")).resolves.toBeUndefined();
  expect(fetchMock.mock.calls[1][0]).toBe("/api/mailboxes/m1");
  expect(fetchMock.mock.calls[1][1].method).toBe("DELETE");
});

test("sign-in starts with the address in the body and polls by flow id", async () => {
  fetchMock.mockResolvedValueOnce(reply(200, { flowId: "f1", url: "https://login.example.test/authorize" }));
  await expect(api.startSignIn("google", "desk@example.test")).resolves.toEqual({ flowId: "f1", url: "https://login.example.test/authorize" });
  const [url, init] = fetchMock.mock.calls[0];
  expect([url, init.method, JSON.parse(init.body)]).toEqual(["/api/oauth/google/start", "POST", { address: "desk@example.test" }]);
  expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");

  fetchMock.mockResolvedValueOnce(reply(200, { status: "pending" }));
  await expect(api.signInResult("f/1")).resolves.toEqual({ status: "pending" });
  const [pollUrl, pollInit] = fetchMock.mock.calls[1];
  expect([pollUrl, pollInit.method, pollInit.body]).toEqual(["/api/oauth/f%2F1", "GET", undefined]);

  fetchMock.mockResolvedValueOnce(reply(404, { error: "I could not find that sign-in." }));
  await expect(api.signInResult("f1")).rejects.toThrow("I could not find that sign-in.");
});

test("events opens one stream with the encoded token and reports the three event names", () => {
  window.VESPER = { base: "", token: "a b&c" };
  const on = vi.fn();
  api.events(on);
  const source = FakeEventSource.last;
  expect(source.url).toBe("/api/events?token=a%20b%26c");
  for (const name of ["view", "interrupt", "brief"]) source.fire(name);
  expect(on.mock.calls).toEqual([["view"], ["interrupt"], ["brief"]]);
});

test("the function events returns closes the source", () => {
  const stop = api.events(vi.fn());
  expect(FakeEventSource.last.close).not.toHaveBeenCalled();
  stop();
  expect(FakeEventSource.last.close).toHaveBeenCalledTimes(1);
});

test("a 2xx with a body that is not JSON throws the fallback sentence", async () => {
  fetchMock.mockResolvedValue(new Response("<html>proxy page</html>", { status: 200 }));
  await expect(api.view()).rejects.toThrow("Something went wrong. Try again.");
});

test("a reconnect asks for a reload, the first open does not", () => {
  const on = vi.fn();
  api.events(on);
  FakeEventSource.last.fire("open");
  expect(on).not.toHaveBeenCalled();
  FakeEventSource.last.fire("open");
  expect(on.mock.calls).toEqual([["view"]]);
});

test("linkApp posts the code to the app's link route", async () => {
  fetchMock.mockResolvedValue(reply(200, { key: "made-up-key" }));
  expect(await api.linkApp("truth", "123456")).toEqual({ key: "made-up-key" });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/apps/truth/link");
  expect(init.method).toBe("POST");
  expect(init.body).toBe('{"code":"123456"}');
});
