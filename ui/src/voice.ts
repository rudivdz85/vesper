import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";

export type VoiceEvent = { type: "listening" } | { type: "heard"; text: string } | { type: "final"; text: string } | { type: "failed"; sentence: string } | { type: "cancelled" };
export interface VoiceState { listening: boolean; text: string; sentence: string | null }

const IDLE: VoiceState = { listening: false, text: "", sentence: null };
let state = IDLE;
type Asker = (question: string) => void;
let asker: Asker | null = null;
let fallback: Asker | null = null;
const listeners = new Set<() => void>();
const set = (next: VoiceState) => { state = next; listeners.forEach((l) => l()); };

const isEvent = (e: unknown): e is VoiceEvent => {
  if (typeof e !== "object" || e === null) return false;
  const { type, text, sentence } = e as Record<string, unknown>;
  return type === "listening" || type === "cancelled" || ((type === "heard" || type === "final") && typeof text === "string") || (type === "failed" && typeof sentence === "string");
};

// What the Mac app calls. Anything that is not one of the five shapes is ignored.
export function receive(event: unknown): void {
  if (!isEvent(event)) return;
  // The box and its status line are on the main panel, the ask screen and an opened mail (which registers an asker), so a failure shows its sentence there too.
  const hasBox = location.hash === "" || location.hash === "#/ask" || (location.hash.startsWith("#/item/") && asker !== null);
  if ((event.type === "listening" || event.type === "failed") && !hasBox) location.hash = "";
  switch (event.type) {
    case "listening":
      set({ listening: true, text: "", sentence: null });
      break;
    case "heard":
      if (state.listening) set({ ...state, text: event.text });
      break;
    case "final":
      set(IDLE);
      if (event.text.trim()) (asker ?? fallback)?.(event.text);
      break;
    case "failed":
      set({ listening: false, text: "", sentence: event.sentence });
      break;
    case "cancelled": // a wake question that ended unsent: no sentence, nothing asked
      set(IDLE);
      break;
  }
}

// The ask screen registers while it is open, so a spoken follow-up goes through its own flow.
export function setAsker(ask: Asker | null): void { asker = ask; }
// Used when no screen has registered: main.tsx points it at the main panel's ask, so voice.ts needs nothing from Ask.tsx.
export function setFallbackAsker(ask: Asker): void { fallback = ask; }
export function clearSentence(): void { if (state.sentence !== null) set({ ...state, sentence: null }); }

export function useVoice(): VoiceState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state);
}

// The heard words go into the visible box (which stays uncontrolled); a final or a failure empties it.
export function useVoiceInBox(box: RefObject<HTMLInputElement | null>): VoiceState {
  const voice = useVoice();
  const was = useRef(false);
  useEffect(() => {
    if (box.current && (voice.listening || was.current || voice.sentence !== null)) box.current.value = voice.text;
    was.current = voice.listening;
  }, [voice.listening, voice.text, voice.sentence]);
  return voice;
}

window.vesperVoice = receive;
