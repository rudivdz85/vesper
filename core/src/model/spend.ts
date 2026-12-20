import { and, gte, lt, sql } from "drizzle-orm";
import { usage } from "../db/schema";
import type { Db } from "../db/open";
import { getSettings } from "../settings";

// shortcut: prices hard-coded as of 2026-11, update when the models change. An unknown model is priced at the
// highest value of each field across this table, so an unlisted model can only over-count, never under-count.
// US dollars per million tokens. Haiku 5.5 costs more when the prompt is over 100K tokens. Cache reads are 5% of input
// on Opus 5.5 and 10% elsewhere. Opus 5 and Opus 4.8 are here because they are the server-side fallback targets.
const PRICES = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5, longIn: 0.5, longOut: 2.5, cacheRead: 0.1 },
  "claude-opus-5-5": { in: 4, out: 20, longIn: 4, longOut: 20, cacheRead: 0.05 },
  "claude-opus-5": { in: 5, out: 25, longIn: 5, longOut: 25, cacheRead: 0.1 },
  "claude-opus-4-8": { in: 5, out: 25, longIn: 5, longOut: 25, cacheRead: 0.1 },
};
const WORST = Object.values(PRICES).reduce((a, p) => ({
  in: Math.max(a.in, p.in), out: Math.max(a.out, p.out), longIn: Math.max(a.longIn, p.longIn),
  longOut: Math.max(a.longOut, p.longOut), cacheRead: Math.max(a.cacheRead, p.cacheRead),
}));
const LONG_PROMPT = 100_000;
const CACHE_WRITE = 1.25; // five-minute cache writes

export type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; speed?: string | null };

export function costUsd(model: string, u: Usage): number {
  const p = PRICES[model as keyof typeof PRICES] ?? WORST;
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const long = u.input_tokens + read + write > LONG_PROMPT;
  const input = long ? p.longIn : p.in;
  // shortcut: fast mode is 2x on every model that offers it as of 2026-12, cache included; price it per model if that changes
  const fast = u.speed === "fast" ? 2 : 1;
  return (fast * (u.input_tokens * input + write * input * CACHE_WRITE + read * input * p.cacheRead + u.output_tokens * (long ? p.longOut : p.out))) / 1e6;
}

export function recordUsage(db: Db, model: string, u: Usage, now: Date): void {
  db.insert(usage).values({ model, input_tokens: u.input_tokens, output_tokens: u.output_tokens, cost_usd: costUsd(model, u), at: now.getTime() }).run();
}

// "This month" is the calendar month in local time.
export function spentThisMonthZar(db: Db, now: Date): number {
  const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const to = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const row = db.select({ usd: sql<number>`coalesce(sum(${usage.cost_usd}), 0)` }).from(usage).where(and(gte(usage.at, from), lt(usage.at, to))).get();
  return (row?.usd ?? 0) * getSettings(db).usdToZar;
}

// shortcut: only checked before a call, so the last call can pass the cap; upgrade if a single call can cost a meaningful share of it
export const overCap = (db: Db, now: Date): boolean => spentThisMonthZar(db, now) >= getSettings(db).spendCapZar;
