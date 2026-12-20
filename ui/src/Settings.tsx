import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "./api";
import { bridge } from "./bridge";
import { Check, Chevron, drafts, Field, NOT_BLANK, SaveForm } from "./Form";
import { ErrorLine, useRequests } from "./ItemRow";
import { LearnedRules } from "./LearnedRules";
import { MailboxForm, useRenewal } from "./MailboxForm";
import { enter } from "./motion";
import { BackLine, clock, dateLine } from "./Panel";
import { APPS, type UiApp } from "./apps";
import type { Mailbox, Settings as Values, ViewDto, Writing } from "./types";

const TIMES = ["morningBrief", "eveningBrief", "interruptFrom", "interruptUntil"] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/; // the core's own rule
const BAD_TIME = "Use 24-hour time, like 07:00.";
const LISTED = "That area is already listed.";
const DAY = 86_400_000;
const NOT_FINISHED = "I will not interrupt you until setup is finished.";
const REMOVE_MAILBOX = "This removes the mailbox and its mail from Vesper. Nothing changes in the mailbox itself.";

const text = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name)).trim();

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-4.5 px-4.5"><h2 className="label">{title}</h2>{children}</section>
);

// A secret goes only to the bridge. It lives in the field, never in state, and the field is emptied once it is saved.
// The AI key and the token are trimmed; the field itself refuses one that is only spaces.
const saveSecret = (key: string) => async (form: HTMLFormElement) => {
  await bridge.saveSecret(key, String(new FormData(form).get("secret")).trim());
  form.reset();
};
const Secret = ({ label }: { label: string }) => <Field label={label} name="secret" type="password" autoComplete="off" required pattern={NOT_BLANK} />;

// A list whose rows each have one Remove button. With `ask`, the first tap asks that sentence and offers Remove and Keep;
// Escape answers Keep and stays here. One removal at a time: an area removal saves the whole list.
// A failed removal shows its sentence under the list.
export function RemovableList<T>({ rows, id, name, cells, below, onRemove, ask }: {
  rows: T[]; id: (row: T) => string; name: (row: T) => string; cells: (row: T) => ReactNode; below?: (row: T) => ReactNode; onRemove: (row: T) => Promise<void>; ask?: string;
}) {
  const question = useId();
  const { busy, error, run } = useRequests();
  const [asking, setAsking] = useState<string | null>(null);
  const [kept, setKept] = useState<string | null>(null); // the row whose Remove takes focus back after Keep
  const keep = () => { setKept(asking); setAsking(null); };
  useEffect(() => {
    if (asking === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation(); // before App's handler, which would leave Settings
      keep();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const remove = async (r: T) => { if (await run("remove", () => onRemove(r))) setAsking(null); }; // the row and its question are gone

  return (
    <>
      <ul>
        {rows.map((r) => (
          <li key={id(r)} className="py-0.5">
            <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
              {cells(r)}
              {asking !== id(r) && (
                <button tabIndex={0} type="button" className="btn ml-auto shrink-0" aria-label={`Remove ${name(r)}`} aria-disabled={busy.has("remove") || undefined}
                  autoFocus={kept === id(r)} onClick={() => (ask ? setAsking(id(r)) : void remove(r))}>Remove</button>
              )}
            </div>
            {asking === id(r) && (
              <>
                <p id={question} className="mt-1">{ask}</p>
                <div className="mt-2 mb-1 flex gap-2">
                  <button tabIndex={0} type="button" className="btn" aria-describedby={question} aria-disabled={busy.has("remove") || undefined}
                    onClick={() => void remove(r)}>Remove</button>
                  <button tabIndex={0} type="button" className="btn" aria-describedby={question} autoFocus onClick={keep}>Keep</button>
                </div>
              </>
            )}
            {below?.(r)}
          </li>
        ))}
      </ul>
      <ErrorLine error={error} />
    </>
  );
}

const MAC = "The Mac's voice";
const VOICE_HINT = "Genesis voices are used while Genesis is running on this Mac. Otherwise Vesper uses the Mac's voice.";
const ANSWERS_HINT = "Only answers to questions you asked by voice. Escape or Control-Option-Space stops Vesper speaking.";
const NOTIFICATIONS_HINT = "Not during a calendar event, while the screen is locked, or while another app is using the microphone.";
const YOUR_VOICE_HINT = "Only a registered voice can wake Vesper. The recording is used once to make a voice print, then deleted. The print stays on this Mac.";
const WAKE_HINT = "Vesper listens on this Mac's microphone, so the orange microphone dot stays on. Not during calls. On battery, she stops after 30 minutes away.";
const SENTENCES = [
  "Hey Vesper, what is on my calendar this afternoon?",
  "Remind me to call the plumber about the kitchen tap.",
  "The early train leaves at seven, so pack the night before.",
  "Hey Vesper, did anyone reply to my message from yesterday?",
  "Six bright orange boxes were stacked beside the window.",
];

// The list of Genesis voices arrives later (up to 2 s). The choice is state, so a late list never moves it, and the saved
// voice and the choice are always options, so neither is lost while the list is empty. "" is the Mac's voice.
function VoiceForm({ values, save }: { values: Values; save: (patch: Partial<Values>) => Promise<void> }) {
  const [voices, setVoices] = useState<{ id: string; name: string }[]>([]);
  const [choice, setChoice] = useState(() => drafts.get("voice") ?? values.voice);
  const voiceId = useId();
  const voiceHint = useId();
  const answersHint = useId();
  const notificationsHint = useId();
  const yourVoice = useId();
  const wakeHint = useId();
  const yourVoiceHint = useId();
  // `voice` is null until the Mac has answered. `step` is the sentence being read, null when not registering; `notice` is
  // a refusal or failure shown under it; `back` is set once registering ends, so focus returns to a button that exists.
  const [voice, setVoice] = useState<{ registered: boolean; problem: string | null } | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [back, setBack] = useState(false);
  const sentence = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    void bridge.voices().then((list) => { if (live.current) setVoices(list); });
    void bridge.voiceStatus().then((v) => { if (live.current) setVoice(v); });
    return () => { live.current = false; };
  }, []);
  // Each sentence is a new element (keyed by step) that takes focus when it records, so VoiceOver reads it; Try again records again.
  useEffect(() => { if (step !== null && recording) sentence.current?.focus(); }, [step, recording]);

  // One sentence after another, each recorded as soon as it shows. A refusal stops on that sentence until the owner says go on.
  const record = async (from: number) => {
    for (let i = from; i < SENTENCES.length; i++) {
      setStep(i); setNotice(null); setRecording(true);
      try { await bridge.recordVoiceSample(i); } catch (e) {
        if (live.current) { setRecording(false); setNotice(messageOf(e)); }
        return;
      }
      if (!live.current) return;
    }
    try {
      await bridge.saveVoice();
      if (!live.current) return;
      setRecording(false); setStep(null); setBack(true);
      setVoice({ registered: true, problem: null });
    } catch (e) {
      if (live.current) { setRecording(false); setNotice(messageOf(e)); }
    }
  };
  const stop = () => { setStep(null); setNotice(null); setBack(true); };
  const remove = async () => {
    setNotice(null);
    try {
      await bridge.removeVoice();
      await save({ listenForWakePhrase: false });
      drafts.delete("listenForWakePhrase");
      setVoice({ registered: false, problem: null });
      setBack(true);
    } catch (e) { setNotice(messageOf(e)); }
  };
  const extra = [values.voice, choice].filter((id, i, all) => id !== "" && !voices.some((v) => v.id === id) && all.indexOf(id) === i);
  const options = [...voices, ...extra.map((id) => ({ id, name: id })), { id: "", name: MAC }];

  return (
    <SaveForm button="Save voice settings" onSave={async (f) => {
      const data = new FormData(f);
      // An unticked box is not in FormData. The wake switch is left as it is until the Mac says a voice is registered.
      await save({
        voice: String(data.get("voice")), speakAnswers: data.has("speakAnswers"), speakNotifications: data.has("speakNotifications"),
        ...(voice?.registered ? { listenForWakePhrase: data.has("listenForWakePhrase") } : {}),
      });
      setVoice(await bridge.voiceStatus()); // the switch just saved may have started or stopped her listening
    }}>
      <label htmlFor={voiceId}>Voice</label>
      <div className="relative">
        <select id={voiceId} name="voice" value={choice} onChange={(e) => setChoice(e.target.value)} aria-describedby={voiceHint} className="field w-full">
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <Chevron />
      </div>
      <p id={voiceHint} className="col-start-2 -mt-1 text-caption text-ink-2">{VOICE_HINT}</p>
      <Check label="Speak answers" name="speakAnswers" defaultChecked={values.speakAnswers} describedBy={answersHint} />
      <p id={answersHint} className="col-start-2 -mt-1 text-caption text-ink-2">{ANSWERS_HINT}</p>
      <Check label="Speak notifications" name="speakNotifications" defaultChecked={values.speakNotifications} describedBy={notificationsHint} />
      <p id={notificationsHint} className="col-start-2 -mt-1 text-caption text-ink-2">{NOTIFICATIONS_HINT}</p>
      <span id={yourVoice}>Your voice</span>
      <div role="group" aria-labelledby={yourVoice} aria-describedby={yourVoiceHint}>
        {voice && step === null && (voice.registered ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>Registered.</span>
            <button tabIndex={0} type="button" className="btn" autoFocus={back} onClick={() => void record(0)}>Record again</button>
            <button tabIndex={0} type="button" className="btn" onClick={() => void remove()}>Remove my voice</button>
          </div>
        ) : (
          <button tabIndex={0} type="button" className="btn" autoFocus={back} onClick={() => void record(0)}>Register my voice</button>
        ))}
        {step !== null && (
          <div key={step} ref={sentence} tabIndex={-1} className="outline-none">
            <p className="text-caption text-ink-2">Sentence {step + 1} of {SENTENCES.length}.</p>
            <p className="font-semibold">{SENTENCES[step]}</p>
          </div>
        )}
        {step !== null && notice !== null && !recording && (
          <div className="mt-2 flex gap-2">
            <button tabIndex={0} type="button" className="btn" onClick={() => void record(step)}>Try again</button>
            <button tabIndex={0} type="button" className="btn" onClick={stop}>Cancel</button>
          </div>
        )}
        {/* Always present, so a screen reader announces each change; no space while empty. */}
        <p role="status" className="mt-2 empty:mt-0">{notice ?? (recording ? "Listening." : null)}</p>
      </div>
      <p id={yourVoiceHint} className="col-start-2 -mt-1 text-caption text-ink-2">{YOUR_VOICE_HINT}</p>
      <Check key={String(voice?.registered)} label={'Listen for "Hey Vesper"'} name="listenForWakePhrase" defaultChecked={voice?.registered === true && (drafts.has("listenForWakePhrase") ? drafts.get("listenForWakePhrase") === "true" : values.listenForWakePhrase)}
        describedBy={wakeHint} disabled={!voice?.registered} />
      <div className="col-start-2 -mt-1">
        <p id={wakeHint} className="text-caption text-ink-2">{WAKE_HINT}</p>
        <p role="status" className="mt-1 empty:mt-0">{voice?.registered ? voice.problem : null}</p>
      </div>
    </SaveForm>
  );
}

// From when the quiet start ends and interruptions may begin.
function finished({ setupCompletedAt, quietStartDays }: Values): string {
  const from = setupCompletedAt! + quietStartDays * DAY;
  return from > Date.now() ? `Setup is finished. I can interrupt you from ${dateLine(new Date(from))}.` : "Setup is finished.";
}

// One of the owner's apps: its address, and a link code that trades for a key the bridge keeps.
// Field names carry the app, because unsaved text is kept by field name and one app's must not show in another's.
function AppLinkSection({ app, values, save }: { app: UiApp; values: Values; save: (patch: Partial<Values>) => Promise<void> }) {
  const hint = useId();
  const code = `${app.id}Code`;
  // The key lives only in this call: it goes to the bridge, never into state, the page or a sentence.
  // The app gives a key once, so one the bridge refuses needs a new code.
  const link = async (form: HTMLFormElement) => {
    const { key } = await api.linkApp(app.id, text(form, code));
    try { await bridge.saveSecret(app.id, key); } catch { return `${app.name} gave me a key, but I could not save it. Get a new code in ${app.home} and link again.`; }
    form.reset();
  };
  return (
    <Section title={app.name}>
      <SaveForm button="Save address" onSave={(f) => save({ [app.urlSetting]: text(f, app.urlSetting) })}>
        <Field label="Address" name={app.urlSetting} type="url" defaultValue={values[app.urlSetting]} />
      </SaveForm>
      <SaveForm button={`Link ${app.name}`} done="Linked." onSave={link}>
        <Field label="Link code" name={code} inputMode="numeric" pattern={String.raw`\d{6}`} autoComplete="off" required aria-describedby={hint} />
        <p id={hint} className="col-start-2 -mt-1 text-caption text-ink-2">In {app.home}, open Settings, then Link Vesper, and type the code here.</p>
      </SaveForm>
    </Section>
  );
}

// One mailbox's style note and the owner's own rules. The field is named by mailbox, so unsaved rules never show under another.
function Writer({ w }: { w: Writing }) {
  const title = useId();
  const field = useId();
  const hint = useId();
  const name = `rules:${w.mailboxId}`;
  return (
    <div role="group" aria-labelledby={title} className="mt-3.5 [h2+&]:mt-2">
      <h3 id={title} className="font-semibold">{w.label}</h3>
      {w.note && <p className="mt-1 whitespace-pre-line">{w.note}</p>}
      {w.noteAt && <p className="text-caption text-ink-2">Written {dateLine(new Date(w.noteAt))}</p>}
      {!w.enoughMail && <p className="mt-1">Not enough sent mail to learn from yet.</p>}
      <SaveForm button="Save rules" onSave={(f) => api.saveRules(w.mailboxId, String(new FormData(f).get(name)))}>
        <label htmlFor={field} className="col-span-2">Your own rules for this mailbox</label>
        <textarea id={field} name={name} rows={4} defaultValue={w.rules} aria-describedby={hint} className="field col-span-2 h-auto w-full resize-y py-1.5" />
        <p id={hint} className="col-span-2 -mt-1 text-caption text-ink-2">I never change these, and they win over my note.</p>
      </SaveForm>
    </div>
  );
}

// The TodoHD line, from the view's sources: no entry means it has not been read yet.
const todohdStatus = (sources: ViewDto["sources"]) => {
  const s = sources.find((x) => x.id === "todohd");
  if (s?.failing) return "Not connected. The last read failed.";
  return s?.lastOkAt ? `Connected. Last read at ${clock(new Date(s.lastOkAt))}.` : "Not read yet. Vesper reads TodoHD every 5 minutes."; // an entry never read counts as none
};

// `sources` comes from the app's one view subscription, so the line follows the view.
export function Settings({ onBack, sources = [] }: { onBack: () => void; sources?: ViewDto["sources"] }) {
  const [values, setValues] = useState<Values | null>(null);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState<Writing[]>([]);
  const [writingError, setWritingError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const renewal = useRenewal();
  const setup = useRequests();

  useEffect(() => {
    let live = true;
    Promise.all([api.settings(), api.mailboxes()]).then(
      ([s, m]) => { if (live) { setValues(s); setMailboxes(m); } },
      (e: unknown) => { if (live) setError(messageOf(e)); },
    );
    return () => { live = false; };
  }, []);
  useEffect(() => {
    let live = true;
    api.writing().then((w) => { if (live) setWriting(w); }, (e: unknown) => { if (live) setWritingError(messageOf(e)); });
    return () => { live = false; };
  }, []);
  const loaded = values !== null;
  useEffect(() => { if (loaded && body.current) enter(body.current); }, [loaded]);

  const save = async (patch: Partial<Values>) => { setValues(await api.saveSettings(patch)); };

  // The secret goes first: if the Keychain refuses, the mailbox stays and nothing has changed.
  const removeMailbox = async (m: Mailbox) => {
    await bridge.deleteSecret(`mail:${m.id}`);
    await api.removeMailbox(m.id);
    setMailboxes((all) => all.filter((x) => x.id !== m.id));
  };
  const saveTimes = async (form: HTMLFormElement) => {
    const times = Object.fromEntries(TIMES.map((k) => [k, text(form, k)]));
    if (!Object.values(times).every((t) => HHMM.test(t))) return BAD_TIME;
    await save({ ...times, interruptsPerDay: Number(text(form, "interruptsPerDay")) });
  };

  return (
    <>
      <BackLine onBack={onBack} />
      <h1 className="mt-2 px-4.5 text-title font-semibold">Settings</h1>
      {error && <p className="mt-2 px-4.5">{error}</p>}
      {values && (
        <div ref={body} className="pb-2">
          <Section title="AI key">
            <SaveForm button="Save key" onSave={saveSecret("anthropic")}><Secret label="Key" /></SaveForm>
            <SaveForm button="Save cap" onSave={(f) => save({ spendCapZar: Number(text(f, "cap")) })}>
              <Field label="Monthly AI spend cap" name="cap" type="number" min={0} step={1} required defaultValue={values.spendCapZar} unit="rand" className="w-24" />
            </SaveForm>
          </Section>

          <Section title="Mailboxes">
            {/* The address has the first line to itself; its two buttons sit on the line under it, under the address. */}
            <RemovableList rows={mailboxes} id={(m) => m.id} name={(m) => m.address} onRemove={removeMailbox} ask={REMOVE_MAILBOX} below={renewal.below} cells={(m) => (
              <><span className="w-[70px] shrink-0 font-semibold">{m.area}</span><span className="min-w-0 basis-[calc(100%-78px)] truncate">{m.address}</span>{renewal.button(m)}</>
            )} />
            <MailboxForm settings={values} saveSettings={save} onAdded={(m) => {
              setMailboxes((all) => [...all, m]);
              // The core has added a new area to Areas; this shows it without reading the settings again.
              setValues((v) => (v && m.area && !v.areas.includes(m.area) ? { ...v, areas: [...v.areas, m.area] } : v));
            }} />
          </Section>

          <Section title="Areas">
            <RemovableList rows={values.areas} id={(a) => a} name={(a) => a} cells={(a) => <span>{a}</span>}
              onRemove={(a) => save({ areas: values.areas.filter((x) => x !== a) })} />
            <SaveForm button="Add area" onSave={async (f) => {
              const area = text(f, "newArea");
              if (values.areas.includes(area)) return LISTED;
              await save({ areas: [...values.areas, area] });
              f.reset();
            }}>
              <Field label="New area" name="newArea" required pattern={NOT_BLANK} />
            </SaveForm>
          </Section>

          <Section title="What matters now">
            <SaveForm button="Save" onSave={(f) => save({ priorities: String(new FormData(f).get("priorities")) })}>
              <textarea aria-label="What matters now" name="priorities" rows={6} defaultValue={values.priorities}
                className="field col-span-2 h-auto w-full resize-y py-1.5" />
            </SaveForm>
          </Section>

          <LearnedRules />

          <Section title="How you write">
            <ErrorLine error={writingError} />
            {writing.map((w) => <Writer key={w.mailboxId} w={w} />)}
          </Section>

          <Section title="Times">
            <SaveForm button="Save times" onSave={saveTimes}>
              <Field label="Morning brief" name="morningBrief" defaultValue={values.morningBrief} required className="w-16" />
              <Field label="Evening brief" name="eveningBrief" defaultValue={values.eveningBrief} required className="w-16" />
              <span>Interruptions allowed</span>
              <div className="flex items-baseline gap-2">
                <input aria-label="Interruptions allowed from" name="interruptFrom" defaultValue={values.interruptFrom} required className="field w-16" />
                <span className="text-ink-2">to</span>
                <input aria-label="Interruptions allowed until" name="interruptUntil" defaultValue={values.interruptUntil} required className="field w-16" />
              </div>
              <Field label="Interruptions per day" name="interruptsPerDay" type="number" min={0} step={1} required defaultValue={values.interruptsPerDay} className="w-16" />
            </SaveForm>
          </Section>

          <Section title="TodoHD">
            <SaveForm button="Save address" onSave={(f) => save({ todohdUrl: text(f, "url") })}>
              <Field label="Address" name="url" type="url" defaultValue={values.todohdUrl} />
            </SaveForm>
            <SaveForm button="Save token" onSave={saveSecret("todohd")}><Secret label="Token" /></SaveForm>
            <p className="mt-2 text-ink-2">{todohdStatus(sources)}</p>
          </Section>

          {APPS.map((app) => <AppLinkSection key={app.id} app={app} values={values} save={save} />)}

          <Section title="Voice"><VoiceForm values={values} save={save} /></Section>

          <Section title="Setup">
            {values.setupCompletedAt === null ? (
              <>
                <p className="mt-2">{NOT_FINISHED}</p>
                <button tabIndex={0} type="button" className="btn mt-2" aria-disabled={setup.busy.has("finish") || undefined}
                  onClick={() => void setup.run("finish", async () => { setValues(await api.completeSetup()); })}>Finish setup</button>
                <ErrorLine error={setup.error} />
              </>
            ) : (
              <p className="mt-2">{finished(values)}</p>
            )}
          </Section>
        </div>
      )}
    </>
  );
}
