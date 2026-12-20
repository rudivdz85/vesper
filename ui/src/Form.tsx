import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { ErrorLine, useRequests } from "./ItemRow";

// Text typed into Settings and not yet saved, by field name, so it is still there when Settings opens again.
// Memory only, gone when the app quits. A password field is never kept.
export const drafts = new Map<string, string>();
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const controls = (form: HTMLFormElement) =>
  [...form.elements].filter((e): e is Control => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement);
const kept = (form: HTMLFormElement) => controls(form).filter((f) => f.name && f.type !== "password");
// A box's draft is its checked state, as text.
const isBox = (f: Control): f is HTMLInputElement => f instanceof HTMLInputElement && f.type === "checkbox";
const draftOf = (f: Control) => (isBox(f) ? String(f.checked) : f.value);
// A field edited while a save ran holds what that save did not send: a secret still in its field, or a field still
// holding its draft. A secret emptied again holds nothing.
const unsent = (f: Control) => (f.type === "password" ? f.value !== "" : draftOf(f) === drafts.get(f.name));
const restore = (f: Control) => {
  if (f instanceof HTMLSelectElement) for (const o of f.options) o.selected = o.defaultSelected;
  else if (isBox(f)) f.checked = f.defaultChecked;
  else f.value = f.defaultValue;
};

// A label and its field, as two cells of a form's grid.
export function Field({ label, unit, className = "w-full", ...input }: { label: string; unit?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const field = <input id={id} className={`field ${className}`} {...input} />;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      {unit ? <div className="flex items-baseline gap-2">{field}<span className="text-ink-2">{unit}</span></div> : field}
    </>
  );
}

// A label and a box, in the same two cells; the whole label toggles it. `describedBy` is the id of its hint.
export function Check({ label, name, defaultChecked, describedBy, disabled }: { label: string; name: string; defaultChecked: boolean; describedBy: string; disabled?: boolean }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input id={id} type="checkbox" name={name} defaultChecked={defaultChecked} aria-describedby={describedBy} disabled={disabled} className="check" />
    </>
  );
}

// The Mac's pop-up chevron, drawn over a select: the menu opens over the chosen option.
export const Chevron = () => (
  <svg aria-hidden="true" viewBox="0 0 8 12" className="pointer-events-none absolute top-1/2 right-2 h-3 w-2 -translate-y-1/2 text-ink-2">
    <path d="M1.5 4.5 4 2l2.5 2.5M1.5 7.5 4 10l2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// A field that must not be blank: the browser refuses only spaces, as it refuses an empty required field.
export const NOT_BLANK = String.raw`.*\S.*`;

// One form, one button: inert while its request runs, then `done` ("Saved.") or the failure's sentence under it until the
// form is edited again. onSave may return a sentence to refuse. `status` shows on the status line while it is set. `adopt`
// is a save that started before this form was shown: the form waits on it as if it had started it.
export function SaveForm({ button, onSave, done = "Saved.", status, adopt, children }: {
  button: string; onSave: (form: HTMLFormElement) => Promise<string | void>; done?: string; status?: string; adopt?: Promise<string | void>; children?: ReactNode;
}) {
  const { busy, error, run } = useRequests();
  const [saved, setSaved] = useState(false);
  const [edited, setEdited] = useState(false); // since the last submit: hides its outcome
  const form = useRef<HTMLFormElement>(null);
  const late = useRef<Set<Control> | null>(null); // fields edited while the request runs; null when none runs
  useLayoutEffect(() => {
    for (const f of kept(form.current!)) {
      if (!drafts.has(f.name)) continue;
      if (isBox(f)) f.checked = drafts.get(f.name) === "true";
      else f.value = drafts.get(f.name)!;
    }
  }, []);

  const submit = async (target: HTMLFormElement, work = () => onSave(target)) => {
    if (late.current) return; // a save is running: this submit is refused and changes nothing
    setSaved(false);
    const editing = (late.current = new Set());
    const ok = await run("save", work);
    late.current = null;
    setEdited(false); // only now: an edit made while the request ran must not hide its outcome
    if (!ok) return;
    // What was typed during the request was not saved with it. That stays (a draft stays a draft), and no "Saved."
    const unsaved = [...editing].filter(unsent);
    for (const f of kept(target)) if (!unsaved.includes(f)) drafts.delete(f.name);
    setSaved(unsaved.length === 0);
  };
  useEffect(() => { if (adopt) void submit(form.current!, () => adopt); }, []); // once, when shown
  return (
    <form ref={form} className="mt-3.5 grid [h2+&]:mt-2 grid-cols-[148px_1fr] items-center gap-x-3 gap-y-2"
      onChange={(e) => {
        const f = e.target as EventTarget as Control;
        if (f.name && f.type !== "password") drafts.set(f.name, draftOf(f));
        late.current?.add(f);
        setEdited(true);
      }}
      // A reset during the request (onSave clearing what it saved) spares what was typed since, which was not saved.
      onReset={(e) => {
        const typed = [...(late.current ?? [])].filter(unsent);
        if (typed.length === 0) return;
        e.preventDefault();
        for (const f of controls(e.currentTarget)) if (!typed.includes(f)) restore(f);
      }}
      onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
      {children}
      <div className="col-start-2">
        <button tabIndex={0} type="submit" className="btn" aria-disabled={busy.has("save") || undefined}>{button}</button>
        <ErrorLine error={edited ? null : error} />
        {/* Always present, so a screen reader announces "Saved." when it appears; no space while empty. */}
        <p role="status" className="mt-2 empty:mt-0">{status ?? (saved && !edited ? done : null)}</p>
      </div>
    </form>
  );
}
