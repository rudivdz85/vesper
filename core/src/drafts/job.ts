import { eq, inArray } from "drizzle-orm";
import { items, drafts } from "../db/schema";
import { buildView } from "../rank";
import { overCap } from "../model/spend";
import { answeredMessage, writeDraft, type DraftDeps } from "./draft";
import { mailboxReady, notesDue, writeNote } from "./notes";

// Drafts for open needs-reply mail in First and Needs you, one at a time. Returns how many were written.
export async function draftWaiting(deps: DraftDeps, now: Date): Promise<number> {
  const { db } = deps;
  const view = buildView(db, now);
  const ids = [...(view.first ? [view.first.id] : []), ...view.needsYou.map((i) => i.id)];
  const rows = ids.length ? db.select().from(items).where(inArray(items.id, ids)).all() : [];
  let written = 0;
  for (const id of ids) {
    const item = rows.find((r) => r.id === id);
    if (item?.kind !== "mail" || item.sort_kind !== "needs_reply" || item.state !== "open") continue;
    const answered = answeredMessage(db, id);
    if (!answered || !mailboxReady(db, answered.mailbox_id)) continue;
    const row = db.select().from(drafts).where(eq(drafts.item_id, id)).get();
    if (row?.answers_message_id === answered.message_id) {
      if (row.body !== null || row.failure === "refused" || (row.failure === "failed" && row.tries >= 2)) continue;
      if (row.failure === "spend_cap" && overCap(db, now)) continue;
    }
    const result = await writeDraft(deps, id);
    if (result.ok) written++;
    else if (result.noKey) break;
  }
  return written;
}

export async function draftsRun(deps: DraftDeps, now: Date): Promise<number> {
  for (const id of notesDue(deps.db, now)) await writeNote(deps, id);
  return draftWaiting(deps, now);
}
