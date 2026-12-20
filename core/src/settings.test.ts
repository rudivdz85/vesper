import { expect, test } from "bun:test";
import { testDb } from "./db/testing";
import { DEFAULTS, getSettings, putSettings } from "./settings";

test("defaults match the design", () => {
  expect(getSettings(testDb())).toMatchObject({
    morningBrief: "07:00", eveningBrief: "18:00", interruptFrom: "09:00", interruptUntil: "19:00",
    interruptsPerDay: 4, spendCapZar: 1500, usdToZar: 16.6, quietStartDays: 3,
    mailFetchMinutes: 5, retentionDays: 90, firstReadDays: 7, firstReadMax: 200,
    areas: [], priorities: "", setupCompletedAt: null,
    todohdUrl: "", truthUrl: "", dynastyUrl: "", googleClientId: "", microsoftClientId: "",
    listenForWakePhrase: false,
  });
});

test("dynastyUrl saves", () => {
  const db = testDb();
  expect(putSettings(db, { dynastyUrl: "https://dynasty.example.test" }).dynastyUrl).toBe("https://dynasty.example.test");
  expect(getSettings(db).dynastyUrl).toBe("https://dynasty.example.test");
});

test("rejects bad values", () => {
  const db = testDb();
  expect(() => putSettings(db, { interruptsPerDay: -1 })).toThrow();
  expect(() => putSettings(db, { morningBrief: "7am" })).toThrow();
  expect(() => putSettings(db, { nope: 1 } as never)).toThrow();
  expect(getSettings(db)).toEqual(DEFAULTS);
});

test("a patch is stored per key and read back, leaving other keys alone", () => {
  const db = testDb();
  expect(putSettings(db, { areas: ["Home", "Work"], setupCompletedAt: 1_700_000_000_000 })).toMatchObject({
    areas: ["Home", "Work"], setupCompletedAt: 1_700_000_000_000, morningBrief: "07:00",
  });
  putSettings(db, { morningBrief: "06:30" });
  expect(getSettings(db)).toMatchObject({ areas: ["Home", "Work"], morningBrief: "06:30" });
});

test("a nullable setting can be set back to null", () => {
  const db = testDb();
  putSettings(db, { setupCompletedAt: 5 });
  expect(getSettings(db).setupCompletedAt).toBe(5);
  expect(putSettings(db, { setupCompletedAt: null }).setupCompletedAt).toBeNull();
  expect(getSettings(db).setupCompletedAt).toBeNull();
});

test("voiceKeysHaveDefaults", () => {
  expect(getSettings(testDb())).toMatchObject({ voice: "sabine", speakAnswers: true, speakNotifications: true });
});

test("voiceKeysAreChecked", () => {
  const db = testDb();
  expect(() => putSettings(db, { speakAnswers: "yes" } as never)).toThrow();
  expect(() => putSettings(db, { voice: 3 } as never)).toThrow();
  expect(putSettings(db, { voice: "", speakNotifications: false })).toMatchObject({ voice: "", speakAnswers: true, speakNotifications: false });
});

test("rejects a non-boolean listenForWakePhrase", () => {
  expect(() => putSettings(testDb(), { listenForWakePhrase: "yes" } as never)).toThrow();
});
