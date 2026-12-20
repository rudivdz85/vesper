import type { AskState, AskTurn, ItemDetail, ItemDto, Mailbox, NewMailbox, Settings, SignInResult, ViewDto, Writing } from "./types";

export type Action = "open" | "done" | "later" | "add_task" | "not_needed" | "needed" | "put_in_drafts";
export type EventName = "view" | "interrupt" | "brief" | "ask";

const NETWORK = "I could not reach the Vesper core.";
const FALLBACK = "Something went wrong. Try again.";

// The sentence to show for a failed call: the server's or network's own, else the fallback.
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : FALLBACK);

// Read per call, so tests and the Mac app can set window.VESPER after this module loads.
const config = () => window.VESPER ?? { base: import.meta.env.VITE_VESPER_BASE ?? "", token: import.meta.env.VITE_VESPER_TOKEN ?? "dev" };

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const { base, token } = config();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    return await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error(NETWORK); // never the original error: its text can carry the request
  }
}

const errorOf = async (res: Response): Promise<string | undefined> => {
  const body: unknown = await res.json().catch(() => undefined);
  const error = (body as { error?: unknown } | null | undefined)?.error;
  return typeof error === "string" ? error : undefined;
};

// Every method except act: a non-2xx answer throws the server's sentence.
export async function request<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  if (!res.ok) throw new Error((await errorOf(res)) ?? FALLBACK);
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(FALLBACK); // a 2xx that is not JSON, such as a page from a proxy
  }
}
const call = async (method: string, path: string, body?: unknown): Promise<void> => { await request(method, path, body); };

// A POST whose refusals come back as { error } instead of a throw.
async function refusable(path: string, body?: unknown): Promise<{ ok: true } | { error: string }> {
  const res = await send("POST", path, body);
  if (res.ok) return { ok: true };
  const error = await errorOf(res);
  if (error === undefined) throw new Error(FALLBACK);
  return { error };
}

export const api = {
  view: () => request<ViewDto>("GET", "/api/view"),
  bucket: (name: "handled" | "can_wait") => request<ItemDto[]>("GET", `/api/items?bucket=${name}`),
  // Handled items older than a day, 100 at a time from `offset`; `more` says whether another page follows.
  olderHandled: (offset: number) => request<{ items: ItemDto[]; more: boolean }>("GET", `/api/items?bucket=handled_older&offset=${offset}`),
  item: (id: string) => request<ItemDetail>("GET", `/api/items/${encodeURIComponent(id)}`),
  // A refusal (409 repeating task, 502 TodoHD down, 400) comes back as { error }, not a throw.
  act: (id: string, action: Action) => refusable(`/api/items/${encodeURIComponent(id)}/action`, { action }),
  // Adds the item's draft to the mailbox's Drafts folder; refusals (404, 400, 409, 502) come back as { error }.
  putInDrafts: (id: string) => refusable(`/api/items/${encodeURIComponent(id)}/draft`),
  senderRule: (address: string, rule: "always_show" | "never_interrupt") => call("POST", "/api/sender-rules", { address, rule }),
  // A suggested rule: Yes adds it, No means it is never offered again. A closed suggestion (409, 404) comes back as { error }.
  answerRule: (id: number, answer: "yes" | "no") => refusable(`/api/learned-rules/${id}`, { answer }),
  learnedRules: () => request<{ id: number; rule: string }[]>("GET", "/api/learned-rules"),
  removeRule: (id: number) => call("DELETE", `/api/learned-rules/${id}`),
  settings: () => request<Settings>("GET", "/api/settings"),
  saveSettings: (patch: Partial<Settings>) => request<Settings>("PUT", "/api/settings", patch),
  mailboxes: () => request<Mailbox[]>("GET", "/api/mailboxes"),
  addMailbox: (m: NewMailbox) => request<Mailbox>("POST", "/api/mailboxes", m),
  removeMailbox: (id: string) => call("DELETE", `/api/mailboxes/${encodeURIComponent(id)}`),
  writing: () => request<Writing[]>("GET", "/api/writing"),
  saveRules: (mailboxId: string, rules: string) => call("PUT", `/api/writing/${encodeURIComponent(mailboxId)}`, { rules }),
  startSignIn: (provider: "microsoft" | "google", address: string) => request<{ flowId: string; url: string }>("POST", `/api/oauth/${provider}/start`, { address }),
  signInResult: (flowId: string) => request<SignInResult>("GET", `/api/oauth/${encodeURIComponent(flowId)}`),
  ask: (question: string, openItemId?: string) => request<AskTurn>("POST", "/api/ask", { question, openItemId }),
  // The button for a waiting change; a 409 (stale, or the core is busy) throws its sentence.
  decide: (id: string, confirm: boolean) => request<AskTurn>("POST", "/api/ask/change", { id, confirm }),
  askState: () => request<AskState>("GET", "/api/ask"),
  linkApp: (id: string, code: string) => request<{ key: string }>("POST", `/api/apps/${encodeURIComponent(id)}/link`, { code }),
  completeSetup: () => request<Settings>("POST", "/api/setup/complete"),
  events(on: (name: EventName) => void): () => void {
    const { base, token } = config();
    const source = new EventSource(`${base}/api/events?token=${encodeURIComponent(token)}`);
    for (const name of ["view", "interrupt", "brief", "ask"] as const) source.addEventListener(name, () => on(name));
    // Events sent while the stream was down are lost, so every open after the first asks for a reload.
    let opened = false;
    source.addEventListener("open", () => { if (opened) on("view"); opened = true; });
    return () => source.close();
  },
};
