import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Server } from "bun";
import { routePath } from "hono/route";
import { Hono, type Context } from "hono";
import { serveStatic } from "hono/serve-static";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ASK_SENTENCES, AskBusy, CHANGE_SENTENCES, ChangeStale, type Asker } from "./ask/ask";
import { nextBriefAt } from "./brief";
import type { Db } from "./db/open";
import { composeReply } from "./drafts/compose";
import { draftView } from "./drafts/draft";
import { acceptedRules, answerRule, removeRule } from "./learning/rules";
import { NOTE_MIN_REPLIES, replyCount } from "./drafts/notes";
import { calendar_events, corrections, drafts, interrupts, items, jobs, mailboxes, messages, sender_rules, sent_mail, sources, writing } from "./db/schema";
import type { Events } from "./events";
import { markOk } from "./health";
import { APPS } from "./apps/apps";
import { AppError, appSentences, type AppClient } from "./apps/client";
import type { AppendDraft } from "./mail/drafts-folder";
import { failFlow, finishFlow, flowResult, startFlow } from "./mail/oauth";
import { bucket, buildView, dto, NO_SUBJECT, olderHandled } from "./rank";
import type { Secrets } from "./secrets";
import { getSettings, putSettings } from "./settings";
import { NotConfigured } from "./tasks/todohd";
import type { TodoClient, TodoTask } from "./tasks/types";

export interface ApiDeps { token: string; db: Db; events: Events; secrets: Secrets; todo: TodoClient; asker: Asker; apps: AppClient[]; appendDraft: AppendDraft; uiDir: string; now: () => Date; fetch?: typeof fetch }

const INVALID = "That request is not valid.";
const REPEATS = "This task repeats. Complete it in TodoHD.";
const NO_TODOHD = "I could not reach TodoHD. Nothing was changed.";
const NOT_CONNECTED = "TodoHD is not connected. Add it in Settings.";
const FIXED_SECRETS = ["anthropic", "todohd", "google_client_secret", ...APPS.map((a) => a.id)];
const SIGNED_IN = "You can close this window and go back to Vesper.";
const NOT_SIGNED_IN = "Sign-in did not work. You can close this window and go back to Vesper.";
const NO_DRAFT = "There is no draft to put in Drafts.";
const NOT_WAITING = "I am not waiting for this sign-in. Start it again from Vesper.";

const actionBody = z.strictObject({ action: z.enum(["done", "later", "add_task", "not_needed", "needed"]) });
const ruleBody = z.strictObject({ address: z.string().min(1), rule: z.enum(["always_show", "never_interrupt"]) });
const secretBody = z.strictObject({ value: z.string().min(1) });
const signInBody = z.strictObject({ address: z.email() });
// Strict: a password or secret field is an unknown key, so it is refused, never stored.
const mailboxBody = z.strictObject({
  address: z.email(), label: z.string().min(1), area: z.string(), kind: z.enum(["password", "google", "microsoft"]),
  host: z.string().nullable(), port: z.number().int().min(1).max(65535).nullable(),
});
const answerBody = z.strictObject({ answer: z.enum(["yes", "no"]) });
const rulesBody = z.strictObject({ rules: z.string().max(4000) });
const askBody = z.strictObject({ question: z.string().trim().min(1).max(2000), openItemId: z.string().min(1).max(300).optional() });
const changeBody = z.strictObject({ id: z.string().min(1).max(100), confirm: z.boolean() });
const linkBody = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
const time = z.iso.datetime({ offset: true });
const calendarBody = z.strictObject({
  events: z.array(z.strictObject({ id: z.string().min(1), title: z.string(), startsAt: time, endsAt: time, calendar: z.string(), allDay: z.boolean() }))
    .refine((events) => new Set(events.map((e) => e.id)).size === events.length),
});

const digest = (s: string) => createHash("sha256").update(s).digest();
const bad = (c: Context) => c.json({ error: INVALID }, 400);

// An unreadable body parses as undefined, so it fails the schema like any other bad body.
async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T | undefined> {
  const r = schema.safeParse(await c.req.json().catch(() => undefined));
  return r.success ? r.data : undefined;
}

export function createApi(deps: ApiDeps): Hono {
  const { db, secrets, todo, now } = deps;
  const view = () => deps.events.emit({ type: "view" });
  const itemRow = (id: string) => db.select().from(items).where(eq(items.id, id)).get();
  const noItem = (c: Context) => c.json({ error: "I could not find that item." }, 404);
  const secretKey = (key: string) => FIXED_SECRETS.includes(key)
    || (key.startsWith("mail:") && db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, key.slice(5))).get() !== undefined);

  const app = new Hono();
  app.onError((err, c) => {
    console.error(`vesper-core: ${c.req.method} ${routePath(c)} failed: ${err.name}`); // the pattern, not the path (it holds ids); never the body (it can hold a secret)
    return c.json({ error: "Something went wrong." }, 500);
  });
  app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "There is no such route." }, 404) : c.text("Not found", 404)));

  const want = digest(`Bearer ${deps.token}`);
  app.use("/api/*", async (c, next) => {
    // An EventSource cannot set headers, so only the event stream also takes the token in the query.
    const query = c.req.path === "/api/events" ? c.req.query("token") : undefined;
    const given = [c.req.header("Authorization"), query === undefined ? undefined : `Bearer ${query}`];
    if (!given.some((v) => v !== undefined && timingSafeEqual(digest(v), want))) return c.json({ error: "This request needs the launch token." }, 401);
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/api/view", (c) => c.json(buildView(db, now(), { hasAiKey: secrets.get("anthropic") !== undefined })));
  app.get("/api/items", (c) => {
    const name = c.req.query("bucket");
    if (name === "handled_older") {
      const offset = c.req.query("offset") ?? "";
      return /^\d{1,9}$/.test(offset) ? c.json(olderHandled(db, now(), Number(offset))) : bad(c);
    }
    return name === "handled" || name === "can_wait" ? c.json(bucket(db, name, now())) : bad(c);
  });

  app.get("/api/items/:id", (c) => {
    const row = itemRow(c.req.param("id"));
    if (!row) return noItem(c);
    if (row.seen_at === null) {
      db.update(items).set({ seen_at: now().getTime() }).where(eq(items.id, row.id)).run();
      view();
    }
    const thread = db.select().from(messages).where(eq(messages.item_id, row.id)).orderBy(asc(messages.received_at), asc(messages.id)).all();
    return c.json({
      item: dto(row),
      messages: thread.map((m) => ({
        messageId: m.message_id, from: m.from_name || m.from_address, fromAddress: m.from_address, subject: m.subject,
        receivedAt: new Date(m.received_at).toISOString(), text: m.text ?? "",
      })),
      task: row.kind === "task" ? (row.task_json as TodoTask) : null,
      nextStep: row.next_step?.trim() || null,
      draft: row.kind === "mail" ? draftView(db, row.id) : null,
    });
  });

  app.post("/api/items/:id/action", async (c) => {
    const row = itemRow(c.req.param("id"));
    if (!row) return noItem(c);
    const action = (await parse(c, actionBody))?.action;
    if (!action || (row.kind === "task" && (row.task_json === null || (action !== "done" && action !== "later")))) return bad(c);
    if (action === "add_task" && row.task_added_at !== null) return c.json({ ok: true }); // a double click or a retry adds no second task
    // TodoHD first: when it fails or refuses, nothing here has changed yet.
    try {
      if (action === "add_task") await todo.addTask(row.title.trim() ? row.title : NO_SUBJECT, row.summary ?? ""); // TodoHD refuses empty text
      if (action === "done" && row.kind === "task" && (await todo.completeTask((row.task_json as TodoTask).id)) === "recurring") {
        return c.json({ error: REPEATS }, 409);
      }
    } catch (e) {
      return e instanceof NotConfigured ? c.json({ error: NOT_CONNECTED }, 409) : c.json({ error: NO_TODOHD }, 502);
    }
    const at = now();
    const t = at.getTime();
    db.transaction((tx) => {
      const set = (s: Partial<typeof items.$inferInsert>) => tx.update(items).set(s).where(eq(items.id, row.id)).run();
      if (action === "not_needed" || action === "needed") {
        tx.insert(corrections).values({ item_id: row.id, verdict: action, from_address: row.from_address ?? "", subject: row.title, summary: row.summary ?? "", created_at: t }).run();
      }
      if (action === "done" || action === "not_needed") set({ state: "done", state_changed_at: t });
      if (action === "later") set({ state: "later", state_changed_at: t, later_until: nextBriefAt(at, getSettings(db)).getTime() });
      if (action === "add_task") set({ task_added_at: t });
      if (action === "needed") set({ pinned: 1, state: "open", state_changed_at: t });
    });
    view();
    return c.json({ ok: true });
  });

  // The only route that changes a mailbox, and only on the owner's tap.
  // shortcut: two requests at the same moment could both append; the panel's busy guard prevents it, add an in-flight set if a second client ever appears.
  // Also, a connection dropped after the server stored the message reports a failure, so a retry can add a second draft.
  app.post("/api/items/:id/draft", async (c) => {
    const row = itemRow(c.req.param("id"));
    if (!row) return noItem(c);
    if (row.kind !== "mail") return bad(c);
    const draft = db.select().from(drafts).where(eq(drafts.item_id, row.id)).get();
    if (draft?.put_at != null) return c.json({ ok: true });
    const raw = await composeReply(db, row.id, now());
    const answered = draft && db.select().from(messages).where(and(eq(messages.item_id, row.id), eq(messages.message_id, draft.answers_message_id))).get();
    const mailbox = answered && db.select().from(mailboxes).where(eq(mailboxes.id, answered.mailbox_id)).get();
    if (!raw || !draft || !mailbox) return c.json({ error: NO_DRAFT }, 409);
    try {
      await deps.appendDraft(mailbox, secrets.get(`mail:${mailbox.id}`) ?? "", raw);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : INVALID }, 502);
    }
    // Only the row that was composed and sent: a draft written while the append ran is a new one, not yet in Drafts.
    const marked = db.update(drafts).set({ put_at: now().getTime() })
      .where(and(eq(drafts.item_id, row.id), eq(drafts.written_at, draft.written_at), eq(drafts.answers_message_id, draft.answers_message_id), eq(drafts.body, draft.body!)))
      .returning({ id: drafts.item_id }).all();
    if (marked.length) view();
    return c.json({ ok: true });
  });

  app.post("/api/sender-rules", async (c) => {
    const body = await parse(c, ruleBody);
    if (!body) return bad(c);
    const address = body.address.toLowerCase();
    db.insert(sender_rules).values({ address, rule: body.rule }).onConflictDoUpdate({ target: sender_rules.address, set: { rule: body.rule } }).run();
    view();
    return c.json({ address, rule: body.rule });
  });

  app.get("/api/learned-rules", (c) => c.json(acceptedRules(db)));
  app.post("/api/learned-rules/:id", async (c) => {
    const id = c.req.param("id"), body = await parse(c, answerBody);
    if (!body || !/^\d{1,9}$/.test(id)) return bad(c);
    const r = answerRule(db, Number(id), body.answer, now());
    if (r !== "ok") return c.json({ error: "This suggestion is no longer open." }, r === "missing" ? 404 : 409);
    view();
    return c.json({ ok: true });
  });
  app.delete("/api/learned-rules/:id", (c) => {
    const id = c.req.param("id");
    if (!/^\d{1,9}$/.test(id)) return bad(c);
    if (!removeRule(db, Number(id), now())) return c.json({ error: "I could not find that rule." }, 404);
    view();
    return c.json({ ok: true });
  });

  app.get("/api/settings", (c) => c.json(getSettings(db)));
  app.put("/api/settings", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || Array.isArray(body) || "setupCompletedAt" in body) return bad(c);
    try {
      const settings = putSettings(db, body);
      view();
      return c.json(settings);
    } catch (e) {
      if (e instanceof z.ZodError) return bad(c);
      throw e;
    }
  });
  app.post("/api/setup/complete", (c) => {
    if (getSettings(db).setupCompletedAt === null) {
      putSettings(db, { setupCompletedAt: now().getTime() });
      view();
    }
    return c.json(getSettings(db));
  });

  app.get("/api/mailboxes", (c) => c.json(db.select().from(mailboxes).orderBy(asc(mailboxes.added_at), asc(mailboxes.id)).all()));
  app.post("/api/mailboxes", async (c) => {
    const body = await parse(c, mailboxBody);
    if (!body) return bad(c);
    const row = db.insert(mailboxes).values({ ...body, id: randomUUID(), address: body.address.toLowerCase(), added_at: now().getTime() }).returning().get();
    // An area typed here joins Areas, so the sorter can use it and it gets its ranking weight.
    const { areas } = getSettings(db);
    if (body.area.trim() && !areas.includes(body.area)) putSettings(db, { areas: [...areas, body.area] });
    view();
    return c.json(row, 201);
  });
  app.delete("/api/mailboxes/:id", (c) => {
    const id = c.req.param("id");
    if (!db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, id)).get()) return c.json({ error: "I could not find that mailbox." }, 404);
    const sourceId = `mail:${id}`;
    db.transaction((tx) => {
      const itemIds = tx.select({ id: items.id }).from(items).where(eq(items.source_id, sourceId));
      tx.delete(interrupts).where(inArray(interrupts.item_id, itemIds)).run();
      tx.delete(drafts).where(inArray(drafts.item_id, itemIds)).run();
      tx.delete(sent_mail).where(eq(sent_mail.mailbox_id, id)).run();
      tx.delete(writing).where(eq(writing.mailbox_id, id)).run();
      tx.delete(items).where(eq(items.source_id, sourceId)).run();
      tx.delete(messages).where(eq(messages.mailbox_id, id)).run();
      tx.delete(sources).where(eq(sources.id, sourceId)).run();
      tx.delete(mailboxes).where(eq(mailboxes.id, id)).run();
    });
    secrets.delete(sourceId);
    view();
    return c.json({ ok: true });
  });

  app.get("/api/writing", (c) => {
    const notes = new Map(db.select().from(writing).all().map((w) => [w.mailbox_id, w]));
    return c.json(db.select().from(mailboxes).orderBy(asc(mailboxes.added_at), asc(mailboxes.id)).all().map((m) => {
      const w = notes.get(m.id);
      return {
        mailboxId: m.id, label: m.label, note: w?.note ?? null, noteAt: w?.note_at == null ? null : new Date(w.note_at).toISOString(),
        rules: w?.rules ?? "", enoughMail: replyCount(db, m.id) >= NOTE_MIN_REPLIES,
      };
    }));
  });
  app.put("/api/writing/:mailboxId", async (c) => {
    const id = c.req.param("mailboxId");
    const body = await parse(c, rulesBody);
    if (!body) return bad(c);
    if (!db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, id)).get()) return c.json({ error: "I could not find that mailbox." }, 404);
    db.insert(writing).values({ mailbox_id: id, rules: body.rules }).onConflictDoUpdate({ target: writing.mailbox_id, set: { rules: body.rules } }).run();
    return c.json({ ok: true });
  });

  // Memory only, and no route ever reads a secret back.
  app.put("/api/secrets/:key", async (c) => {
    const key = c.req.param("key");
    const body = await parse(c, secretBody);
    if (!secretKey(key) || !body) return bad(c);
    secrets.set(key, body.value);
    // A new password, key or token is tried at the next tick, not after the rest of the interval.
    db.update(jobs).set({ next_run: null }).where(inArray(jobs.name, ["mail", "tasks"])).run();
    view();
    return c.body(null, 204);
  });
  app.delete("/api/secrets/:key", (c) => {
    const key = c.req.param("key");
    if (!secretKey(key)) return bad(c);
    secrets.delete(key);
    view();
    return c.body(null, 204);
  });

  app.post("/api/oauth/:provider/start", async (c) => {
    const provider = c.req.param("provider");
    if (provider !== "microsoft" && provider !== "google") return c.json({ error: "I do not know that kind of sign-in." }, 400);
    const name = provider === "google" ? "Google" : "Microsoft";
    const clientId = getSettings(db)[provider === "google" ? "googleClientId" : "microsoftClientId"];
    if (!clientId) return c.json({ error: `The ${name} client id is not set in Settings.` }, 400);
    if (provider === "google" && !secrets.get("google_client_secret")) return c.json({ error: "The Google client secret is not stored." }, 400);
    const body = await parse(c, signInBody);
    if (!body) return bad(c);
    return c.json(startFlow(provider, clientId, body.address.toLowerCase(), now()));
  });
  app.get("/api/oauth/:flowId", (c) => {
    c.header("Cache-Control", "no-store"); // the answer can hold a refresh token
    const result = flowResult(c.req.param("flowId"), now());
    return result ? c.json(result) : c.json({ error: "I could not find that sign-in." }, 404);
  });

  app.post("/api/ask", async (c) => {
    // A question may take 60 s, past Bun's 10 s idle timeout: give this request 70 s. Absent in tests.
    (c.env as Server<unknown> | undefined)?.timeout(c.req.raw, 70);
    const body = await parse(c, askBody);
    if (!body) return bad(c);
    try {
      return c.json(await deps.asker.ask(body.question, body.openItemId));
    } catch (e) {
      if (e instanceof AskBusy) return c.json({ error: ASK_SENTENCES.BUSY }, 409);
      throw e;
    }
  });
  app.post("/api/ask/change", async (c) => {
    (c.env as Server<unknown> | undefined)?.timeout(c.req.raw, 30); // the app's answer may take 15 s, past Bun's 10 s idle timeout
    const body = await parse(c, changeBody);
    if (!body) return bad(c);
    try {
      return c.json(await deps.asker.decide(body.id, body.confirm));
    } catch (e) {
      if (e instanceof AskBusy) return c.json({ error: ASK_SENTENCES.BUSY }, 409);
      if (e instanceof ChangeStale) return c.json({ error: CHANGE_SENTENCES.STALE }, 409);
      throw e;
    }
  });
  app.get("/api/ask", (c) => c.json(deps.asker.state()));

  app.post("/api/apps/:id/link", async (c) => {
    const client = deps.apps.find((a) => a.app.id === c.req.param("id"));
    const body = await parse(c, linkBody);
    if (!client || !body) return bad(c);
    const { CODE_REFUSED, DOWN } = appSentences(client.app);
    try {
      const key = await client.link(body.code);
      c.header("Cache-Control", "no-store"); // the answer holds the key
      return c.json({ key });
    } catch (e) {
      // Only the client's fixed sentences reach the owner; any other error says nothing about itself.
      if (!(e instanceof AppError)) return c.json({ error: DOWN }, 502);
      return e.message === CODE_REFUSED ? c.json({ error: CODE_REFUSED }, 400) : c.json({ error: e.message }, 502);
    }
  });

  app.put("/api/calendar", async (c) => {
    const body = await parse(c, calendarBody);
    if (!body) return bad(c);
    db.transaction((tx) => {
      tx.delete(calendar_events).run();
      for (const e of body.events) {
        tx.insert(calendar_events).values({ id: e.id, title: e.title, starts_at: Date.parse(e.startsAt), ends_at: Date.parse(e.endsAt), calendar: e.calendar, all_day: e.allDay ? 1 : 0 }).run();
      }
    });
    markOk(db, "calendar", now());
    view();
    return c.json({ ok: true });
  });

  app.get("/api/events", (c) => {
    // On Bun, c.env is the server. Only this stream may stay quiet; other requests keep the default idle timeout.
    (c.env as Server<unknown> | undefined)?.timeout(c.req.raw, 0);
    return streamSSE(c, async (stream) => {
      const off = deps.events.subscribe((e) => void stream.writeSSE({ event: e.type, data: JSON.stringify(e) }));
      const ping = setInterval(() => void stream.write(": keep-alive\n\n"), 25_000);
      await new Promise<void>((done) => stream.onAbort(done));
      clearInterval(ping);
      off();
    });
  });

  // The one route without the launch token: the provider's redirect lands here. It finishes only a flow that is waiting,
  // reads only state, code and error, and answers fixed text that repeats nothing from the query.
  app.get("/oauth/callback", async (c) => {
    // The token exchange may take up to 15 s, past Bun's 10 s idle timeout: give this request 20 s. Absent in tests.
    (c.env as Server<unknown> | undefined)?.timeout(c.req.raw, 20);
    const page = (text: string, status: 200 | 400) => c.body(text, status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    const [state, code, error] = [c.req.query("state"), c.req.query("code"), c.req.query("error")];
    try {
      if (state && error !== undefined) {
        failFlow(state, now());
        return page(NOT_SIGNED_IN, 200);
      }
      if (state && code) {
        const done = await finishFlow(state, code, { clientSecret: secrets.get("google_client_secret"), fetch: deps.fetch, now: now() });
        return page(done ? SIGNED_IN : NOT_SIGNED_IN, 200);
      }
    } catch {
      /* an unknown, expired or finished flow: refused below */
    }
    return page(NOT_WAITING, 400);
  });

  const root = resolve(deps.uiDir);
  app.get("/*", serveStatic({
    root,
    join,
    isDir: async (path) => (await stat(path).catch(() => undefined))?.isDirectory(),
    getContent: async (path) => {
      // Hono already refuses "..", "%" and backslashes. This check is by path only: a symlink inside uiDir is followed,
      // which is fine because uiDir is our own build output.
      if (path !== root && !path.startsWith(root + sep)) return null;
      try {
        const file = Bun.file(path);
        return (await file.exists()) ? new Response(file) : null;
      } catch {
        return null; // a path Bun cannot open at all, such as one with a NUL in it
      }
    },
  }));

  return app;
}
