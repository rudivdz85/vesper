import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { items, sources } from "../db/schema";
import { testDb } from "../db/testing";
import { buildView } from "../rank";
import { syncTasks } from "./sync";
import { createTodoHdClient, NotConfigured } from "./todohd";
import type { TodoClient, TodoTask } from "./types";

const NOW = new Date(2026, 11, 14, 10, 0);
const LATER = new Date(2026, 11, 14, 10, 5);
const mk = (id: string, patch: Partial<TodoTask> = {}): TodoTask => ({
  id, content: `Task ${id}`, project: "Home", priority: 4, due: null, deadline: null, duration: null, blocked: false, snoozedUntil: null, ...patch,
});
function client(state: { open: TodoTask[]; fail?: unknown; since?: Date[] }): TodoClient {
  return {
    async fetchTasks(since) {
      state.since?.push(since);
      if (state.fail) throw state.fail;
      return { open: state.open, completed: [] };
    },
    addTask: async () => ({ id: "x" }),
    completeTask: async () => "ok",
  };
}
const row = (db: Db, id: string) => db.select().from(items).where(eq(items.id, id)).get()!;
const source = (db: Db) => db.select().from(sources).where(eq(sources.id, "todohd")).get();

test("tasks become items, and finished tasks leave", async () => {
  const db = testDb();
  const state = { open: [mk("a"), mk("b", { priority: 1, due: { date: "2026-12-14", time: "09:00" } })] };
  expect(await syncTasks(db, client(state), NOW)).toBe(true);
  expect(db.select().from(items).all().map((i) => i.id).sort()).toEqual(["task:a", "task:b"]);
  expect(row(db, "task:b")).toMatchObject({
    kind: "task", source_id: "todohd", area: "TodoHD", title: "Task b", state: "open", pre_existing: 0,
    from_name: null, from_address: null, last_activity_at: NOW.getTime(), task_json: state.open[1],
  });
  expect(source(db)).toMatchObject({ label: "TodoHD", last_ok_at: NOW.getTime(), failing_since: null, last_error: null });

  state.open = [mk("a")];
  expect(await syncTasks(db, client(state), LATER)).toBe(true);
  expect(row(db, "task:a").state).toBe("open");
  expect(row(db, "task:b")).toMatchObject({ state: "done", state_changed_at: LATER.getTime() });
});

test("a read that changes nothing reports no change and keeps the item as it was", async () => {
  const db = testDb();
  const state = { open: [mk("a")] };
  await syncTasks(db, client(state), NOW);
  expect(await syncTasks(db, client(state), LATER)).toBe(false);
  expect(row(db, "task:a")).toMatchObject({ last_activity_at: NOW.getTime(), state_changed_at: null });
  expect(source(db)!.last_ok_at).toBe(LATER.getTime());
});

test("a changed task updates its title and task_json and keeps its state", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a"), mk("b")] }), NOW);
  const later = new Date(2026, 11, 15, 8, 0).getTime();
  db.update(items).set({ state: "later", state_changed_at: 5, later_until: later, seen_at: 7 }).where(eq(items.id, "task:a")).run();
  const renamed = mk("a", { content: "Task a, renamed", priority: 1 });
  expect(await syncTasks(db, client({ open: [renamed, mk("b")] }), LATER)).toBe(true);
  expect(row(db, "task:a")).toMatchObject({ title: "Task a, renamed", task_json: renamed, state: "later", state_changed_at: 5, later_until: later, seen_at: 7 });
});

test("an item set to later stays later across a read", async () => {
  const db = testDb();
  const state = { open: [mk("a")] };
  await syncTasks(db, client(state), NOW);
  db.update(items).set({ state: "later", state_changed_at: 5, later_until: 999 }).where(eq(items.id, "task:a")).run();
  expect(await syncTasks(db, client(state), LATER)).toBe(false);
  expect(row(db, "task:a")).toMatchObject({ state: "later", state_changed_at: 5, later_until: 999 });
});

test("a locally done item whose task is still open reopens", async () => {
  const db = testDb();
  const state = { open: [mk("a")] };
  await syncTasks(db, client(state), NOW);
  db.update(items).set({ state: "done", state_changed_at: 5 }).where(eq(items.id, "task:a")).run();
  expect(await syncTasks(db, client(state), LATER)).toBe(true);
  expect(row(db, "task:a")).toMatchObject({ state: "open", state_changed_at: LATER.getTime(), later_until: null });
});

test("a read already running does not reopen a task the owner marks done while it waits", async () => {
  const db = testDb();
  const state = { open: [mk("a")] };
  await syncTasks(db, client(state), NOW);
  const slow: TodoClient = {
    ...client(state),
    async fetchTasks() {
      // The owner taps Done after the request left, before the answer arrives.
      db.update(items).set({ state: "done", state_changed_at: NOW.getTime() + 1000 }).where(eq(items.id, "task:a")).run();
      return { open: [mk("a")], completed: [] };
    },
  };
  expect(await syncTasks(db, slow, NOW)).toBe(false);
  expect(row(db, "task:a")).toMatchObject({ state: "done", state_changed_at: NOW.getTime() + 1000 });
  expect(await syncTasks(db, client({ open: [] }), LATER)).toBe(false); // the next read, with the task gone, leaves it done
  expect(row(db, "task:a").state).toBe("done");
});

test("an item whose task is gone becomes done, also from later; a done item is left alone", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a"), mk("b"), mk("c")] }), NOW);
  db.update(items).set({ state: "later", later_until: 999 }).where(eq(items.id, "task:b")).run();
  db.update(items).set({ state: "done", state_changed_at: 5 }).where(eq(items.id, "task:c")).run();
  await syncTasks(db, client({ open: [] }), LATER);
  expect(row(db, "task:a")).toMatchObject({ state: "done", state_changed_at: LATER.getTime() });
  expect(row(db, "task:b")).toMatchObject({ state: "done", state_changed_at: LATER.getTime() });
  expect(row(db, "task:c")).toMatchObject({ state: "done", state_changed_at: 5 });
});

test("mail items are never touched", async () => {
  const db = testDb();
  db.insert(items).values({ id: "mail:x:1", kind: "mail", source_id: "mail:x", title: "Hi", last_activity_at: 1, state: "open" }).run();
  await syncTasks(db, client({ open: [] }), NOW);
  expect(row(db, "mail:x:1").state).toBe("open");
});

test("the list is asked for tasks changed since 24 hours before now", async () => {
  const since: Date[] = [];
  await syncTasks(testDb(), client({ open: [], since }), NOW);
  expect(since).toEqual([new Date(NOW.getTime() - 24 * 3_600_000)]);
});

test("a failure marks the source and keeps the items", async () => {
  const db = testDb();
  const state: { open: TodoTask[]; fail?: unknown } = { open: [mk("a"), mk("b")] };
  await syncTasks(db, client(state), NOW);
  state.fail = new Error("connect failed with tok-secret-9f3");
  expect(await syncTasks(db, client(state), LATER)).toBe(false);
  expect(db.select().from(items).all().map((i) => [i.id, i.state])).toEqual([["task:a", "open"], ["task:b", "open"]]);
  expect(source(db)).toMatchObject({ last_ok_at: NOW.getTime(), failing_since: LATER.getTime(), last_error: "Something went wrong while I was reading TodoHD." }); // never the error's own text
});

test("a malformed answer from the real client marks the source failed and keeps the items", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a")] }), NOW);
  const bad = createTodoHdClient({
    baseUrl: () => "https://todo.example.test", token: () => "tok",
    fetch: (async () => new Response(JSON.stringify({ open: [{ id: 1 }], completed: [] }))) as unknown as typeof fetch,
  });
  await syncTasks(db, bad, LATER);
  expect(row(db, "task:a").state).toBe("open");
  expect(source(db)).toMatchObject({ failing_since: LATER.getTime(), last_error: "TodoHD sent an answer I could not read." }); // the client's own fixed sentence is the reason
});

test("not configured means silent", async () => {
  const db = testDb();
  let calls = 0;
  const unset = createTodoHdClient({ baseUrl: () => "", token: () => undefined, fetch: (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch });
  expect(await syncTasks(db, unset, NOW)).toBe(false);
  expect(await syncTasks(db, client({ open: [], fail: new NotConfigured() }), NOW)).toBe(false);
  expect(calls).toBe(0);
  expect(db.select().from(sources).all()).toEqual([]);
  expect(db.select().from(items).all()).toEqual([]);
});

test("a task item is ranked and shown the way rank.ts expects", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a", { content: "Pay the rent", project: "Home", due: { date: "2026-12-14", time: "17:00" } }), mk("b", { content: "Someday idea" })] }), NOW);
  const view = buildView(db, NOW);
  expect(view.first).toMatchObject({ id: "task:a", kind: "task", area: "TodoHD", title: "Pay the rent", line: "Home · 2026-12-14 17:00", from: null, unsorted: false });
  expect(view.needsYou).toEqual([]);
  expect(view.canWaitCount).toBe(0);
  expect(view.sources).toEqual([expect.objectContaining({ id: "todohd", label: "TodoHD", failing: false })]);
});

test("an answer that lists the same id twice marks the source failed and changes no item", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a")] }), NOW);
  const twice = createTodoHdClient({
    baseUrl: () => "https://todo.example.test", token: () => "tok",
    fetch: (async () => new Response(JSON.stringify({ open: [mk("a", { content: "Renamed" }), mk("a")], completed: [] }))) as unknown as typeof fetch,
  });
  expect(await syncTasks(db, twice, LATER)).toBe(false);
  expect(row(db, "task:a")).toMatchObject({ title: "Task a", state: "open" });
  expect(source(db)).toMatchObject({ failing_since: LATER.getTime(), last_error: "TodoHD sent an answer I could not read." });
});

test("a transaction that fails rolls back, marks the source failed and reports no change", async () => {
  const db = testDb();
  await syncTasks(db, client({ open: [mk("a")] }), NOW);
  // A client that skips the shape check: the second insert of the same id throws inside the transaction.
  expect(await syncTasks(db, client({ open: [mk("b"), mk("b"), mk("a", { content: "Renamed" })] }), LATER)).toBe(false);
  expect(db.select().from(items).all().map((i) => [i.id, i.title, i.state])).toEqual([["task:a", "Task a", "open"]]);
  expect(source(db)).toMatchObject({ last_ok_at: NOW.getTime(), failing_since: LATER.getTime(), last_error: "Something went wrong while I was reading TodoHD." });
});
