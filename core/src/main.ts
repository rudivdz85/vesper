import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApi } from "./api";
import { APPS } from "./apps/apps";
import { createAppClient } from "./apps/client";
import { createAsker } from "./ask/ask";
import { writeDraft } from "./drafts/draft";
import { readBootConfig, type BootConfig } from "./config";
import { openDb } from "./db/open";
import { createEvents } from "./events";
import { openDraftAppender } from "./mail/drafts-folder";
import { openImapSession } from "./mail/imap";
import { createAnthropicModel } from "./model/anthropic";
import { createSecrets } from "./secrets";
import { getSettings } from "./settings";
import { createTodoHdClient } from "./tasks/todohd";
import { wire } from "./wire";

let boot: { config: BootConfig; fromStdin: boolean };
try {
  boot = await readBootConfig();
} catch {
  // The boot line carries secrets, and a parse error can quote it: print a fixed line only.
  console.error("vesper-core: bad boot config");
  process.exit(1);
}
const { config, fromStdin } = boot;

mkdirSync(config.dataDir, { recursive: true });
const db = openDb(join(config.dataDir, "vesper.db"), config.migrationsDir);
const secrets = createSecrets(config.secrets);
const events = createEvents();
// Address and token are read at each call, so a changed setting or a newly entered token applies at once.
const todo = createTodoHdClient({ baseUrl: () => getSettings(db).todohdUrl, token: () => secrets.get("todohd") });
const model = createAnthropicModel({ db, apiKey: () => secrets.get("anthropic"), now: () => new Date() });
// Client ids and the Google client secret are read at each open, like the TodoHD address above.
const signIn = {
  clientId: (kind: "google" | "microsoft") => getSettings(db)[kind === "google" ? "googleClientId" : "microsoftClientId"],
  googleClientSecret: () => secrets.get("google_client_secret"),
  fetch,
  now: () => new Date(),
};
const open = openImapSession(signIn);
const apps = APPS.map((app) => createAppClient(app, { baseUrl: () => getSettings(db)[app.urlSetting], key: () => secrets.get(app.id) }));
const asker = createAsker({ db, model, apps, events, draft: (id, ins) => writeDraft({ db, model, now: () => new Date() }, id, ins, { fast: true }), now: () => new Date() });
const scheduler = wire({ db, model, events, secrets, todo, now: () => new Date(), open });

const api = createApi({ token: config.token, db, events, secrets, todo, asker, apps, appendDraft: openDraftAppender(signIn), uiDir: config.uiDir, now: () => new Date() });
Bun.serve({ hostname: "127.0.0.1", port: config.port, fetch: api.fetch });

// A laptop that sleeps misses ticks; the scheduler catches up from the stored times.
void scheduler.tick(new Date());
setInterval(() => void scheduler.tick(new Date()), 30_000);

// The Mac app owns the pipe: when it dies, stdin closes and the core goes with it.
if (fromStdin) process.stdin.on("end", () => process.exit(0));
