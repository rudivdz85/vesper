import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { accessTokenFor, finishFlow, flowResult, PROVIDERS, ProviderUnreachable, startFlow } from "./oauth";

const at = (s: string) => {
  const [h, mi, se = 0] = s.split(":").map(Number);
  return new Date(2026, 11, 14, h!, mi!, se);
};
const now = at("10:00");
const MARK = "LEAK-MARKER-7f3a"; // stands for anything the provider sends that must never come out
let n = 0;
const fresh = (what: string) => `made-up-${what}-${++n}`;

type Call = { url: string; init: RequestInit; body: URLSearchParams };
function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init, body: new URLSearchParams(String(init.body)) });
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const granted = (refresh?: string) => json({ access_token: fresh("access"), token_type: "Bearer", expires_in: 3599, ...(refresh ? { refresh_token: refresh } : {}) });

test("the consent address carries the right values", () => {
  const { flowId, url } = startFlow("google", "cid", "a@example.test", now);
  const u = new URL(url);
  expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: "cid", scope: "https://mail.google.com/", access_type: "offline", prompt: "consent", code_challenge_method: "S256", redirect_uri: "http://localhost:47411/oauth/callback", login_hint: "a@example.test" });
  expect(u.searchParams.get("response_type")).toBe("code");
  expect(u.searchParams.get("state")).toBe(flowId);
  expect(flowId).toMatch(/^[0-9a-f]{64}$/);
});

test("microsoft asks for IMAP and offline access", () => {
  const u = new URL(startFlow("microsoft", "cid", "a@example.test", now).url);
  expect(u.origin + u.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  expect(u.searchParams.get("scope")).toBe("https://outlook.office.com/IMAP.AccessAsUser.All offline_access");
  expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  expect(u.searchParams.get("login_hint")).toBe("a@example.test");
  expect(u.searchParams.has("access_type")).toBe(false);
  expect(u.searchParams.has("prompt")).toBe(false);
  expect(PROVIDERS.microsoft).toMatchObject({ host: "outlook.office365.com", port: 993 });
  expect(PROVIDERS.google).toMatchObject({ host: "imap.gmail.com", port: 993 });
});

test("the verifier never appears in the consent address and the challenge matches it", async () => {
  const { flowId, url } = startFlow("microsoft", "cid", "a@example.test", now);
  const f = fakeFetch(granted(fresh("refresh")));
  await finishFlow(flowId, "code-1", { fetch: f.fetch, now });
  const verifier = f.calls[0]!.body.get("code_verifier")!;
  expect(verifier.length).toBeGreaterThanOrEqual(43);
  expect(url).not.toContain(verifier);
  expect(new URL(url).searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
});

test("an unknown or expired flow is refused", async () => {
  const f = fakeFetch(granted(fresh("refresh")));
  await expect(finishFlow("0".repeat(64), "code-1", { fetch: f.fetch, now })).rejects.toThrow();
  const { flowId } = startFlow("microsoft", "cid", "a@example.test", now);
  await expect(finishFlow(flowId, "code-1", { fetch: f.fetch, now: at("10:10") })).rejects.toThrow();
  expect(flowResult(flowId)).toEqual({ status: "failed", error: "Sign-in took longer than 10 minutes. Try again." });
  expect(f.calls).toHaveLength(0);
  // A flow nobody finished reads as failed once its 10 minutes are up.
  const idle = startFlow("microsoft", "cid", "a@example.test", now).flowId;
  expect(flowResult(idle, at("10:09"))).toEqual({ status: "pending" });
  expect(flowResult(idle, at("10:10"))!.status).toBe("failed");
});

test("the refresh token is handed over once", async () => {
  const refresh = fresh("refresh");
  const { flowId } = startFlow("microsoft", "cid", "a@example.test", now);
  expect(flowResult(flowId)).toEqual({ status: "pending" });
  expect(await finishFlow(flowId, "code-1", { fetch: fakeFetch(granted(refresh)).fetch, now })).toBe(true);
  expect(flowResult(flowId)).toEqual({ status: "done", refreshToken: refresh });
  const second = flowResult(flowId);
  expect(second).toBeUndefined(); // forgotten: the route answers 404
  expect(JSON.stringify(second ?? null)).not.toContain(refresh);
});

test("access tokens are cached until a minute before expiry", async () => {
  const refresh = fresh("refresh");
  const f = fakeFetch(() => json({ access_token: fresh("access"), token_type: "Bearer", expires_in: 3600 })());
  const first = await accessTokenFor("microsoft", "cid", refresh, { fetch: f.fetch, now });
  expect(await accessTokenFor("microsoft", "cid", refresh, { fetch: f.fetch, now: at("10:10") })).toBe(first);
  expect(f.calls).toHaveLength(1);
  const renewed = await accessTokenFor("microsoft", "cid", refresh, { fetch: f.fetch, now: at("10:59:30") });
  expect(f.calls).toHaveLength(2);
  expect(renewed).not.toBe(first);
  expect(f.calls[0]!.body.get("grant_type")).toBe("refresh_token");
  expect(f.calls[0]!.body.get("refresh_token")).toBe(refresh);
});

test("the cache is per refresh token, so two mailboxes never share an access token", async () => {
  const f = fakeFetch(() => json({ access_token: fresh("access"), token_type: "Bearer", expires_in: 3600 })());
  const a = await accessTokenFor("google", "cid", fresh("refresh"), { clientSecret: "gs", fetch: f.fetch, now });
  const b = await accessTokenFor("google", "cid", fresh("refresh"), { clientSecret: "gs", fetch: f.fetch, now });
  expect(f.calls).toHaveLength(2);
  expect(a).not.toBe(b);
});

test("google's token requests carry the client secret and microsoft's do not", async () => {
  for (const [provider, secretSent] of [["google", true], ["microsoft", false]] as const) {
    const f = fakeFetch(granted(fresh("refresh")));
    const { flowId } = startFlow(provider, "cid", "a@example.test", now);
    await finishFlow(flowId, "code-1", { clientSecret: "made-up-client-secret", fetch: f.fetch, now });
    await accessTokenFor(provider, "cid", fresh("refresh"), { clientSecret: "made-up-client-secret", fetch: f.fetch, now });
    expect(f.calls).toHaveLength(2);
    for (const c of f.calls) expect(c.body.get("client_secret")).toBe(secretSent ? "made-up-client-secret" : null);
    // Microsoft names the resource by scope on both token requests; Google's carry no scope.
    for (const c of f.calls) expect(c.body.get("scope")).toBe(secretSent ? null : "https://outlook.office.com/IMAP.AccessAsUser.All offline_access");
  }
});

test("the exchange is a form POST to exactly the table's token address and follows no redirect", async () => {
  for (const provider of ["google", "microsoft"] as const) {
    const f = fakeFetch(granted(fresh("refresh")));
    const { flowId } = startFlow(provider, "cid", "a@example.test", now);
    await finishFlow(flowId, "code-1", { clientSecret: "gs", fetch: f.fetch, now });
    const [c] = f.calls;
    expect(c!.url).toBe(provider === "google" ? "https://oauth2.googleapis.com/token" : "https://login.microsoftonline.com/common/oauth2/v2.0/token");
    expect(c!.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(c!.init.body).toBeInstanceOf(URLSearchParams); // fetch sends it as application/x-www-form-urlencoded
    expect(c!.init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(c!.body)).toMatchObject({ client_id: "cid", grant_type: "authorization_code", code: "code-1", redirect_uri: "http://localhost:47411/oauth/callback" });
  }
});

test("a refused, unreadable or unreachable exchange fails with a fixed sentence that holds nothing from the answer", async () => {
  const answers = [
    json({ error: "invalid_grant", error_description: MARK }, 400),
    json({ error: MARK }, 500),
    () => new Response(`<html>${MARK}</html>`, { status: 200 }),
    json({ access_token: MARK, token_type: "Bearer" }),
    () => { throw new Error(MARK); },
  ];
  for (const answer of answers) {
    const { flowId } = startFlow("microsoft", "cid", "a@example.test", now);
    expect(await finishFlow(flowId, "code-1", { fetch: fakeFetch(answer).fetch, now })).toBe(false);
    const result = flowResult(flowId);
    expect(result).toEqual({ status: "failed", error: "I could not finish signing in. Try again." });
    expect(JSON.stringify(result)).not.toContain(MARK);
  }
});

test("an exchange that grants no refresh token fails", async () => {
  const { flowId } = startFlow("google", "cid", "a@example.test", now);
  expect(await finishFlow(flowId, "code-1", { clientSecret: "gs", fetch: fakeFetch(granted()).fetch, now })).toBe(false);
  expect(flowResult(flowId)).toEqual({ status: "failed", error: "The sign-in gave me no lasting access to this mailbox. Try again." });
});

test("a second finishFlow is refused and changes no other flow", async () => {
  const refresh = fresh("refresh");
  const one = startFlow("microsoft", "cid", "a@example.test", now).flowId;
  const other = startFlow("microsoft", "cid", "b@example.test", now).flowId;
  const f = fakeFetch(granted(refresh));
  await finishFlow(one, "code-1", { fetch: f.fetch, now });
  await expect(finishFlow(one, "code-2", { fetch: f.fetch, now })).rejects.toThrow();
  expect(f.calls).toHaveLength(1);
  expect(flowResult(other)).toEqual({ status: "pending" });
  expect(flowResult(one)).toEqual({ status: "done", refreshToken: refresh });
});

test("two finishes at once for the same flow exchange the code once", async () => {
  const { flowId } = startFlow("microsoft", "cid", "a@example.test", now);
  const f = fakeFetch(granted(fresh("refresh")));
  const both = await Promise.allSettled([finishFlow(flowId, "code-1", { fetch: f.fetch, now }), finishFlow(flowId, "code-1", { fetch: f.fetch, now })]);
  expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(f.calls).toHaveLength(1);
});

test("at most 20 flows exist: starting another forgets the oldest", async () => {
  const ids = Array.from({ length: 21 }, () => startFlow("microsoft", "cid", "a@example.test", now).flowId);
  expect(flowResult(ids[0]!)).toBeUndefined();
  expect(flowResult(ids[1]!)).toEqual({ status: "pending" });
  expect(flowResult(ids[20]!)).toEqual({ status: "pending" });
});

test("a failed refresh throws a fixed sentence with no cause and nothing from the answer", async () => {
  const refresh = fresh("refresh");
  const err = await accessTokenFor("google", "cid", refresh, { clientSecret: "gs", fetch: fakeFetch(json({ error: "invalid_grant", error_description: MARK }, 400)).fetch, now })
    .then(() => null, (e: unknown) => e as Error);
  expect(err!.message).toBe("I could not finish signing in. Try again.");
  expect(err!.cause).toBeUndefined();
  for (const leak of [MARK, refresh, "gs"]) expect(JSON.stringify({ ...err, message: err!.message })).not.toContain(leak);
});

test("a provider that cannot be reached is told apart from one that refuses", async () => {
  const refresh = (answer: () => Response) => accessTokenFor("microsoft", "cid", fresh("refresh"), { fetch: fakeFetch(answer).fetch, now })
    .then(() => null, (e: unknown) => e as Error);
  // A busy provider (408, 429) is not a refused sign-in either.
  const unreachable = [() => { throw new Error(MARK); }, json({ error: MARK }, 503), json({ error: MARK }, 500), json({ error: MARK }, 408), json({ error: MARK }, 429)];
  for (const answer of unreachable) {
    const err = await refresh(answer);
    expect(err).toBeInstanceOf(ProviderUnreachable);
    expect(err!.message).toBe("I could not reach the sign-in service.");
    expect(err!.cause).toBeUndefined();
    expect(JSON.stringify({ ...err, message: err!.message })).not.toContain(MARK);
  }
  const refused = [json({ error: "invalid_grant", error_description: MARK }, 400), json({ error: MARK }, 401), json({ access_token: MARK })];
  for (const answer of refused) {
    const err = await refresh(answer);
    expect(err).not.toBeInstanceOf(ProviderUnreachable);
    expect(err!.message).toBe("I could not finish signing in. Try again.");
    expect(err!.cause).toBeUndefined();
  }
});
