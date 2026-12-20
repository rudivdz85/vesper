import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "./api";
import { bridge } from "./bridge";
import { Chevron, drafts, Field, NOT_BLANK, SaveForm } from "./Form";
import { ErrorLine, useRequests } from "./ItemRow";
import type { Mailbox, NewMailbox, Settings } from "./types";

const HALF_ADDED = "I added the mailbox but could not save its password. Remove it and add it again.";
const HALF_SIGNED_IN = "I added the mailbox but could not save its sign-in. Remove it and add it again.";
const WAITING = "Waiting for you to sign in in your browser.";
const POLL_MS = 2000;

type Kind = Mailbox["kind"];
type SignInKind = Exclude<Kind, "password">;
const CLIENT_ID = { microsoft: "microsoftClientId", google: "googleClientId" } as const;

// A mailbox without its secret could never be read, so it goes again; if that fails too, it stays listed and says so.
async function saveOrRemove(m: Mailbox, secret: string, half: string): Promise<string | void> {
  try {
    await bridge.saveSecret(`mail:${m.id}`, secret);
  } catch (e) {
    if (await api.removeMailbox(m.id).then(() => false, () => true)) return half;
    throw e;
  }
}

// The running sign-in lives here, not in the form: the core hands the refresh token over only once, so the polling must
// run on when Settings closes. A form shown later adopts it and shows how it ended. One runs at a time.
type Running = { result: Promise<string | void>; waiting: boolean; ended: boolean };
let signIn: Running | null = null;
let onScreen: ((m: Mailbox, clear: boolean) => void) | null = null; // the form on screen, told about the new mailbox
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const isWaiting = () => signIn?.waiting ?? false;

// Opens the sign-in in the browser and polls until it ends. The refresh token it returns goes from the core's answer
// straight to the bridge; nothing else ever holds it. A refused sign-in or a failed request throws its sentence.
// Once `live` answers false the attempt was replaced: it stops and answers null.
async function signInToken(kind: SignInKind, address: string, wait: (waiting: boolean) => void, live = () => true): Promise<string | null> {
  const { flowId, url } = await api.startSignIn(kind, address);
  bridge.openExternal(url);
  wait(true);
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!live()) return null;
      const r = await api.signInResult(flowId);
      if (!live()) return null;
      if (r.status === "done") return r.refreshToken;
      if (r.status === "failed") throw new Error(r.error);
    }
  } finally {
    wait(false);
  }
}

function startSignIn(m: NewMailbox & { kind: SignInKind }, before: () => Promise<void>): Promise<string | void> {
  if (signIn) return signIn.result;
  const run = { waiting: false, ended: false } as Running;
  const wait = (waiting: boolean) => { run.waiting = waiting; for (const l of listeners) l(); };
  run.result = (async () => {
    await before();
    const token = (await signInToken(m.kind, m.address, wait))!; // never replaced, so never null
    const added = await api.addMailbox(m);
    const half = await saveOrRemove(added, token, HALF_SIGNED_IN);
    onScreen?.(added, !half);
    return half;
  })().finally(() => {
    run.ended = true;
    if (onScreen) signIn = null; // the form on screen shows the end; otherwise the next one shown does
    wait(false);
  });
  signIn = run;
  return run.result;
}

// Adds a mailbox. The core gives it an id first; its password or refresh token then goes only to the bridge.
export function MailboxForm({ settings, saveSettings, onAdded }: {
  settings: Settings; saveSettings: (patch: Partial<Settings>) => Promise<void>; onAdded: (m: Mailbox) => void;
}) {
  const kindId = useId();
  const areaList = useId();
  const [kind, setKind] = useState(() => (drafts.get("kind") ?? "password") as Kind); // the select itself is restored from drafts
  const select = useRef<HTMLSelectElement>(null);
  const waiting = useSyncExternalStore(subscribe, isWaiting);
  useEffect(() => {
    onScreen = (m, clear) => {
      if (clear && select.current) { select.current.form?.reset(); setKind(select.current.value as Kind); } // a reset spares fields typed since
      onAdded(m);
    };
    if (signIn?.ended) signIn = null; // its end was adopted by this form
    return () => { onScreen = null; };
  });

  const add = async (form: HTMLFormElement) => {
    const f = new FormData(form);
    const text = (name: string) => String(f.get(name)).trim();
    const m = { address: text("address"), label: text("label"), area: text("area") };
    if (kind !== "password") {
      const key = CLIENT_ID[kind];
      const clientId = text(key);
      const secret = kind === "google" ? text("clientSecret") : ""; // empty: the stored one is used
      return startSignIn({ ...m, kind, host: null, port: null }, async () => {
        if (clientId !== settings[key]) await saveSettings({ [key]: clientId });
        if (!secret) return;
        await bridge.saveSecret("google_client_secret", secret);
        const field = form.elements.namedItem("clientSecret") as HTMLInputElement;
        if (field.value.trim() === secret) field.value = ""; // saved: emptied like every secret field, unless retyped since
      });
    }
    const added = await api.addMailbox({ ...m, kind, host: text("host"), port: Number(text("port")) });
    const half = await saveOrRemove(added, String(f.get("password")), HALF_ADDED);
    if (!half) form.reset();
    onAdded(added);
    return half;
  };
  // A kind's own fields; the others' are hidden and disabled, so they neither validate nor send.
  const only = (k: Kind) => ({ className: "contents", hidden: kind !== k, disabled: kind !== k });

  return (
    <SaveForm button="Add mailbox" onSave={add} status={waiting ? WAITING : undefined} adopt={signIn?.result}>
      <label htmlFor={kindId}>Kind</label>
      <div className="relative">
        <select ref={select} id={kindId} name="kind" defaultValue="password" className="field w-full" onChange={(e) => setKind(e.target.value as Kind)}>
          <option value="password">Address and password</option>
          <option value="google">Google sign-in</option>
          <option value="microsoft">Microsoft sign-in</option>
        </select>
        <Chevron />
      </div>
      <Field label="Address" name="address" type="email" required autoComplete="off" />
      <Field label="Label" name="label" required pattern={NOT_BLANK} />
      <Field label="Area" name="area" list={areaList} />
      <datalist id={areaList}>{settings.areas.map((a) => <option key={a} value={a} />)}</datalist>
      <fieldset {...only("password")}>
        <Field label="Server" name="host" required pattern={NOT_BLANK} />
        <p className="col-start-2 -mt-1 text-caption text-ink-2">For Gmail, use an app password and imap.gmail.com.</p>
        <Field label="Port" name="port" type="number" min={1} max={65535} required defaultValue={993} className="w-20" />
        <Field label="Password" name="password" type="password" autoComplete="off" required />
      </fieldset>
      <fieldset {...only("microsoft")}>
        <Field label="Client id" name="microsoftClientId" required pattern={NOT_BLANK} autoComplete="off" defaultValue={settings.microsoftClientId} />
      </fieldset>
      <fieldset {...only("google")}>
        <Field label="Client id" name="googleClientId" required pattern={NOT_BLANK} autoComplete="off" defaultValue={settings.googleClientId} />
        <Field label="Client secret" name="clientSecret" type="password" autoComplete="off" />
      </fieldset>
    </SaveForm>
  );
}

// One action per mailbox row that replaces its password or its sign-in. The mailbox, its id and its mail stay; the new
// secret goes only to the bridge. A sign-in started here runs on if Settings closes, and still saves its token.
export function useRenewal(): { button: (m: Mailbox) => ReactNode; below: (m: Mailbox) => ReactNode } {
  const [open, setOpen] = useState<string | null>(null); // the mailbox whose renewal shows under its row
  const [waiting, setWaiting] = useState(false);
  const [saved, setSaved] = useState(false);
  const { error, run } = useRequests();
  const attempt = useRef(0);
  // A new press replaces an attempt still waiting (a browser tab closed unfinished): the old one stops polling and
  // can store nothing, even if its tab is finished later.
  const signInAgain = (m: Mailbox & { kind: SignInKind }) => {
    const mine = ++attempt.current;
    const live = () => attempt.current === mine;
    setOpen(m.id);
    setSaved(false);
    void run(`sign-in ${mine}`, async () => {
      const token = await signInToken(m.kind, m.address, (w) => { if (live()) setWaiting(w); }, live);
      if (token === null || !live()) return;
      await bridge.saveSecret(`mail:${m.id}`, token);
      if (live()) setSaved(true);
    });
  };
  const button = (m: Mailbox) => {
    const { kind } = m;
    if (kind === "password") {
      return <button tabIndex={0} type="button" className="btn ml-[78px] shrink-0" aria-label={`New password for ${m.address}`} aria-expanded={open === m.id}
        onClick={() => setOpen(open === m.id ? null : m.id)}>New password</button>;
    }
    return <button tabIndex={0} type="button" className="btn ml-[78px] shrink-0" aria-label={`Sign in again to ${m.address}`}
      onClick={() => signInAgain({ ...m, kind })}>Sign in again</button>;
  };
  const below = (m: Mailbox) => {
    if (open !== m.id) return null;
    if (m.kind === "password") {
      return (
        // Sent exactly as typed, like a new mailbox's password, and never empty.
        <SaveForm button="Save password" onSave={async (f) => { await bridge.saveSecret(`mail:${m.id}`, String(new FormData(f).get("password"))); f.reset(); }}>
          <Field label="New password" name="password" type="password" autoComplete="off" required />
        </SaveForm>
      );
    }
    return (
      <>
        <ErrorLine error={error} />
        <p role="status" className="mt-2 empty:mt-0">{waiting ? WAITING : saved ? "Saved." : null}</p>
      </>
    );
  };
  return { button, below };
}
