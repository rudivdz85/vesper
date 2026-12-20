export type VesperEvent =
  | { type: "view" }
  | { type: "interrupt"; itemId: string; title: string; body: string }
  | { type: "brief"; kind: "morning" | "evening" }
  | { type: "ask" };

export interface Events { emit(e: VesperEvent): void; subscribe(fn: (e: VesperEvent) => void): () => void }

export function createEvents(): Events {
  const subscribers = new Set<(e: VesperEvent) => void>();
  return {
    emit(e) {
      // A subscriber that throws must not stop the others or the emitter.
      for (const fn of [...subscribers]) {
        try { fn(e); } catch { /* the subscriber's own problem */ }
      }
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    },
  };
}
