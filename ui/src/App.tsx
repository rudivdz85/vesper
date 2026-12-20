import { useEffect, useRef, useState } from "react";
import { api, messageOf } from "./api";
import { bridge } from "./bridge";
import { BucketList } from "./BucketList";
import { AskScreen } from "./Ask";
import { ItemDetail } from "./ItemDetail";
import { BackLine, Panel } from "./Panel";
import { Settings } from "./Settings";
import type { ItemDetail as Detail, ViewDto } from "./types";
import { useView } from "./useView";

const isItem = (hash: string) => hash.startsWith("#/item/");
// A malformed hash such as "#/item/%E0%A4%A" opens nothing.
const itemId = (hash: string): string | undefined => {
  const raw = /^#\/item\/(.+)$/.exec(hash)?.[1];
  try { return raw === undefined ? undefined : decodeURIComponent(raw); } catch { return undefined; }
};

function OpenedItem({ id, view, onBack }: { id: string; view: ViewDto | null; onBack: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null); // shown only while no mail is, so a failed later reload keeps the shown one
  const live = useRef(false);
  const sent = useRef(0); // loads started
  const applied = useRef(0); // the newest load whose answer was used: an older answer never brings back a replaced draft
  const reload = () => {
    const n = ++sent.current;
    return api.item(id).then((d) => { if (live.current && n > applied.current) { applied.current = n; setDetail(d); } });
  };
  const load = () => void reload().catch((e: unknown) => { if (live.current) setError(messageOf(e)); });
  useEffect(() => {
    live.current = true;
    load();
    return () => { live.current = false; };
  }, [id]);
  // Each view the panel reads after an event reloads the mail too, so a draft written meanwhile shows before Put in Drafts can add it.
  const seen = useRef(view);
  useEffect(() => {
    if (seen.current !== null && seen.current !== view) load();
    seen.current = view;
  }, [view]);
  if (detail) return <ItemDetail detail={detail} onBack={onBack} onChanged={reload} />;
  return (
    <>
      <BackLine onBack={onBack} />
      {error && <p className="mt-2 px-4.5">{error}</p>}
    </>
  );
}

// Screens live in the location hash: #/item/<id> (the Mac app opens this from a notification), #/bucket/<name>, #/settings and #/ask.
export function App() {
  const { view, error } = useView();
  const [hash, setHash] = useState(() => window.location.hash);
  const from = useRef(""); // where an opened item goes back to

  useEffect(() => {
    let last = window.location.hash;
    const onHash = () => {
      const next = window.location.hash;
      if (isItem(next) && !isItem(last)) from.current = last;
      last = next;
      setHash(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const item = itemId(hash);
  const bucket = /^#\/bucket\/(handled|can_wait)$/.exec(hash)?.[1] as "handled" | "can_wait" | undefined;
  const settings = hash === "#/settings";
  const ask = hash === "#/ask";
  const onPanel = !item && !bucket && !settings && !ask;

  const back = () => { window.location.hash = item ? from.current : ""; };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat) return; // a held key goes back once and never then closes
      if (onPanel) bridge.closePanel();
      else back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onPanel]); // back changes only with item
  return (
    <main className="min-h-screen w-screen pt-3.5 pb-3">
      {item ? <OpenedItem key={item} id={item} view={view} onBack={back} />
        : bucket ? <BucketList key={bucket} name={bucket} onBack={back} />
        : settings ? <Settings onBack={back} sources={view?.sources} />
        : ask ? <AskScreen onBack={back} />
        : <Panel view={view} error={error} />}
    </main>
  );
}
