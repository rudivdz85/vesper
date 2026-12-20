import { expect, test } from "vitest";
import { actionsFor } from "./actions";
import type { Action } from "./api";
import type { ItemDto } from "./types";

const mailItem: ItemDto = {
  id: "mail-1", kind: "mail", area: "Harbour", title: "Supplier queries an invoice", from: "Supplier",
  fromAddress: "supplier@example.test", line: "They need an answer before 12:00.", urgency: "today", unsorted: false,
};
const taskItem: ItemDto = {
  id: "task-1", kind: "task", area: "Atlas", title: "Send the quote", from: null,
  fromAddress: null, line: "Due this week.", urgency: "this_week", unsorted: false,
};

test("never more than three, except a mail row and an opened mail (four, Ignore among them), and every action is reachable", () => {
  const all = new Set<Action>();
  for (const item of [mailItem, taskItem]) for (const surface of ["row", "detail", "bucket"] as const) {
    const a = actionsFor(item, surface); expect(a.length).toBeLessThanOrEqual(item === mailItem && surface !== "bucket" ? 4 : 3); a.forEach((x) => all.add(x));
  }
  expect(all).toEqual(new Set(["open", "done", "later", "add_task", "not_needed", "needed"]));
});

test("needed appears only in a bucket list, add_task never on a task", () => {
  for (const item of [mailItem, taskItem]) for (const surface of ["row", "detail"] as const) {
    expect(actionsFor(item, surface)).not.toContain("needed");
  }
  for (const surface of ["row", "detail", "bucket"] as const) {
    for (const action of ["add_task", "not_needed", "needed"] as const) expect(actionsFor(taskItem, surface)).not.toContain(action);
  }
  // The default comes first.
  expect(actionsFor(mailItem, "row")).toEqual(["open", "done", "later", "not_needed"]);
  expect(actionsFor(taskItem, "row")).toEqual(["open", "done", "later"]);
  expect(actionsFor(mailItem, "detail")).toEqual(["done", "later", "add_task", "not_needed"]);
  expect(actionsFor(taskItem, "detail")).toEqual(["done", "later"]);
  expect(actionsFor(mailItem, "bucket")).toEqual(["open", "needed"]);
  expect(actionsFor(taskItem, "bucket")).toEqual(["open"]);
});
