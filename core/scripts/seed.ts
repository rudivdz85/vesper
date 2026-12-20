import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBrief } from "../src/brief";
import { openDb } from "../src/db/open";
import { calendar_events, items, mailboxes } from "../src/db/schema";
import { markOk } from "../src/health";
import { collectMailbox } from "../src/mail/collect";
import { fakeSession } from "../src/mail/fake-session";
import { createFakeModel } from "../src/model/fake";
import type { SortKind, Urgency } from "../src/model/types";
import { putSettings } from "../src/settings";
import { sortPending } from "../src/sort";

// A fresh development database on every run, filled from the made-up fixtures only.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const dataDir = here("../.dev-data");
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });
const db = openDb(join(dataDir, "vesper.db"), here("../drizzle"));
const now = new Date();
const HOUR = 3_600_000;

putSettings(db, { areas: ["Studio"] });
const mailbox = db.insert(mailboxes).values({
  id: "harbour", address: "jo@example.test", label: "Harbour", area: "Studio", kind: "password", host: "imap.example.test", port: 993, added_at: now.getTime(),
}).returning().get();
const inbox = fakeSession();
const fixtures = here("../fixtures/mail");
readdirSync(fixtures).sort().forEach((name, i) => inbox.add(readFileSync(join(fixtures, name)), new Date(now.getTime() - (i + 1) * HOUR)));
await collectMailbox(db, mailbox, "dev", inbox.open, now);

// Varied kinds and urgencies, so the panel has a first item, a "needs you" list and both buckets.
const SCRIPT: [SortKind, Urgency][] = [["needs_reply", "now"], ["needs_action", "today"], ["info", "whenever"], ["needs_reply", "this_week"], ["noise", "whenever"], ["needs_action", "today"]];
const model = createFakeModel({
  sort: (inputs) => ({
    ok: true,
    value: inputs.map((input, n) => {
      const [kind, urgency] = SCRIPT[n % SCRIPT.length]!;
      return { itemId: input.itemId, kind, urgency, area: "Studio", summary: `About: ${input.subject.trim() || "(No subject)"}`, nextStep: "Have a look.", confidence: 0.9 };
    }),
  }),
});
await sortPending(db, model, now);

const at = (hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour).getTime();
db.insert(calendar_events).values([
  { id: "dev-1", title: "Studio check-in", starts_at: at(9), ends_at: at(10), calendar: "Studio", all_day: 0 },
  { id: "dev-2", title: "Lunch with Sam", starts_at: at(13), ends_at: at(14), calendar: "Home", all_day: 0 },
  { id: "dev-3", title: "Market day", starts_at: at(0), ends_at: at(24), calendar: "Home", all_day: 1 },
]).run();
markOk(db, "calendar", now);
await runBrief(db, model, "morning", now, () => {});

console.log(`seeded ${db.select().from(items).all().length} items into ${dataDir}`);
