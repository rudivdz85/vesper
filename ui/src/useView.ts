import { useEffect, useState } from "react";
import { api } from "./api";
import type { ViewDto } from "./types";

export function useView(): { view: ViewDto | null; error: string | null } {
  const [view, setView] = useState<ViewDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let latest = 0;
    // Only the newest load may apply its result, so a slow older one cannot overwrite it.
    const load = () => {
      const seq = ++latest;
      const current = () => live && seq === latest;
      return api.view().then(
        (v) => { if (current()) { setView(v); setError(null); } },
        (e: unknown) => { if (current()) setError(e instanceof Error ? e.message : "Something went wrong. Try again."); }, // the last good view stays
      );
    };
    void load();
    const stop = api.events((name) => { if (name !== "ask") void load(); }) // a finished question changes nothing in the view;
    // The core sends no event as the clock moves on, so a panel shown again (after the Mac slept, say) reads the view anew.
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; stop(); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  return { view, error };
}
