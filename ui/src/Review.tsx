import { useId, useState, type Ref } from "react";
import { api } from "./api";
import { useRequests } from "./ItemRow";
import { exit } from "./motion";
import type { ReviewDto } from "./types";

const SAID = { yes: "Added. You can remove it in Settings.", no: "I will not suggest it again." } as const;

// The weekly review after Needs you. Yes and No are never filled: the one default stays with First.
// Mounted with or without a review, so the sentence after the last answer outlives the section the reload removes.
export function Review({ review, ref }: { review: ReviewDto | null; ref?: Ref<HTMLElement> }) {
  const { busy, error, run } = useRequests();
  const [said, setSaid] = useState<string | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<number>>(new Set()); // inert until the reload takes it away
  const ids = useId();

  const answer = async (id: number, choice: "yes" | "no", li: HTMLElement) => {
    if (answered.has(id)) return;
    const ok = await run(String(id), async () => {
      const res = await api.answerRule(id, choice);
      if ("error" in res) return res.error;
    });
    if (!ok) return;
    setAnswered((a) => new Set(a).add(id));
    setSaid(SAID[choice]);
    // The answered button is about to go: keep the keyboard on the next open Yes, else the one before.
    const open = review!.suggestions.map((x) => x.id).filter((x) => x !== id && !answered.has(x));
    const next = open.find((x) => x > id) ?? open.at(-1);
    document.getElementById(`${ids}-${next}`)?.closest("li")?.querySelector("button")?.focus({ preventScroll: true });
    await exit(li);
  };

  return (
    <>
      {review && (
        <section ref={ref} className="mt-3.5 px-4.5">
          <h2 className="label">What I learned this week</h2>
          {review.lines.map((l, i) => <p key={i}>{l}</p>)}
          <ul>
            {review.suggestions.map((s) => {
              const q = `${ids}-${s.id}`;
              const inert = answered.has(s.id) || busy.has(String(s.id)) || undefined;
              const button = (choice: "yes" | "no", label: string) => (
                <button tabIndex={0} type="button" className="btn" aria-describedby={q} aria-disabled={inert}
                  onClick={(e) => void answer(s.id, choice, e.currentTarget.closest("li")!)}>{label}</button>
              );
              return (
                <li key={s.id} className="mt-2">
                  <p id={q} className="font-semibold">{s.question}</p>
                  <p className="mt-0.5 text-ink-2">{s.evidence}</p>
                  <div className="mt-3 flex gap-2">{button("yes", "Yes")}{button("no", "No")}</div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <p role="status" className="mt-2 px-4.5 empty:mt-0">{error ?? said}</p>
    </>
  );
}
