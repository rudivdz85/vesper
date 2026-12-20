import { z } from "zod";
import type { TodoClient } from "./types";

// Every message thrown here is a fixed sentence: never the token, the address, a response body or the underlying error.
const TIMEOUT_MS = 15_000;
const BAD_ADDRESS = "The TodoHD address must start with https://.";
const NO_REPLY = "I could not reach TodoHD.";
const BAD_ID = "TodoHD cannot take that task id.";

/** A fixed sentence from this client, fit to show as the reason TodoHD could not be read. */
export class TodoHdError extends Error {}

/** No address or no token set: the read stays silent. */
export class NotConfigured extends TodoHdError {
  constructor() { super("TodoHD is not connected."); }
}

// TodoHD sends dates as yyyy-MM-dd and a time as HH:mm. rank.ts compares dates as text against today, so a malformed
// or empty date would sort before it and count as due: the shape is checked here. snoozedUntil is an ISO datetime
// that rank.ts reads with Date.parse, so it only has to parse.
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const taskSchema = z.object({
  id: z.string().min(1), content: z.string().min(1), project: z.string(), priority: z.literal([1, 2, 3, 4]),
  due: z.object({ date, time: z.string().regex(/^\d{2}:\d{2}$/).nullable() }).nullable(),
  deadline: date.nullable(), duration: z.number().nullable(), blocked: z.boolean(),
  snoozedUntil: z.string().refine((v) => !Number.isNaN(Date.parse(v))).nullable(),
});
const listSchema = z.object({
  open: z.array(taskSchema).refine((tasks) => new Set(tasks.map((t) => t.id)).size === tasks.length), // one item per task id
  completed: z.array(z.object({ id: z.string(), content: z.string(), completedAt: z.string() })),
});
const addedSchema = z.object({ id: z.string() });

export function createTodoHdClient(deps: { baseUrl: () => string; token: () => string | undefined; fetch?: typeof fetch }): TodoClient {
  // Resolves the address and token at call time. The token is sent only to a checked address.
  async function request(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body?: unknown): Promise<Response> {
    const base = deps.baseUrl().trim();
    const token = deps.token();
    if (!base || !token) throw new NotConfigured();
    let url: URL;
    try { url = new URL(base); } catch { throw new TodoHdError(BAD_ADDRESS); }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new TodoHdError(BAD_ADDRESS);
    if (url.username || url.password) throw new TodoHdError(BAD_ADDRESS); // credentials in the address would not be sent, and are a mistake
    url.hash = "";
    url.search = new URLSearchParams(query).toString();
    url.pathname = url.pathname.replace(/\/+$/, "") + path;
    try {
      return await (deps.fetch ?? fetch)(url, {
        method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new TodoHdError(NO_REPLY); }
  }
  const refused = (res: Response) => new TodoHdError(`TodoHD answered with status ${res.status}.`);
  async function read<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
    // shortcut: the answer is read whole with no size limit (TodoHD is the owner's own service), upgrade to a capped read if the address could ever be a third party's.
    if (!res.ok) throw refused(res);
    const parsed = schema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new TodoHdError("TodoHD sent an answer I could not read.");
    return parsed.data;
  }

  return {
    async fetchTasks(since) {
      return read(await request("GET", "/api/vesper/tasks", { since: since.toISOString() }), listSchema);
    },
    async addTask(content, description) {
      return read(await request("POST", "/api/vesper/tasks", {}, { content: content.slice(0, 500), description: description.slice(0, 5000) }), addedSchema);
    },
    async completeTask(id) {
      // "." and ".." would be folded away by the URL parser, even percent-encoded.
      if (id === "" || id === "." || id === "..") throw new TodoHdError(BAD_ID);
      const res = await request("POST", `/api/vesper/tasks/${encodeURIComponent(id)}/complete`);
      if (res.status === 409) return "recurring";
      if (res.ok || res.status === 404) return "ok"; // 404: the task is gone; the next read settles the item
      throw refused(res);
    },
  };
}
