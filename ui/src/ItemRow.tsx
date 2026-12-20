import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf, type Action } from "./api";
import { bridge } from "./bridge";
import type { ItemDto } from "./types";

const LABEL: Record<Action, string> = {
  open: "Open", done: "Done", later: "Later", add_task: "Add to TodoHD", not_needed: "Ignore", needed: "This needed me", put_in_drafts: "Put in Drafts",
};
// One follow-up after a correction, in place of the actions, so an item never shows more actions than it started with.
const FOLLOW_UP = {
  not_needed: { label: "Never interrupt for this sender", rule: "never_interrupt" },
  needed: { label: "Always show this sender", rule: "always_show" },
} as const;
export const itemHash = (id: string) => `#/item/${encodeURIComponent(id)}`;

// Open is never posted to the core: a mail opens here, a task in TodoHD (or here when no TodoHD address is saved).
export async function openItem(item: ItemDto): Promise<void> {
  const url = item.kind === "task" ? (await api.settings()).todohdUrl : "";
  if (url) bridge.openExternal(url);
  else window.location.hash = itemHash(item.id);
}

// Runs one request per control at a time and keeps its error sentence.
export function useRequests() {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, work: () => Promise<string | void>): Promise<boolean> => {
    if (busy.has(key)) return false;
    setBusy((b) => new Set(b).add(key));
    setError(null);
    let failure: string | void;
    try {
      failure = await work();
    } catch (e) {
      failure = messageOf(e);
    }
    setBusy((b) => { const n = new Set(b); n.delete(key); return n; });
    if (failure) setError(failure);
    return !failure;
  };
  return { busy, error, run };
}

export const ErrorLine = ({ error }: { error: string | null }) => (error ? <p className="mt-2">{error}</p> : null);

export function Actions({ item, actions, onActed, plain = false, autoFocus = false, oneTap = false }: {
  item: ItemDto;
  actions: Action[];
  onActed?: (action: Action) => void | Promise<void>;
  plain?: boolean; // no default among these buttons (a bucket row, whose default is the row itself)
  autoFocus?: boolean; // read once, as the row mounts: the first button, and any follow-up, takes focus
  oneTap?: boolean; // the First and Needs you rows: Ignore has no sender follow-up
}) {
  const { busy, error, run } = useRequests();
  const [phase, setPhase] = useState<"actions" | "not_needed" | "needed" | "settled">("actions");
  const [focusFirst] = useState(autoFocus);
  const firstButton = useRef<HTMLButtonElement>(null);
  // Without scrolling: Put in Drafts sits under the conversation, and Back and the title must stay in view.
  useEffect(() => { if (focusFirst) firstButton.current?.focus({ preventScroll: true }); }, [focusFirst, phase]);
  const [added, setAdded] = useState(false);
  const [leaving, setLeaving] = useState(false); // an action worked and the item is on its way out

  const leave = async (action: Action) => {
    setLeaving(true);
    await onActed?.(action);
  };

  const act = async (action: Action) => {
    if (leaving) return;
    const ok = await run(action, async () => {
      if (action === "open") return openItem(item);
      const res = action === "put_in_drafts" ? await api.putInDrafts(item.id) : await api.act(item.id, action);
      if ("error" in res) return res.error;
      if (action === "put_in_drafts") await onActed?.(action); // the mail stays open; a failed reload shows in the error line
    });
    if (!ok || action === "open") return;
    if (action === "add_task") return setAdded(true);
    if (action === "put_in_drafts") return;
    if ((action === "not_needed" || action === "needed") && item.fromAddress && !(oneTap && action === "not_needed")) return setPhase(action); // a row leaves at once: the view reload would drop its follow-up
    if (action === "not_needed" || action === "needed") setPhase("settled");
    await leave(action);
  };

  const button = (key: string, label: string, onClick: () => void, first: boolean) => (
    <button key={key} tabIndex={0} type="button" className={first && !plain ? "btn-default" : "btn"} aria-disabled={leaving || busy.has(key) || undefined}
      ref={first ? firstButton : undefined} onClick={onClick}>{label}</button>
  );

  let buttons: ReactNode = null;
  if (phase === "actions") {
    buttons = actions.filter((a) => !(a === "add_task" && added)).map((a, i) => button(a, LABEL[a], () => void act(a), i === 0));
  } else if (phase !== "settled") {
    const { label, rule } = FOLLOW_UP[phase];
    const address = item.fromAddress!;
    const saveRule = async () => {
      if (leaving || !(await run("rule", () => api.senderRule(address, rule)))) return;
      setPhase("settled");
      await leave(phase);
    };
    buttons = button("rule", label, () => void saveRule(), true);
  }
  return (
    <>
      {buttons && <div className={plain ? "flex gap-2" : "mt-3 flex gap-2"}>{buttons}</div>}
      <ErrorLine error={error} />
    </>
  );
}

// Needs you and the lists: area and title in one row button that opens the item, plus any other actions beside it.
export function ItemRow({ item, actions = [] }: { item: ItemDto; actions?: Action[] }) {
  const { error, run } = useRequests();
  return (
    <li data-id={item.id}>
      <div className="flex items-center gap-2">
        <button tabIndex={0} type="button" className="row min-w-0 flex-1 grid-cols-[70px_1fr]" onClick={() => void run("open", () => openItem(item))}>
          <span className="font-semibold">{item.area}</span> <span>{item.title}{item.draftReady && <span className="ml-1.5 text-caption whitespace-nowrap text-ink-2">Draft ready</span>}</span>
        </button>
        {actions.length > 0 && <div className="shrink-0"><Actions item={item} actions={actions} plain oneTap /></div>}
      </div>
      <ErrorLine error={error} />
    </li>
  );
}
