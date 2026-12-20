import type { Action } from "./api";
import type { ItemDto } from "./types";

// Default first. The core refuses add_task, not_needed and needed on a task.
export function actionsFor(item: ItemDto, surface: "row" | "detail" | "bucket", draftWaiting = false): Action[] {
  const mail = item.kind === "mail";
  if (surface === "row") return mail ? ["open", "done", "later", "not_needed"] : ["open", "done", "later"]; // the owner's fourth row action, 2026-12-17
  if (surface === "detail" && draftWaiting) return ["put_in_drafts", "done", "later", "not_needed"];
  if (surface === "detail") return mail ? ["done", "later", "add_task", "not_needed"] : ["done", "later"];
  return mail ? ["open", "needed"] : ["open"];
}
