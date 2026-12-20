import { useEffect, useRef, useState, type Ref, type RefObject } from "react";
import { api, messageOf } from "./api";
import { APPS } from "./apps";
import { bridge } from "./bridge";
import { NOT_BLANK } from "./Form";
import { ErrorLine, ItemRow } from "./ItemRow";
import { enter } from "./motion";
import { BackLine } from "./Panel";
import type { AskChange, AskSource, AskTurn } from "./types";
import { clearSentence, setAsker, useVoice, useVoiceInBox } from "./voice";

let queued: { question: string; spoken: boolean } | null = null;

// The ask screen takes the question when it opens. `spoken` marks a question that was said, so its answer is read out.
export function startQuestion(question: string, spoken = false): void {
  queued = { question, spoken };
  window.location.hash = "#/ask";
}
export function takeQueued(): { question: string; spoken: boolean } | null {
  const q = queued;
  queued = null;
  return q;
}

export const CONFIRM_HINT = "Say yes to do it, or no to leave it.";

// What a spoken question reads out: the answer, and for a waiting change its sentence and the hint, as they show.
export const spokenText = (t: AskTurn): string => t.change?.state === "waiting" ? `${t.answer} ${t.change.sentence} ${CONFIRM_HINT}` : t.answer;

// One field, no label and no button: Return asks. `inert` (a question is running) ignores the submit and looks the same.
export function AskBox({ placeholder, onAsk, inert, readOnly, inputRef }: { placeholder: string; onAsk: (q: string) => void; inert?: boolean; readOnly?: boolean; inputRef?: Ref<HTMLInputElement> }) {
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const q = new FormData(e.currentTarget).get("question")?.toString().trim();
      if (!inert && q) onAsk(q);
    }}>
      <input ref={inputRef} name="question" className="field w-full" placeholder={placeholder} aria-label={placeholder} aria-disabled={inert || undefined}
        autoComplete="off" readOnly={readOnly} onInput={clearSentence} required pattern={NOT_BLANK} maxLength={2000} />
    </form>
  );
}

// Type-to-ask: a printable key pressed anywhere but in a field starts the question in the screen's box.
export function useTypeToAsk(input: RefObject<HTMLInputElement | null>): void {
  const listening = useRef(false); // read by the key handler below, which is set up once
  listening.current = useVoice().listening;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || e.key === " " || t?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      const box = input.current;
      if (!box || listening.current) return; // the box shows the heard words and is read-only
      e.preventDefault();
      box.value += e.key;
      clearSentence(); // a programmatic write fires no input event
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

const SOURCE: Record<AskSource, string> = { mail: "your mail", calendar: "your calendar", tasks: "TodoHD", ...Object.fromEntries(APPS.map((a) => [a.id, a.name])) };

// "From your mail, your calendar and Truth"; the core sends the sources in this order.
export function sourceLine(sources: AskSource[]): string | null {
  const names = sources.map((s) => SOURCE[s] ?? s);
  const last = names.pop();
  return last === undefined ? null : `From ${names.length ? `${names.join(", ")} and ` : ""}${last}`;
}

// The questions and answers so far, and the follow-up box. The core's own list is the only truth: every ask and ask event reloads it.
export function AskScreen({ onBack }: { onBack: () => void }) {
  const [turns, setTurns] = useState<AskTurn[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(false);
  const started = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const voice = useVoiceInBox(input);
  const tail = useRef<HTMLElement>(null); // the newest block: the pending question or the last turn
  const fresh = useRef<HTMLDivElement>(null); // the last turn's answer

  const sent = useRef(0); // loads started
  const applied = useRef(0); // the newest load whose answer was used
  const load = async () => {
    const n = ++sent.current;
    try {
      const s = await api.askState();
      if (!alive.current || n < applied.current) return; // an older answer never undoes a newer one
      applied.current = n;
      setTurns(s.turns);
      setPending(s.pending);
    } catch (e) {
      if (!alive.current || n < applied.current) return;
      applied.current = n;
      setError(messageOf(e));
      setPending(null);
    }
  };
  const decide = async (c: AskChange, confirm: boolean) => {
    if (pending !== null) return; // the core is busy meanwhile and would answer 409
    setError(null);
    setPending(confirm ? c.action : "Not now"); // as a question does, and as the core holds it; the reload clears it
    try {
      await api.decide(c.id, confirm);
    } catch (e) {
      if (alive.current) setError(messageOf(e)); // a 409 sentence; the reload below shows what the core holds now
    }
    await load(); // the pending effect below gives focus back to the box
  };
  const ask = async (question: string, spoken = false) => {
    setError(null);
    setPending(question);
    try {
      const turn = await api.ask(question);
      if (spoken) bridge.speak(spokenText(turn)); // not tied to `alive`: the owner hears it after the screen closes
      if (input.current?.value.trim() === question) input.current.value = ""; // text typed while it ran is the next question
    } catch (e) {
      if (spoken) bridge.speak(messageOf(e));
      if (alive.current) setError(messageOf(e)); // a 409 or the network sentence; the typed text stays for another try
    }
    await load();
  };

  useEffect(() => {
    alive.current = true;
    // Subscribe before the first load, so an event in between is not lost. "view" is what the stream sends after a reconnect.
    const stop = api.events((name) => { if (name === "ask" || name === "view") void load(); });
    if (!started.current) { // React's second effect run in development must not load over the pending question
      started.current = true;
      const queued = takeQueued();
      if (queued) void ask(queued.question, queued.spoken); // ends with a load
      else void load();
    }
    setAsker((q) => void ask(q, true));
    return () => { alive.current = false; stop(); setAsker(null); };
  }, []);

  // The newest turn arriving animates and scrolls in; the first load never does.
  const last = turns?.at(-1);
  const key = turns && `${turns.length}\n${last?.question}\n${last?.answer}`;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    if (seen.current !== null && seen.current !== key) {
      if (fresh.current) enter(fresh.current);
      tail.current?.scrollIntoView({ behavior: "auto", block: "start" });
    }
    seen.current = key;
  }, [key]);

  const was = useRef<string | null>(null);
  useEffect(() => {
    if (pending) tail.current?.scrollIntoView({ behavior: "auto", block: "start" });
    else if (was.current && (!document.activeElement || document.activeElement === document.body)) input.current?.focus({ preventScroll: true }); // the answer arrived; its start stays in view; focus the owner moved is left alone
    was.current = pending;
  }, [pending]);

  return (
    <>
      <BackLine onBack={onBack} />
      {turns?.map((t, i) => {
        const newest = i === turns.length - 1 && pending === null;
        const source = sourceLine(t.sources);
        return (
          <section key={i} ref={newest ? tail : undefined} className="mt-3.5 px-4.5 break-words">
            <p className="text-ink-2">{t.question}</p>
            <div ref={newest ? fresh : undefined}>
              <p className={t.failed ? "mt-1" : "mt-1 text-body-lg"}>{t.answer}</p>
              {t.change && (
                <>
                  <p className="mt-2 font-semibold">{t.change.sentence}</p>
                  {newest && t.change.state === "waiting" && <p className="mt-1 text-caption text-ink-2">{CONFIRM_HINT}</p>}
                  {t.change.state === "waiting" && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {[{ label: t.change.action, confirm: true }, { label: "Not now", confirm: false }].map((b) => (
                        <button key={b.label} tabIndex={0} type="button" className={`${b.confirm ? "btn-default" : "btn"} h-auto min-h-7 max-w-full py-1`} aria-disabled={pending !== null || undefined}
                          onClick={() => void decide(t.change!, b.confirm)}>{b.label}</button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {source && <p className="mt-1 text-caption text-ink-2">{source}</p>}
              {t.items.length > 0 && <ul className="mt-1">{t.items.map((item) => <ItemRow key={item.id} item={item} />)}</ul>}
            </div>
          </section>
        );
      })}
      {/* Always present, so a screen reader announces "Looking it up." when it appears; no space while empty. */}
      <section ref={pending !== null ? tail : undefined} className={pending !== null ? "mt-3.5 px-4.5 break-words" : "px-4.5"}>
        {pending !== null && <p className="text-ink-2">{pending}</p>}
        <p role="status" className="mt-1 empty:mt-0">{pending !== null && "Looking it up."}</p>
      </section>
      <div className="mt-3.5 px-4.5">
        <AskBox placeholder="Ask a follow-up" onAsk={(q) => void ask(q)} inert={pending !== null} readOnly={voice.listening} inputRef={input} />
        <p role="status" className="mt-1 empty:mt-0">{voice.listening ? "Listening." : voice.sentence}</p>
        <ErrorLine error={error} />
      </div>
    </>
  );
}
