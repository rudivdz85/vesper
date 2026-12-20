export type SortKind = "needs_reply" | "needs_action" | "info" | "noise";
export type Urgency = "now" | "today" | "this_week" | "whenever";
export interface SortInput { itemId: string; from: string; subject: string; text: string; area: string; receivedAt?: string } // already masked; receivedAt is made by code
export interface SortOutput { itemId: string; kind: SortKind; urgency: Urgency; area: string; summary: string; nextStep: string; confidence: number }
export interface SortContext { now: string; areas: string[]; priorities: string; rules: string[]; senderRules: { address: string; rule: string }[]; corrections: { verdict: string; from: string; subject: string; summary: string }[] }
export interface BriefCandidate { itemId: string; kind: "mail" | "task"; area: string; title: string; line: string; urgency: Urgency | null; receivedAt?: string }
export interface BriefInput { kind: "morning" | "evening"; now: string; priorities: string; rules: string[]; candidates: BriefCandidate[]; calendar: CalendarEntry[]; calendarTomorrow?: CalendarEntry[]; doneToday: string[] }
export interface ReviewInput { now: string; priorities: string; corrections: { id: string; verdict: "not_needed" | "needed"; from: string; subject: string; summary: string }[]; acceptedRules: string[]; rejectedRules: string[] } // all text masked
export interface ReviewOutput { rules: { rule: string; corrections: string[] }[] }
export interface CalendarEntry { title: string; startsAt: string; calendar: string }
export interface BriefOutput { summary: string; firstItemId: string | null; needsYou: { itemId: string; line: string }[] }
export interface AskToolDef { name: string; description: string; input_schema: Record<string, unknown> }
export interface AskStepInput { tools: AskToolDef[]; messages: unknown[] }
export type AskStep =
  | { stop: "tool_use"; content: unknown[] }
  | { stop: "end_turn"; content: unknown[]; answer: { answer: string; mailItemIds: string[] } };
export interface DraftTurn { from: string; at: string; text: string } // from is "The owner" for the owner's replies; text masked
export interface DraftInput { rules: string; note: string | null; examples: string[]; subject: string; conversation: DraftTurn[]; instructions: string | null; current: string | null; now: string } // all text masked
export interface NoteInput { current: string | null; replies: string[]; pairs: { draft: string; sent: string }[] } // all text masked
export type ModelResult<T> = { ok: true; value: T } | { ok: false; reason: "refused" | "invalid" | "spend_cap" | "error"; detail?: string };
export interface Model {
  sort(inputs: SortInput[], ctx: SortContext): Promise<ModelResult<SortOutput[]>>;
  brief(input: BriefInput): Promise<ModelResult<BriefOutput>>;
  review(input: ReviewInput): Promise<ModelResult<ReviewOutput>>;
  askStep(input: AskStepInput): Promise<ModelResult<AskStep>>;
  draft(input: DraftInput, opts?: { fast?: boolean }): Promise<ModelResult<{ body: string }>>;
  styleNote(input: NoteInput): Promise<ModelResult<{ note: string }>>;
}
