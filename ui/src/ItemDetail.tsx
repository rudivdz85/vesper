import { useEffect, useRef, useState, type ReactNode } from "react";
import { actionsFor } from "./actions";
import { askPlaceholder } from "./apps";
import { api, messageOf, type Action } from "./api";
import { bridge } from "./bridge";
import { AskBox, spokenText, useTypeToAsk } from "./Ask";
import { Actions, ErrorLine } from "./ItemRow";
import { enter, exit } from "./motion";
import { BackLine, dateLine } from "./Panel";
import type { DraftDto, ItemDetail as Detail } from "./types";
import { setAsker, useVoiceInBox } from "./voice";

const UNSORTED = "I could not sort this with confidence.";

const GAP = "Fill in the parts in square brackets before you send.";
const OLDER = "This draft answers an earlier message in this conversation.";

// The reply draft under the messages. It enters on its own when it arrives after the screen opened, and again when its text changes.
function DraftSection({ draft, late, status, children }: { draft: DraftDto; late: boolean; status: string | null; children?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const text = "sentence" in draft ? draft.sentence : draft.body;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (ref.current && (shown.current === null ? late : shown.current !== text)) enter(ref.current);
    shown.current = text;
  }, [text]);
  return (
    <section ref={ref} className="mt-3.5 border-t border-hair px-4.5 pt-3">
      <h2 className="label">Draft</h2>
      {"sentence" in draft ? <p className="text-ink-2">{draft.sentence}</p> : (
        <>
          <p className="whitespace-pre-wrap break-words">{draft.body}</p>
          {draft.older && <p className="mt-2 text-ink-2">{OLDER}</p>}
          {/\[[^\]\n]+\]/.test(draft.body) && <p className="mt-2 text-ink-2">{GAP}</p>}
          {/* Always present, so VoiceOver announces what fills it; no space while empty. */}
          <p role="status" className="mt-2 empty:mt-0">{status}</p>
        </>
      )}
      {children}
    </section>
  );
}

// An opened mail or task. Mail text is rendered as plain text, never as HTML.
export function ItemDetail({ detail, onBack, onChanged }: { detail: Detail; onBack: () => void; onChanged: () => void | Promise<void> }) {
  const root = useRef<HTMLDivElement>(null);
  const { item, messages, draft } = detail;
  const waiting = !!draft && "body" in draft && !draft.inDrafts;
  const hadDraft = useRef(draft !== null); // a draft already there enters with the screen
  const last = messages.at(-1);
  const mailLink = item.kind === "mail" && last ? "message:" + encodeURIComponent("<" + last.messageId + ">") : null;

  const live = useRef(false);
  const opened = useRef(false); // an action row that mounts after this (Put in Drafts done, a draft arrived) leaves focus where it is
  useEffect(() => {
    live.current = true;
    opened.current = true;
    if (root.current) enter(root.current);
    return () => { live.current = false; };
  }, []);

  // A late answer must not move the user off a screen they have since opened.
  const leave = async () => {
    if (!live.current || !root.current) return;
    await exit(root.current);
    if (live.current) onBack();
  };

  // The draft's one status line: the answer to the last change, else where the draft went.
  const [answer, setAnswer] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const voice = useVoiceInBox(input);
  useTypeToAsk(input);

  // Asking from the mail: a change to this draft stays here, any other answer (and any waiting change, whose card is there) is read on the ask screen.
  const ask = async (question: string, spoken = false) => {
    setError(null);
    setAnswer(null);
    setPending(true);
    try {
      const turn = await api.ask(question, item.id);
      if (spoken) bridge.speak(spokenText(turn));
      if (turn.drafted.includes(item.id) && turn.change?.state !== "waiting") {
        await onChanged();
        if (!live.current) return;
        setAnswer(turn.answer);
        if (input.current?.value.trim() === question) input.current.value = "";
      } else if (live.current) {
        window.location.hash = "#/ask"; // the ask screen reads the turn from the core
      }
    } catch (e) {
      if (spoken) bridge.speak(messageOf(e));
      if (live.current) setError(messageOf(e));
    }
    if (live.current) setPending(false);
  };
  const askNow = useRef(ask);
  askNow.current = ask;
  useEffect(() => {
    if (item.kind !== "mail") return;
    setAsker((q) => void askNow.current(q, true));
    return () => setAsker(null);
  }, [item.kind]);

  // Put in Drafts changes the mail, not the screen: reload it and stay.
  const onActed = (action: Action) => {
    if (action !== "put_in_drafts") return leave();
    setAnswer(null);
    return onChanged();
  };
  const actions = <Actions item={item} actions={actionsFor(item, "detail", waiting)} autoFocus={!opened.current} onActed={onActed} />;

  return (
    <div ref={root}>
      <BackLine onBack={onBack} />
      <section className="mt-2 px-4.5">
        <p className="label">{item.area}</p>
        <h1 className="text-headline font-semibold text-balance">{item.title}</h1>
        {item.line && <p className="mt-0.5 text-ink-2">{item.line}</p>}
        {detail.nextStep && <p className="mt-0.5">{detail.nextStep}</p>}
        {item.unsorted && <p className="mt-0.5 text-ink-2">{UNSORTED}</p>}
        {!waiting && actions}
        {mailLink && (
          <button tabIndex={0} type="button" className="mt-3 block font-medium underline underline-offset-2"
            onClick={() => bridge.openExternal(mailLink)}>Open in mail app</button>
        )}
      </section>
      {messages.map((m) => (
        <article key={m.messageId} className="mt-3.5 border-t border-hair px-4.5 pt-3">
          <p><span className="font-semibold">{m.from}</span> <span className="text-ink-2">{dateLine(new Date(m.receivedAt))}</span></p>
          <p className="mt-0.5 whitespace-pre-wrap break-words">{m.text}</p>
        </article>
      ))}
      {draft && (
        <DraftSection draft={draft} late={!hadDraft.current} status={answer ?? ("body" in draft && draft.inDrafts ? "In Drafts. Send it from your mail app." : null)}>{waiting && actions}</DraftSection>
      )}
      {item.kind === "mail" && (
        <div className="mt-3.5 px-4.5">
          <AskBox placeholder={draft && "body" in draft ? "Ask, or say how to change this draft" : askPlaceholder()}
            onAsk={(q) => void ask(q)} inert={pending} readOnly={voice.listening} inputRef={input} />
          <p role="status" className="mt-1 empty:mt-0">{pending ? "Looking it up." : voice.listening ? "Listening." : voice.sentence}</p>
          <ErrorLine error={error} />
        </div>
      )}
    </div>
  );
}
