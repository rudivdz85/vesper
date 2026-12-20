import { expect, test } from "bun:test";
import { testDb } from "../db/testing";
import { putSettings } from "../settings";
import { costUsd, overCap, recordUsage, spentThisMonthZar } from "./spend";

test("pricing", () => {
  // Haiku 5.5 costs five times more once the prompt passes 100K tokens, so 1e6 input is in the higher tier.
  expect(costUsd("claude-haiku-5-5", { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(3);
  expect(costUsd("claude-haiku-5-5", { input_tokens: 1e5, output_tokens: 1e5 })).toBeCloseTo(0.06);
  expect(costUsd("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(24);
});

test("cache reads and writes are priced from the input price", () => {
  const u = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 };
  expect(costUsd("claude-opus-5-5", u)).toBeCloseTo(0.2 + 5); // read 5%, write 125% of $4
  expect(costUsd("claude-haiku-5-5", { ...u, cache_read_input_tokens: 1e4, cache_creation_input_tokens: 1e4 })).toBeCloseTo(0.0001 + 0.00125);
});

test("the fallback models are priced from the reference", () => {
  for (const m of ["claude-opus-5", "claude-opus-4-8"]) expect(costUsd(m, { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(30);
  expect(costUsd("claude-opus-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6 })).toBeCloseTo(0.5);
});

test("an unknown model is priced at the most expensive row, so it can only over-count", () => {
  expect(costUsd("claude-mystery", { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(30);
  expect(costUsd("claude-mystery", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6 })).toBeCloseTo(0.5);
});

test("fast mode doubles every price, cache included", () => {
  expect(costUsd("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e6, speed: "fast" })).toBeCloseTo(48);
  expect(costUsd("claude-opus-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6, speed: "fast" })).toBeCloseTo(2 * (0.2 + 5));
  expect(costUsd("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e6, speed: "standard" })).toBeCloseTo(24);
  expect(costUsd("claude-mystery", { input_tokens: 1e6, output_tokens: 1e6, speed: "fast" })).toBeCloseTo(60);
});

test("month spend is in rand and ignores last month", () => {
  const db = testDb();
  recordUsage(db, "claude-opus-5-5", { input_tokens: 1e6, output_tokens: 0 }, new Date("2026-11-30T10:00:00+02:00"));
  recordUsage(db, "claude-opus-5-5", { input_tokens: 1e6, output_tokens: 0 }, new Date("2026-12-02T10:00:00+02:00"));
  expect(spentThisMonthZar(db, new Date("2026-12-14T10:00:00+02:00"))).toBeCloseTo(4 * 16.6);
});

test("the cap is reached when spend equals it", () => {
  const db = testDb();
  const now = new Date("2026-12-14T10:00:00+02:00");
  putSettings(db, { spendCapZar: 4 * 16.6 });
  expect(overCap(db, now)).toBe(false);
  recordUsage(db, "claude-opus-5-5", { input_tokens: 1e6, output_tokens: 0 }, now);
  expect(overCap(db, now)).toBe(true);
});
