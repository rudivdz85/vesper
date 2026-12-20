import { mask } from "../mask";

// Every tool result passes through here before a model sees it. Ids stay whole so the model can pass them back to a tool.
// shortcut: only a string that is exactly an id survives; an id inside a longer string (a URL, a sentence) is masked, upgrade if a tool returns ids inside text.
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ID = new RegExp(`^(?:${UUID}|mail:${UUID}:[0-9a-f]{16})$`);

function walk(value: unknown): unknown {
  if (typeof value === "string") return ID.test(value) ? value : mask(value);
  // shortcut: a number that looks like an account number is replaced, so a lookup by phone number may miss, upgrade if lookups by number matter.
  if (typeof value === "number") { const m = mask(String(value)); return m === String(value) ? value : m; }
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
  return value;
}

export function maskJson(text: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return mask(text); }
  return JSON.stringify(walk(parsed));
}
