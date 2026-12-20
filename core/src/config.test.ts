import { expect, test } from "bun:test";
import { parseBootConfig } from "./config";

const boot = (over: object) =>
  JSON.stringify({ port: 47411, token: "t", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: {}, ...over });

test("parseBootConfig reads a full boot line", () => {
  expect(parseBootConfig(boot({ secrets: { a: "b" } }))).toEqual({
    port: 47411, token: "t", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: { a: "b" },
  });
});
test("parseBootConfig refuses an empty token", () => {
  expect(() => parseBootConfig('{"port":47411,"token":"","dataDir":"/d","uiDir":"/u","migrationsDir":"/m","secrets":{}}')).toThrow();
});
test("parseBootConfig refuses a non-integer port", () => {
  expect(() => parseBootConfig(boot({ port: 1.5 }))).toThrow();
  expect(() => parseBootConfig(boot({ port: "47411" }))).toThrow();
});
