import { z } from "zod";
import type { App } from "./apps";

// Every message thrown here is a fixed sentence: never the key, the address, a response body or the underlying error.
const TIMEOUT_MS = 15_000;

/** A fixed sentence from this client, fit to show to the owner. */
export class AppError extends Error {}

/** No address or no key, or the app refused the key: the owner has to link again. */
export class AppNotLinked extends AppError {}

export function appSentences(app: App) {
  const { name: n, home: h } = app;
  return {
    NOT_LINKED: `${n} is not linked. Link it in Settings.`,
    DOWN: `I could not reach ${n}.`,
    BAD_ADDRESS: `The ${n} address must start with https://.`,
    NO_ADDRESS: `Save ${n}'s address first.`,
    CODE_REFUSED: `${n} did not accept that code. Get a new code in ${h}.`,
    UNKNOWN_DONE: `I could not reach ${n}, so I do not know whether it was done. Check ${n} before asking again.`,
  };
}

export interface AppTool { name: string; description: string; input_schema: Record<string, unknown> }
/** What an app answers to a change tool when it is not confirmed: the plain sentence, the button's words, the checked input to send back. */
export interface PreparedChange { sentence: string; action: string; input: Record<string, unknown> }
export type RunResult = { content: string } | { change: PreparedChange };
export type ConfirmResult = { done: string } | { refused: string };
export interface AppClient {
  app: App;
  link(code: string): Promise<string>;
  listTools(): Promise<AppTool[]>;
  /** Always a preparing call: the body is { input }, never a confirm. */
  runTool(name: string, input: unknown): Promise<RunResult>;
  /** The one call that does a change: only Vesper's own code, for a change the owner confirmed. */
  confirm(name: string, input: Record<string, unknown>): Promise<ConfirmResult>;
}

const linkSchema = z.object({ key: z.string().min(1) });
const toolsSchema = z.object({ tools: z.array(z.object({ name: z.string().min(1), description: z.string(), input_schema: z.record(z.string(), z.unknown()) })) });
const runSchema = z.union([
  z.object({ content: z.string() }),
  z.object({ change: z.object({ sentence: z.string().min(1).max(2000), action: z.string().min(1).max(40), input: z.record(z.string(), z.unknown()) }) }),
]);
const confirmSchema = z.union([z.object({ done: z.string().min(1).max(2000) }), z.object({ refused: z.string().min(1).max(2000) })]);

export function createAppClient(app: App, deps: { baseUrl: () => string; key: () => string | undefined; fetch?: typeof fetch }): AppClient {
  const { NOT_LINKED, DOWN, BAD_ADDRESS, NO_ADDRESS, CODE_REFUSED, UNKNOWN_DONE } = appSentences(app);
  // Resolves the address and key at call time. The key is sent only to a checked address; link sends none.
  async function request(method: "GET" | "POST", path: string, auth: boolean, body?: unknown, down = DOWN): Promise<Response> {
    const base = deps.baseUrl().trim();
    const key = deps.key();
    if (auth && (!base || !key)) throw new AppNotLinked(NOT_LINKED);
    if (!base) throw new AppError(NO_ADDRESS);
    let url: URL;
    try { url = new URL(base); } catch { throw new AppError(BAD_ADDRESS); }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new AppError(BAD_ADDRESS);
    if (url.username || url.password) throw new AppError(BAD_ADDRESS);
    url.hash = "";
    url.search = "";
    url.pathname = url.pathname.replace(/\/+$/, "") + path;
    try {
      return await (deps.fetch ?? fetch)(url, {
        method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { ...(auth ? { Authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new AppError(down); }
  }
  async function read<T>(res: Response, schema: z.ZodType<T>, down = DOWN): Promise<T> {
    // shortcut: the answer is read whole with no size limit (the apps are the owner's own services), upgrade to a capped read if the address could ever be a third party's.
    if (res.status === 401) throw new AppNotLinked(NOT_LINKED);
    if (!res.ok) throw new AppError(down);
    const parsed = schema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new AppError(down);
    return parsed.data;
  }

  return {
    app,
    async link(code) {
      const res = await request("POST", "/api/vesper/link", false, { code });
      if (res.status === 400) throw new AppError(CODE_REFUSED);
      return (await read(res, linkSchema)).key;
    },
    async listTools() {
      return (await read(await request("GET", "/api/vesper/tools", true), toolsSchema)).tools;
    },
    async runTool(name, input) {
      const unknown = JSON.stringify({ error: `${app.name} has no tool called ${name} for you.` });
      // "." and ".." would be folded away by the URL parser, even percent-encoded.
      if (name === "." || name === "..") return { content: unknown };
      const res = await request("POST", `/api/vesper/tools/${encodeURIComponent(name)}`, true, { input });
      if (res.status === 404) return { content: unknown }; // a result for the model, not a failure
      return read(res, runSchema);
    },
    async confirm(name, input) {
      // Once sent, any failure leaves it unknown whether the change was done, so every one says so.
      const res = await request("POST", `/api/vesper/tools/${encodeURIComponent(name)}`, true, { input, confirm: true }, UNKNOWN_DONE);
      return read(res, confirmSchema, UNKNOWN_DONE);
    },
  };
}
