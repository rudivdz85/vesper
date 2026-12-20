import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { actionsFor } from "./actions";
import { askPlaceholder } from "./apps";
import { AskBox, startQuestion, useTypeToAsk } from "./Ask";
import { Actions, ItemRow } from "./ItemRow";
import { enter, exit, settle } from "./motion";
import { Review } from "./Review";
import type { ViewDto } from "./types";
import { useVoiceInBox } from "./voice";

type Event = ViewDto["today"][number];

const HOUR = 3_600_000;
const MINUTE = 60_000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export const clock = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
// "Mon 14 Dec · 07:42"
export const dateLine = (d: Date) => `${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(d)} · ${clock(d)}`;

export function TopLine({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return <div className="flex items-baseline justify-between px-4.5">{left}{right}</div>;
}

// The opened item and the lists: Escape or this button goes back.
export const BackLine = ({ onBack }: { onBack: () => void }) => (
  <TopLine left={<button tabIndex={0} type="button" className="row -ml-1.5 w-auto font-medium" onClick={onBack}>Back</button>} />
);

// DESIGN.md, Day scale: 07:00 to 19:00, 32 px per hour, x = 0.5 + 32t.
function DayScale({ now, events }: { now: Date; events: Event[] }) {
  const seven = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7).getTime();
  const hours = (ms: number) => (ms - seven) / HOUR;
  const t = hours(now.getTime());
  const hand = t >= 0 && t <= 12 ? clamp(0.5 + 32 * t, 2, 382) : null;
  const bars = events.filter((e) => !e.allDay).map((e) => hours(Date.parse(e.startsAt))).filter((s) => s >= 0 && s < 12)
    .map((s) => clamp(0.5 + 32 * s - 2, 0, 380));
  const hourTicks = Array.from({ length: 13 }, (_, n) => `M${n === 12 ? 383.5 : 0.5 + 32 * n} 13V20.5`).join("");
  const halfTicks = Array.from({ length: 12 }, (_, n) => `M${16.5 + 32 * n} 17V20.5`).join("");
  const r = (x: number) => Math.round(x * 100) / 100;
  return (
    <svg viewBox="0 0 384 36" width="384" height="36" aria-hidden="true" className="mt-0.5 mb-1 block font-scale text-scale font-medium text-index">
      <path d="M0 20.5H384" stroke="currentColor" strokeOpacity={0.45} />
      <path d={hourTicks} stroke="currentColor" />
      <path d={halfTicks} stroke="currentColor" strokeOpacity={0.6} />
      {bars.map((x, i) => <rect key={i} x={r(x)} y="6" width="4" height="14.5" fill="currentColor" />)}
      {[8, 10, 12, 14, 16, 18].map((h) => (
        <text key={h} x={0.5 + 32 * (h - 7)} y="33" textAnchor="middle" fill="currentColor">{String(h).padStart(2, "0")}</text>
      ))}
      {hand !== null && (
        <g className="text-hand">
          <path d={`M${r(hand)} 3V25`} stroke="currentColor" strokeWidth={1.5} />
          <circle cx={r(hand)} cy="3" r="2" fill="currentColor" />
        </g>
      )}
    </svg>
  );
}

function Today({ now, events }: { now: Date; events: Event[] }) {
  const next = events.find((e) => !e.allDay && Date.parse(e.startsAt) > now.getTime());
  const until = (e: Event) => {
    const min = Math.floor((Date.parse(e.startsAt) - now.getTime()) / MINUTE);
    return `in ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`; // "in 2 h 05", like a clock
  };
  return (
    <section className="mt-3.5 px-4.5">
      <h2 className="label">Today</h2>
      <DayScale now={now} events={events} />
      <ul>
        {events.map((e, i) => (
          // Calendar events open nothing, so the row is not a button and has no hover.
          <li key={i} className="-mx-1.5 grid grid-cols-[46px_1fr_auto] items-baseline px-1.5 py-1">
            <span className="font-semibold">{e.allDay ? "" : clock(new Date(e.startsAt))}</span>{" "}
            <span>{e.calendar ? `${e.title} · ${e.calendar}` : e.title}</span>{" "}
            <span className="text-ink-2">{e === next ? until(e) : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// "6 mailboxes, calendar, TodoHD read 3 min ago", or nothing before any source has been read.
function sourceLine(view: ViewDto): string | null {
  const read = view.sources.flatMap((s) => (s.lastOkAt ? [Date.parse(s.lastOkAt)] : []));
  if (read.length === 0) return null;
  const has = (id: string) => view.sources.some((s) => s.id === id && s.lastOkAt); // named only once read
  const n = view.sources.filter((s) => s.id.startsWith("mail:") && s.lastOkAt).length; // a mailbox never read is in the alerts instead
  const names = [...(n === 0 ? [] : [n === 1 ? "1 mailbox" : `${n} mailboxes`]), ...(has("calendar") ? ["calendar"] : []), ...(has("todohd") ? ["TodoHD"] : [])];
  const m = Math.max(0, Math.floor((Date.parse(view.now) - Math.min(...read)) / MINUTE));
  return `${names.join(", ")} read ${m} min ago`;
}

// Rows that moved up after the view changed slide into their new place.
function useSettle(list: RefObject<HTMLUListElement | null>, keys: string) {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const next = new Map<string, number>();
    for (const li of ul.children as HTMLCollectionOf<HTMLElement>) {
      const top = li.offsetTop - ul.offsetTop;
      const old = tops.current.get(li.dataset.id!);
      if (old !== undefined && old > top) settle(li, old - top);
      next.set(li.dataset.id!, top);
    }
    tops.current = next;
  }, [list, keys]);
}

export function Panel({ view, error }: { view: ViewDto | null; error: string | null }) {
  const firstBody = useRef<HTMLDivElement>(null);
  const needs = useRef<HTMLUListElement>(null);
  const firstId = view ? (view.first?.id ?? null) : undefined; // undefined: no view yet
  const shown = useRef(firstId);
  const review = useRef<HTMLElement>(null);
  const hasReview = view ? view.review !== null : undefined; // undefined: no view yet
  const hadReview = useRef(hasReview);
  useSettle(needs, view?.needsYou.map((i) => i.id).join("\n") ?? "");

  // The next First item arrives; opening the panel and the first load never animate.
  useEffect(() => {
    if (shown.current !== undefined && shown.current !== firstId && firstBody.current) enter(firstBody.current);
    shown.current = firstId;
  }, [firstId]);
  // The review arrives while the panel is open; the first load never animates.
  useEffect(() => {
    if (hadReview.current === false && hasReview && review.current) enter(review.current);
    hadReview.current = hasReview;
  }, [hasReview]);

  const alerts = [...(error ? [error] : []), ...(view?.alerts ?? [])];
  const now = view ? new Date(view.now) : null;
  const source = view && sourceLine(view);
  const first = view?.first;
  const input = useRef<HTMLInputElement>(null);
  const voice = useVoiceInBox(input);
  useTypeToAsk(input);
  const go = (bucket: string) => () => { window.location.hash = `#/bucket/${bucket}`; };

  return (
    <>
      <TopLine left={<h1 className="text-title font-semibold">Vesper</h1>} right={now && <span className="font-medium text-ink-2">{dateLine(now)}</span>} />
      {alerts.length > 0 && <ul className="mt-2 px-4.5">{alerts.map((a, i) => <li key={i}>{a}</li>)}</ul>}
      {view && (
        <>
          {view.summary && <p className="mt-2 px-4.5 text-body-lg">{view.summary}</p>}
          <section className="mt-3 border-y border-hair bg-band px-4.5 pt-3 pb-3.5">
            <h2 className="label">First</h2>
            <div ref={firstBody}>
              {first ? (
                <>
                  <p className="text-headline font-semibold text-balance">{first.title}{first.draftReady && <span className="ml-1.5 text-caption font-normal whitespace-nowrap text-ink-2">Draft ready</span>}</p>
                  {first.line && <p className="mt-0.5 text-ink-2">{first.line}</p>}
                  <Actions key={first.id} item={first} actions={actionsFor(first, "row")} autoFocus oneTap
                    // The reload can land before the answer: never fade out the item that replaced this one.
                    onActed={(a) => (a === "done" || a === "later" || a === "not_needed") && shown.current === first.id && firstBody.current ? exit(firstBody.current) : undefined} />
                </>
              ) : (
                <p className="text-headline font-semibold">Nothing needs you.</p>
              )}
            </div>
          </section>
          <Today now={now!} events={view.today} />
          <section className="mt-3.5 px-4.5">
            <h2 className="label">Needs you · {view.needsYou.length}</h2>
            <ul ref={needs}>{view.needsYou.map((i) => <ItemRow key={i.id} item={i} actions={actionsFor(i, "row").filter((a) => a === "not_needed")} />)}</ul>
          </section>
          <Review ref={review} review={view.review} />
          <div className="mt-3.5 grid grid-cols-2 border-y border-hair">
            <button tabIndex={0} type="button" className="px-4.5 py-2.25 font-medium hover:bg-hover" onClick={go("handled")}>Handled · {view.handledCount}</button>
            <button tabIndex={0} type="button" className="border-l border-hair px-4.5 py-2.25 font-medium hover:bg-hover" onClick={go("can_wait")}>Can wait · {view.canWaitCount}</button>
          </div>
        </>
      )}
      <div className="mt-3.5 px-4.5">
        <AskBox placeholder={askPlaceholder()} onAsk={startQuestion} readOnly={voice.listening} inputRef={input} />
        <p role="status" className="mt-1 empty:mt-0">{voice.listening ? "Listening." : voice.sentence}</p>
      </div>
      {/* Settings stays here when nothing has been read yet, which is when the owner needs it. */}
      <div className="mt-2.5 flex items-baseline justify-between gap-3 px-4.5">
        <p className="text-caption text-ink-2">{source}</p>
        <button tabIndex={0} type="button" className="row w-auto shrink-0 font-medium text-ink-2" onClick={() => { window.location.hash = "#/settings"; }}>Settings</button>
      </div>
    </>
  );
}
