import { expect, test } from "vitest";
import { APPS, askPlaceholder } from "./apps";

test("the ask placeholder names mail, calendar, TodoHD and then the apps", () => {
  expect(askPlaceholder()).toBe("Ask about mail, calendar, TodoHD, Truth or Dynasty");
  expect(APPS.map((a) => a.id)).toEqual(["truth", "dynasty"]);
});
