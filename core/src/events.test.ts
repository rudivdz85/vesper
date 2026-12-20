import { expect, test } from "bun:test";
import { createEvents, type VesperEvent } from "./events";

test("a subscriber that throws does not stop the others or the emitter", () => {
  const events = createEvents();
  const got: VesperEvent[] = [];
  events.subscribe(() => { throw new Error("boom"); });
  events.subscribe((e) => got.push(e));
  expect(() => events.emit({ type: "view" })).not.toThrow();
  expect(got).toEqual([{ type: "view" }]);
});

test("an unsubscribed listener hears nothing more", () => {
  const events = createEvents();
  const got: VesperEvent[] = [];
  const off = events.subscribe((e) => got.push(e));
  events.emit({ type: "view" });
  off();
  events.emit({ type: "view" });
  expect(got).toHaveLength(1);
});
