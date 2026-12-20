import { useEffect, useRef, useState } from "react";
import { actionsFor } from "./actions";
import { api, messageOf } from "./api";
import { ErrorLine, ItemRow, useRequests } from "./ItemRow";
import { enter } from "./motion";
import { BackLine } from "./Panel";
import type { ItemDto } from "./types";

const TITLE = { handled: "Handled", can_wait: "Can wait" } as const;

// Handled or Can wait as a plain list. Loaded once when opened, so a row acted on stays put with its follow-up.
export function BucketList({ name, onBack }: { name: "handled" | "can_wait"; onBack: () => void }) {
  const [items, setItems] = useState<ItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  const older = useRef(0); // older handled items received so far: the next page's offset
  const [more, setMore] = useState(name === "handled"); // Handled holds the last day; older ones come on request
  const { busy, error: olderError, run } = useRequests();
  const showOlder = () => run("older", async () => {
    const page = await api.olderHandled(older.current);
    older.current += page.items.length;
    // An item can pass the day's edge between two answers; it stays where it was first shown.
    setItems((shown) => [...(shown ?? []), ...page.items.filter((i) => !shown?.some((s) => s.id === i.id))]);
    setMore(page.more);
  });

  useEffect(() => {
    let live = true;
    api.bucket(name).then(
      (i) => { if (live) setItems(i); },
      (e: unknown) => { if (live) setError(messageOf(e)); },
    );
    return () => { live = false; };
  }, [name]);
  const loaded = items !== null;
  useEffect(() => { if (loaded && list.current) enter(list.current); }, [loaded]);

  return (
    <>
      <BackLine onBack={onBack} />
      <section ref={list} className="mt-2 px-4.5">
        <h1 className="label">{TITLE[name]}{items && ` · ${items.length}`}</h1>
        {error && <p>{error}</p>}
        {/* The row itself is Open, the default; the other actions sit beside it. */}
        <ul>{items?.map((i) => <ItemRow key={i.id} item={i} actions={actionsFor(i, "bucket").filter((a) => a !== "open")} />)}</ul>
        {items && more && (
          <button tabIndex={0} type="button" className="btn mt-2" aria-disabled={busy.has("older") || undefined} onClick={() => void showOlder()}>Show older</button>
        )}
        <ErrorLine error={olderError} />
      </section>
    </>
  );
}
