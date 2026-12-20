import { and, eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { items } from "../db/schema";
import { markFailed, markOk } from "../health";
import { NotConfigured, TodoHdError } from "./todohd";
import type { TodoClient, TodoTask } from "./types";

const SOURCE = "todohd";
const DAY = 86_400_000;
const FAILED = "Something went wrong while I was reading TodoHD."; // fixed: nothing from an unknown error is kept

/**
 * Reads the open tasks and brings the task items in line, in one transaction. Returns whether any item changed.
 * `now` is read by the caller just before this call, so it is not later than the request: a Done stamped after it
 * happened while the read was running.
 */
export async function syncTasks(db: Db, client: TodoClient, now: Date): Promise<boolean> {
  let open: TodoTask[];
  try {
    open = (await client.fetchTasks(new Date(now.getTime() - DAY))).open;
  } catch (e) {
    if (e instanceof NotConfigured) return false;
    markFailed(db, SOURCE, e instanceof TodoHdError ? e.message : FAILED, now); // the client's messages are fixed sentences
    return false;
  }
  let changed: boolean;
  try {
    changed = apply(db, open, now.getTime());
  } catch {
    // The rollback left every item as it was. Without this the source would keep showing ok and only jobs.last_error would know.
    markFailed(db, SOURCE, FAILED, now);
    return false;
  }
  markOk(db, SOURCE, now);
  return changed;
}

function apply(db: Db, open: TodoTask[], t: number): boolean {
  let changed = false;
  db.transaction((tx) => {
    const known = new Map(tx.select().from(items).where(and(eq(items.source_id, SOURCE), eq(items.kind, "task"))).all().map((i) => [i.id, i]));
    for (const task of open) {
      const id = `task:${task.id}`;
      const item = known.get(id);
      known.delete(id);
      if (!item) {
        tx.insert(items).values({ id, kind: "task", source_id: SOURCE, area: "TodoHD", title: task.content, last_activity_at: t, state: "open", task_json: task }).run();
        changed = true;
        continue;
      }
      // Done before this read began but still open there: a browser tab undid the completion. A Done stamped after
      // the read began is the owner's, made while the answer was on its way: it stands. Later and open stay as they are.
      const reopen = item.state === "done" && (item.state_changed_at ?? 0) <= t;
      const edited = item.title !== task.content || JSON.stringify(item.task_json) !== JSON.stringify(task);
      if (!reopen && !edited) continue;
      tx.update(items).set({ title: task.content, task_json: task, ...(reopen ? { state: "open", state_changed_at: t, later_until: null } : {}) }).where(eq(items.id, id)).run();
      changed = true;
    }
    for (const item of known.values()) {
      if (item.state === "done") continue;
      tx.update(items).set({ state: "done", state_changed_at: t }).where(eq(items.id, item.id)).run();
      changed = true;
    }
  });
  return changed;
}
