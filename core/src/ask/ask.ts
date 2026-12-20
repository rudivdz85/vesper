import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { AppError, AppNotLinked, appSentences, type AppClient, type PreparedChange } from "../apps/client";
import type { Db } from "../db/open";
import { items, messages as mailMessages } from "../db/schema";
import type { DraftResult } from "../drafts/draft";
import type { Events } from "../events";
import { maskMail } from "../mask";
import type { AskToolDef, Model } from "../model/types";
import { dto, type ItemDto } from "../rank";
import { decision } from "./confirm-words";
import { localIso, localTools, type LocalToolName } from "./local-tools";
import { maskJson } from "./mask-json";

export type AskSource = "mail" | "calendar" | "tasks" | string; // string: an app id
export type ChangeState = "waiting" | "done" | "failed" | "left" | "replaced";
export interface AskChange { id: string; app: string; sentence: string; action: string; state: ChangeState }
export interface AskTurn { question: string; answer: string; sources: AskSource[]; items: ItemDto[]; drafted: string[]; failed?: true; change?: AskChange }
export class AskBusy extends Error {}
export class ChangeStale extends Error {}
export interface Asker {
  ask(question: string, openItemId?: string): Promise<AskTurn>;
  /** The button: confirm or leave the waiting change. Throws ChangeStale for any id but the waiting one. */
  decide(id: string, confirm: boolean): Promise<AskTurn>;
  state(): { turns: AskTurn[]; pending: string | null };
}

export const CHANGE_SENTENCES = {
  LEFT: "I left it. Nothing was changed.",
  STALE: "That change is no longer waiting. Ask again.",
  ONE_AT_A_TIME: "Only one change can wait at a time.",
};

export const ASK_SENTENCES = {
  NO_KEY: "I have no AI key. Add one in Settings.",
  CAP: "I have reached this month's AI spend limit, so I cannot answer until next month.",
  MODEL_FAILED: "I could not get an answer. Ask again in a minute.",
  REFUSED: "I cannot answer that.",
  TIMEOUT: "I could not get an answer in time. Ask again.",
  TOO_MANY: "That needed too many lookups. Ask it in a narrower way.",
  BUSY: "I am still answering the last question.",
};

const PREPARED_NOTE = "Nothing is done until the owner confirms.";
const ROUNDS = 8, DRAFTS_PER_QUESTION = 3, CUT = 20_000, ITEMS = 3, NEW_AFTER = 15 * 60_000, TIMEOUT_MS = 60_000;
const DRAFT_TOOL: AskToolDef = {
  name: "draft_reply",
  description: "Write or change the reply draft for one mail conversation, by an itemId from search_mail or read_mail, or the open mail. It saves the draft in Vesper for the owner to read, sends nothing and changes no mailbox. It returns the draft. Give instructions to change the draft or steer it.",
  input_schema: {
    type: "object",
    properties: { itemId: { type: "string", description: "The itemId of a mail conversation" }, instructions: { type: "string", maxLength: 2000, description: "What the reply should say, or how to change the current draft" } },
    required: ["itemId"], additionalProperties: false,
  },
};
const DraftInput = z.strictObject({ itemId: z.string().min(1), instructions: z.string().max(2000).optional() });
const GROUP: Record<LocalToolName, AskSource> = { search_mail: "mail", read_mail: "mail", calendar: "calendar", tasks: "tasks" };

/** A question that ends without an answer; the message is the sentence to give instead. */
class Stop extends Error {}
type ToolUse = { type: "tool_use"; id: string; name: string; input: unknown };

/** The change an app prepared, held in memory only: its checked input is sent back on a yes and goes nowhere else. */
interface Waiting extends PreparedChange { id: string; client: AppClient; tool: string }
const copy = (t: AskTurn): AskTurn => ({ ...t, ...(t.change && { change: { ...t.change } }) });

const cut = (s: string) => (s.length > CUT ? `${s.slice(0, CUT)}[cut: the result was too long]` : s);
const parse = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
const isErrorObject = (v: unknown) => typeof v === "object" && v !== null && "error" in v;
// The ids in a search_mail or read_mail result.
const mailIds = (v: { itemId?: unknown; conversations?: { itemId?: unknown }[] }) =>
  [v.itemId, ...(v.conversations ?? []).map((c) => c.itemId)].filter((id): id is string => typeof id === "string");

const sentence = (r: { reason: string; detail?: string }) =>
  r.reason === "spend_cap" ? ASK_SENTENCES.CAP
  : r.reason === "refused" ? ASK_SENTENCES.REFUSED
  : r.reason === "error" && r.detail === "no_key" ? ASK_SENTENCES.NO_KEY
  : ASK_SENTENCES.MODEL_FAILED;

export function createAsker(deps: { db: Db; model: Model; apps: AppClient[]; events: Events; draft: (itemId: string, instructions?: string) => Promise<DraftResult>; now: () => Date; timeoutMs?: number }): Asker {
  const { db, model, apps, events } = deps;
  const order: AskSource[] = ["mail", "calendar", "tasks", ...apps.map((c) => c.app.id)];
  const local = localTools(db, deps.now);
  const localDefs: AskToolDef[] = local.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  // One conversation. Opus 5.5 ties its thinking to an unchanged prefix, so within one the tool list is fixed and
  // earlier messages are never edited. A failed question ends it.
  let messages: unknown[] = [], turns: AskTurn[] = [], tools: AskToolDef[] | undefined, seen = new Set<string>();
  const missing = new Set<string>(); // apps whose listing failed for this conversation
  let waiting: Waiting | undefined; // the one change waiting for the owner
  let prepared: Waiting | undefined; // the running question's change, kept only if the question succeeds
  let carry = ""; // what happened to the last change, for the next question's note
  const fresh = () => { messages = []; turns = []; tools = undefined; seen = new Set(); waiting = undefined; prepared = undefined; carry = ""; };
  const mark = (w: Waiting | undefined, state: ChangeState) => { const c = w && turns.find((t) => t.change?.id === w.id)?.change; if (c) c.state = state; };
  let lastAskedAt: number | undefined, pending: string | null = null;
  let current: object | null = null; // the running question; a loop that is no longer current must not write
  let calls = 0; // model calls made for the running question
  let drafted: string[] = []; // mail items drafted for the running question
  let draftCalls = 0; // drafts tried for the running question: a burst cannot overshoot the spend cap
  const drafting = new Set<string>(); // items whose draft is being written now: two calls for one item would race

  // Saves the draft inside Vesper only; the conversation must have seen the mail, or the owner has it open.
  async function draftReply(input: unknown): Promise<{ itemId: string; draft: string } | { error: string }> {
    const v = DraftInput.safeParse(input);
    if (!v.success) return { error: "Give an itemId, and instructions of at most 2000 characters." };
    const { itemId, instructions } = v.data;
    const mail = seen.has(itemId) && db.select({ id: items.id }).from(items).where(and(eq(items.id, itemId), eq(items.kind, "mail"))).get();
    if (!mail) return { error: "That mail has not been read in this conversation. Search for it first." };
    if (drafting.has(itemId)) return { error: "That mail is already being drafted." };
    if (draftCalls >= DRAFTS_PER_QUESTION) return { error: "I can write at most three drafts for one question." };
    draftCalls++;
    drafting.add(itemId);
    try {
      const r = await deps.draft(itemId, instructions);
      return r.ok ? { itemId, draft: r.body } : { error: r.sentence };
    } finally { drafting.delete(itemId); }
  }

  const toolResult = (id: string, raw: string, failed: boolean) => ({ type: "tool_result", tool_use_id: id, content: cut(maskJson(raw)), ...(failed && { is_error: true }) });

  async function runTool(b: ToolUse, offered: AskToolDef[]) {
    const tool = local.find((t) => t.name === b.name);
    let raw: string, failed = false, draft: string | undefined, appId = "", change: Waiting | undefined;
    if (tool) raw = tool.run(b.input);
    else if (b.name === DRAFT_TOOL.name) {
      const out = await draftReply(b.input);
      raw = JSON.stringify(out);
      failed = "error" in out;
      if (!failed) draft = (out as { itemId: string }).itemId;
    } else if (offered.some((t) => t.name === b.name)) {
      const client = apps.find((c) => b.name.startsWith(`${c.app.id}_`))!; // an offered name always carries an app's prefix
      appId = client.app.id;
      try {
        const tool = b.name.slice(appId.length + 1), r = await client.runTool(tool, b.input);
        if ("content" in r) raw = r.content;
        else {
          change = { ...r.change, id: crypto.randomUUID(), client, tool };
          raw = JSON.stringify({ prepared: r.change.sentence, note: PREPARED_NOTE }); // never the input
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const s = appSentences(client.app);
        raw = e instanceof AppNotLinked ? s.NOT_LINKED : s.DOWN;
        failed = true;
      }
    } else { raw = JSON.stringify({ error: `No tool called ${b.name}.` }); failed = true; }
    const value = parse(raw);
    const source = failed || isErrorObject(value) ? undefined : tool ? GROUP[tool.name] : draft ? "mail" : appId;
    return {
      source, draft, change, ids: source === "mail" ? mailIds(value as object) : [],
      // Masked whole, then cut: a cut first would break the JSON (so ids get masked) and could split a number past its mask.
      block: toolResult(b.id, raw, failed),
    };
  }

  async function answer(q: string, openItemId: string | undefined, now: Date, check: () => void): Promise<Omit<AskTurn, "question" | "failed">> {
    let note = "";
    // A conversation missing an app lists only that app again each question: once it answers, a new conversation starts,
    // since the tools never change within one. An app already offered is not asked again, so its flake cannot reach the note.
    if (!tools || missing.size) {
      const listed = await Promise.all(apps.map(async (c) => {
        if (tools && !missing.has(c.app.id)) return { id: c.app.id, defs: tools.filter((t) => t.name.startsWith(`${c.app.id}_`)) };
        try { return { id: c.app.id, defs: (await c.listTools()).map((t) => ({ ...t, name: `${c.app.id}_${t.name}` })) }; }
        catch (e) { if (!(e instanceof AppError)) throw e; return { id: c.app.id, defs: undefined, note: e.message }; }
      }));
      check();
      note = listed.flatMap((l) => l.note ?? []).join(" ");
      if (tools && listed.some((l) => l.defs && missing.has(l.id))) fresh();
      if (!tools) {
        tools = [...localDefs, DRAFT_TOOL, ...listed.flatMap((l) => l.defs ?? [])];
        missing.clear();
        for (const l of listed) if (!l.defs) missing.add(l.id);
      }
    }
    const offered = tools;
    // The open mail is named only when it is a mail item that exists; its subject is masked like any mail text.
    const open = openItemId ? db.select().from(items).where(and(eq(items.id, openItemId), eq(items.kind, "mail"))).get() : undefined;
    if (open) {
      seen.add(open.id);
      const text = db.select({ text: mailMessages.text }).from(mailMessages).where(eq(mailMessages.item_id, open.id)).orderBy(desc(mailMessages.received_at), desc(mailMessages.id)).get()?.text;
      note += `${note ? " " : ""}The owner has this mail open: itemId ${open.id}, subject ${JSON.stringify(maskMail(open.title, text ?? "")[0])}.`;
    }
    if (carry) { note = `${carry}${note ? ` ${note}` : ""}`; carry = ""; }
    // The time and any note ride in the question's own message, so the system text and tools stay byte-identical.
    messages.push({ role: "user", content: [
      { type: "text", text: `Now: ${localIso(now.getTime())}, Africa/Johannesburg.${note ? ` ${note}` : ""}` },
      { type: "text", text: maskJson(q) },
    ] });
    const used = new Set<AskSource>();
    for (let round = 1; ; round++) {
      calls++;
      const r = await model.askStep({ tools: offered, messages: [...messages] });
      check();
      if (!r.ok) throw new Stop(sentence(r));
      messages.push({ role: "assistant", content: r.value.content }); // unchanged, thinking blocks included
      if (r.value.stop === "end_turn") {
        // The drafted mail comes first: its row does not depend on the brain listing it, and the cap cannot push it out.
        const rows = [...new Set([...drafted, ...r.value.answer.mailItemIds])].filter((id) => seen.has(id))
          .flatMap((id) => db.select().from(items).where(and(eq(items.id, id), eq(items.kind, "mail"))).all());
        return { answer: r.value.answer.answer, sources: order.filter((s) => used.has(s)), items: rows.slice(0, ITEMS).map(dto), drafted: [...drafted] };
      }
      if (round === ROUNDS) throw new Stop(ASK_SENTENCES.TOO_MANY); // the last round's tools would never be read
      const uses = r.value.content.filter((b): b is ToolUse => (b as { type?: string })?.type === "tool_use");
      const done = await Promise.all(uses.map((b) => runTool(b, offered)));
      check();
      for (const d of done) {
        if (d.change && prepared) { // only one change waits: the model is told, the app's change is dropped
          d.block = toolResult(d.block.tool_use_id, JSON.stringify({ error: CHANGE_SENTENCES.ONE_AT_A_TIME }), true);
          d.source = undefined;
        } else if (d.change) prepared = d.change;
        if (d.source) used.add(d.source); if (d.draft && !drafted.includes(d.draft)) drafted.push(d.draft); for (const id of d.ids) seen.add(id);
      }
      messages.push({ role: "user", content: done.map((d) => d.block) });
    }
  }

  // The owner's own yes or no, by button or by words. Only here is an app sent a confirm, and the stored input is all it gets.
  async function settle(w: Waiting, yes: boolean, question: string): Promise<AskTurn> {
    pending = question;
    waiting = prepared = undefined; // before the call: nothing can confirm it a second time
    const app = w.client.app;
    let text = CHANGE_SENTENCES.LEFT, state: ChangeState = "left", failed = false, answered = false, said: string | undefined;
    if (yes) {
      try {
        const r = await w.client.confirm(w.tool, w.input);
        [text, state, failed, answered] = "done" in r ? [r.done, "done", false, true] : [r.refused, "failed", true, true];
        said = `${app.name} said: ${maskJson(text)}`;
      } catch (e) {
        if (!(e instanceof AppError)) console.error(`vesper-core: confirm failed: ${e instanceof Error ? e.name : "error"}`);
        // Anything but a fixed sentence from the client still leaves it unknown whether the change was done.
        text = e instanceof AppError ? e.message : appSentences(app).UNKNOWN_DONE;
        [state, failed, said] = ["failed", true, text];
      }
    }
    mark(w, state);
    carry = yes ? `The owner confirmed the prepared change. ${said}` : "The owner left the prepared change.";
    const turn: AskTurn = { question, answer: text, sources: answered ? [app.id] : [], items: [], drafted: [], ...(failed && { failed: true as const }) };
    turns.push(turn);
    pending = null;
    events.emit({ type: "ask" });
    return copy(turn);
  }

  return {
    async decide(id, yes) {
      if (pending !== null) throw new AskBusy(ASK_SENTENCES.BUSY);
      const now = deps.now();
      if (lastAskedAt !== undefined && now.getTime() - lastAskedAt >= NEW_AFTER) fresh();
      if (!waiting || waiting.id !== id) throw new ChangeStale(CHANGE_SENTENCES.STALE);
      lastAskedAt = now.getTime();
      return settle(waiting, yes, yes ? waiting.action : "Not now");
    },
    async ask(q, openItemId) {
      if (pending !== null) throw new AskBusy(ASK_SENTENCES.BUSY);
      const now = deps.now();
      if (lastAskedAt === undefined || now.getTime() - lastAskedAt >= NEW_AFTER) fresh();
      lastAskedAt = now.getTime();
      // Words count only for the change the newest turn carries: a yes said after anything else is a question.
      const said = waiting && turns.at(-1)?.change?.id === waiting.id ? decision(q, waiting.action) : null;
      if (waiting && said) return settle(waiting, said === "yes", q);
      pending = q;
      prepared = undefined;
      calls = 0;
      draftCalls = 0;
      drafted = [];
      const started = performance.now();
      const me = {};
      current = me;
      // A model call cannot be cancelled: after a timeout its late result must not reach the conversation.
      const check = () => { if (current !== me) throw new Stop(ASK_SENTENCES.TIMEOUT); };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let turn: AskTurn;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => { current = null; reject(new Stop(ASK_SENTENCES.TIMEOUT)); }, deps.timeoutMs ?? TIMEOUT_MS);
        });
        turn = { question: q, ...(await Promise.race([answer(q, openItemId, now, check), timeout])) };
        const kept = prepared as Waiting | undefined; // set by answer(); the cast undoes the narrowing from the reset above
        if (kept) { // the new change replaces the waiting one
          mark(waiting, "replaced");
          waiting = kept;
          turn.change = { id: kept.id, app: kept.client.app.id, sentence: kept.sentence, action: kept.action, state: "waiting" };
        }
      } catch (e) {
        if (!(e instanceof Stop)) console.error(`vesper-core: ask failed: ${e instanceof Error ? e.name : "error"}`); // never the message: it can carry mail text
        // The next question starts a new conversation, so a failure that repeats (a history too long) cannot trap the owner.
        lastAskedAt = undefined;
        mark(waiting, "replaced"); // its conversation ends with the failed question
        waiting = undefined;
        turn = { question: q, answer: e instanceof Stop ? e.message : ASK_SENTENCES.MODEL_FAILED, sources: [], items: [], drafted: [], failed: true };
      } finally {
        clearTimeout(timer);
        current = null;
        pending = null;
      }
      // Numbers only, never the question or the answer.
      console.log(`vesper-core: ask ${turn.failed ? "failed" : "answered"} in ${Math.round(performance.now() - started)} ms after ${calls} model call${calls === 1 ? "" : "s"}`);
      turns.push(turn);
      events.emit({ type: "ask" });
      if (drafted.length) events.emit({ type: "view" }); // rows show "Draft ready" without waiting for the next fetch
      return copy(turn);
    },
    // A change waits only as long as its conversation: past the reset the owner is no longer offered it.
    state: () => {
      const old = lastAskedAt !== undefined && deps.now().getTime() - lastAskedAt >= NEW_AFTER;
      return { turns: turns.map((t) => { const c = copy(t); if (old && c.change?.state === "waiting") c.change.state = "replaced"; return c; }), pending };
    },
  };
}
