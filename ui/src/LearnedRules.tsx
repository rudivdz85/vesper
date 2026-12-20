import { useEffect, useState } from "react";
import { api, messageOf } from "./api";
import { ErrorLine } from "./ItemRow";
import { RemovableList, Section } from "./Settings";

type Rule = { id: number; rule: string };

// The accepted rules, loaded here like "How you write". A removed rule leaves the list once the core has dropped it.
export function LearnedRules() {
  const [rules, setRules] = useState<Rule[] | null>(null); // null until loaded, so "None yet" never flashes
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.learnedRules().then((r) => { if (live) setRules(r); }, (e: unknown) => { if (live) setError(messageOf(e)); });
    return () => { live = false; };
  }, []);

  return (
    <Section title="Rules I learned">
      <ErrorLine error={error} />
      {rules?.length === 0 && <p className="mt-2">None yet. I suggest rules with the Sunday evening brief.</p>}
      {rules && <RemovableList rows={rules} id={(r) => String(r.id)} name={(r) => r.rule} cells={(r) => <span className="min-w-0 flex-1">{r.rule}</span>}
        onRemove={async (r) => { await api.removeRule(r.id); setRules((all) => all && all.filter((x) => x.id !== r.id)); }} />}
    </Section>
  );
}
