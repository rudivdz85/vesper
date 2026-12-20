import { z } from "zod";
import { settings as table } from "./db/schema";
import type { Db } from "./db/open";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const count = z.number().int().nonnegative();

const schema = z.strictObject({
  morningBrief: hhmm, eveningBrief: hhmm, interruptFrom: hhmm, interruptUntil: hhmm,
  interruptsPerDay: count, spendCapZar: z.number().nonnegative(), usdToZar: z.number().positive(),
  quietStartDays: count, mailFetchMinutes: z.number().int().positive(),
  retentionDays: z.number().int().positive(), firstReadDays: z.number().int().positive(),
  firstReadMax: z.number().int().positive(),
  areas: z.array(z.string()), priorities: z.string(), setupCompletedAt: z.number().int().nullable(),
  todohdUrl: z.string(), truthUrl: z.string(), dynastyUrl: z.string(), googleClientId: z.string(), microsoftClientId: z.string(),
  voice: z.string(), speakAnswers: z.boolean(), speakNotifications: z.boolean(),
  listenForWakePhrase: z.boolean(),
});

export type Settings = z.infer<typeof schema>;

export const DEFAULTS: Settings = {
  morningBrief: "07:00", eveningBrief: "18:00", interruptFrom: "09:00", interruptUntil: "19:00",
  interruptsPerDay: 4, spendCapZar: 1500, usdToZar: 16.6, quietStartDays: 3,
  mailFetchMinutes: 5, retentionDays: 90, firstReadDays: 7, firstReadMax: 200,
  areas: [], priorities: "", setupCompletedAt: null, todohdUrl: "", truthUrl: "", dynastyUrl: "", googleClientId: "", microsoftClientId: "",
  voice: "sabine", speakAnswers: true, speakNotifications: true, listenForWakePhrase: false,
};

// One row per key; a missing row means the default.
export function getSettings(db: Db): Settings {
  const stored = Object.fromEntries(db.select().from(table).all().map((r) => [r.key, r.value]));
  return schema.parse({ ...DEFAULTS, ...stored });
}

export function putSettings(db: Db, patch: Partial<Settings>): Settings {
  const valid = schema.partial().parse(patch);
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(valid)) {
      if (value === undefined) continue;
      tx.insert(table).values({ key, value }).onConflictDoUpdate({ target: table.key, set: { value } }).run();
    }
  });
  return getSettings(db);
}
