import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export type Provider = "microsoft" | "google";

export const PROVIDERS: Record<Provider, { authUrl: string; tokenUrl: string; scope: string; host: string; port: 993 }> = {
  microsoft: {
    authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
    host: "outlook.office365.com",
    port: 993,
  },
  google: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "https://mail.google.com/",
    host: "imap.gmail.com",
    port: 993,
  },
};

const REDIRECT = "http://localhost:47411/oauth/callback";
const FLOW_MS = 10 * 60_000;
const MAX_FLOWS = 20;
const TIMEOUT_MS = 15_000;

// Shown to the owner. Never the provider's text.
const FAILED = "I could not finish signing in. Try again.";
const NO_REFRESH = "The sign-in gave me no lasting access to this mailbox. Try again.";
const EXPIRED = "Sign-in took longer than 10 minutes. Try again.";
const DENIED = "Sign-in was cancelled or refused. Try again.";

/** The token request never got an answer, or the provider answered 5xx: a sign-in that may still be good. */
export class ProviderUnreachable extends Error {
  constructor() { super("I could not reach the sign-in service."); }
}

type Result = { status: "pending" } | { status: "done"; refreshToken: string } | { status: "failed"; error: string };
type Deps = { clientSecret?: string; fetch?: typeof fetch; now: Date };

// Memory only. `open` turns false the moment a finish starts, so a flow is finished at most once.
const flows = new Map<string, { provider: Provider; clientId: string; verifier: string; startedAt: number; open: boolean; result: Result }>();

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

export function startFlow(provider: Provider, clientId: string, address: string, now: Date): { flowId: string; url: string } {
  for (const [id, f] of flows) if (now.getTime() - f.startedAt >= FLOW_MS) flows.delete(id);
  while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value!); // a Map keeps insertion order: oldest first
  const flowId = randomBytes(32).toString("hex"); // also the state
  const verifier = randomBytes(32).toString("base64url");
  flows.set(flowId, { provider, clientId, verifier, startedAt: now.getTime(), open: true, result: { status: "pending" } });
  const p = PROVIDERS[provider];
  const url = new URL(p.authUrl);
  url.search = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: REDIRECT, scope: p.scope, state: flowId,
    code_challenge: sha256(verifier), code_challenge_method: "S256", login_hint: address,
    ...(provider === "google" ? { access_type: "offline", prompt: "consent" } : {}),
  }).toString();
  return { flowId, url: url.href };
}

function expire(flow: { startedAt: number; open: boolean; result: Result }, now: Date) {
  if (flow.open && now.getTime() - flow.startedAt >= FLOW_MS) Object.assign(flow, { open: false, result: { status: "failed", error: EXPIRED } });
}

// The flow, now no longer open, or a throw when it is unknown, expired or already finishing.
function claim(flowId: string, now: Date) {
  const flow = flows.get(flowId);
  if (flow) expire(flow, now);
  if (!flow?.open) throw new Error("This sign-in is not waiting to be finished.");
  flow.open = false;
  return flow;
}

const answer = z.object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive(), refresh_token: z.string().min(1).optional() });

// Nothing from the request or the answer leaves this function: every failure is one of two fixed sentences, with no cause.
async function tokenRequest(provider: Provider, params: Record<string, string>, deps: Deps): Promise<z.infer<typeof answer>> {
  const p = PROVIDERS[provider];
  // A desktop client cannot keep a secret, so Microsoft takes none; Google's desktop clients still have one.
  const secret: Record<string, string> = provider === "google" && deps.clientSecret ? { client_secret: deps.clientSecret } : {};
  // Microsoft's token endpoint names the resource by scope; Google's takes no scope here.
  const scope: Record<string, string> = provider === "microsoft" ? { scope: p.scope } : {};
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(p.tokenUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      body: new URLSearchParams({ ...params, ...scope, ...secret }),
    });
  } catch {
    throw new ProviderUnreachable(); // offline, DNS, TLS, the timeout or a refused redirect
  }
  if (res.status >= 500 || res.status === 408 || res.status === 429) throw new ProviderUnreachable(); // down or busy, not a refusal
  try {
    const parsed = res.ok ? answer.safeParse(await res.json()) : undefined;
    if (parsed?.success) return parsed.data;
  } catch {
    /* an unreadable answer: falls through to the fixed sentence */
  }
  throw new Error(FAILED);
}

/** Returns whether the flow is done. Throws, and changes nothing, when the flow is unknown, expired or already finished. */
export async function finishFlow(flowId: string, code: string, deps: Deps): Promise<boolean> {
  const flow = claim(flowId, deps.now);
  try {
    const a = await tokenRequest(flow.provider, {
      client_id: flow.clientId, grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: flow.verifier,
    }, deps);
    if (!a.refresh_token) throw new Error(NO_REFRESH);
    flow.result = { status: "done", refreshToken: a.refresh_token };
    return true;
  } catch (e) {
    flow.result = { status: "failed", error: e instanceof Error && e.message === NO_REFRESH ? NO_REFRESH : FAILED };
    return false;
  }
}

/** The provider sent the owner back with an error instead of a code. Throws like finishFlow. */
export function failFlow(flowId: string, now: Date): void {
  claim(flowId, now).result = { status: "failed", error: DENIED };
}

/** Undefined for an unknown flow. "done" is returned once, then the flow is forgotten. */
export function flowResult(flowId: string, now?: Date): Result | undefined {
  const flow = flows.get(flowId);
  if (!flow) return undefined;
  if (now) expire(flow, now);
  if (flow.result.status === "done") flows.delete(flowId);
  return flow.result;
}

// Keyed by a hash of the refresh token, so the token itself is never a key.
const cache = new Map<string, { token: string; until: number }>();

// shortcut: a new refresh token in a refresh answer is dropped, because the core cannot write the Keychain. Google does
// not rotate its refresh tokens, so Google sign-in lasts until revoked or six months unused. Microsoft's first refresh token
// lives 90 days, so a Microsoft mailbox must be signed in again every 90 days. Upgrade when the core can hand a new
// refresh token to the Mac app to store.
export async function accessTokenFor(provider: Provider, clientId: string, refreshToken: string, deps: Deps): Promise<string> {
  const key = `${provider}\n${clientId}\n${sha256(refreshToken)}`;
  const hit = cache.get(key);
  if (hit && deps.now.getTime() < hit.until) return hit.token;
  const a = await tokenRequest(provider, { client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken }, deps);
  cache.set(key, { token: a.access_token, until: deps.now.getTime() + a.expires_in * 1000 - 60_000 });
  return a.access_token;
}
