import { expect, test } from "bun:test";
import { mask } from "../mask";
import { maskJson } from "./mask-json";

test("ids survive, other strings are masked", () => {
  const input = JSON.stringify({ events: [{ event_id: "3f2a1b9c-1234-4abc-8def-0123456789ab", name: "Example Night" }],
    item: "mail:00000000-0000-4000-8000-000000000099:0123456789abcdef", account: "62123456789" });
  const out = JSON.parse(maskJson(input));
  expect(out.events[0].event_id).toBe("3f2a1b9c-1234-4abc-8def-0123456789ab");
  expect(out.item).toBe("mail:00000000-0000-4000-8000-000000000099:0123456789abcdef");
  expect(out.account).toBe(mask("62123456789")); // "[NUMBER]": a value alone has no "account" word beside it
  expect(maskJson(input)).not.toContain("62123456789");
});
test("amounts, dates, times, counts and phone numbers are unchanged", () => {
  const input = JSON.stringify({ amount: "R4,500.00", due: "2026-12-11", time: "22:30", ticketsSold: 482, phone: "+27 82 555 0123" });
  expect(maskJson(input)).toBe(input);
});
test("a number that masks differently becomes the masked string", () => {
  expect(JSON.parse(maskJson(JSON.stringify({ n: 62123456789 }))).n).toBe(mask("62123456789"));
});
test("text that is not JSON is masked whole", () => {
  expect(maskJson("account 62123456789")).toBe(mask("account 62123456789"));
});
test("a bare prefix with digits is not an id", () => {
  for (const id of ["task:62123456789", "mail:62123456789"]) {
    const out = maskJson(JSON.stringify({ id }));
    expect(out).not.toContain("62123456789");
    expect(JSON.parse(out).id).toBe(mask(id));
  }
});
