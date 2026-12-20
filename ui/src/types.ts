// Copies of the core's shapes. The interface never imports from core.
export type Urgency = "now" | "today" | "this_week" | "whenever";

export interface ItemDto { id: string; kind: "mail" | "task"; area: string; title: string; from: string | null; fromAddress: string | null; line: string; urgency: Urgency | null; unsorted: boolean; draftReady?: true }
export type AskSource = "mail" | "calendar" | "tasks" | string; // string: an app id
export interface AskChange { id: string; app: string; sentence: string; action: string; state: "waiting" | "done" | "failed" | "left" | "replaced" }
export interface AskTurn { question: string; answer: string; sources: AskSource[]; items: ItemDto[]; drafted: string[]; failed?: true; change?: AskChange }
export interface AskState { turns: AskTurn[]; pending: string | null }
export interface ViewDto {
  now: string; alerts: string[]; summary: string | null; first: ItemDto | null;
  today: { title: string; startsAt: string; calendar: string; allDay: boolean }[];
  needsYou: ItemDto[]; handledCount: number; canWaitCount: number;
  sources: { id: string; label: string; lastOkAt: string | null; failing: boolean }[];
  iconState: "idle" | "needs_you" | "source_failing";
  review: ReviewDto | null;
}
// The weekly review: its lines, and up to three suggested rules to answer.
export interface ReviewDto { lines: string[]; suggestions: { id: number; question: string; evidence: string }[] }

export interface Settings {
  morningBrief: string; eveningBrief: string; interruptFrom: string; interruptUntil: string;
  interruptsPerDay: number; spendCapZar: number; usdToZar: number;
  quietStartDays: number; mailFetchMinutes: number;
  retentionDays: number; firstReadDays: number; firstReadMax: number;
  areas: string[]; priorities: string; setupCompletedAt: number | null;
  todohdUrl: string; truthUrl: string; dynastyUrl: string; googleClientId: string; microsoftClientId: string;
  voice: string; speakAnswers: boolean; speakNotifications: boolean; listenForWakePhrase: boolean;
}

export interface TodoTask { id: string; content: string; project: string; priority: 1 | 2 | 3 | 4; due: { date: string; time: string | null } | null; deadline: string | null; duration: number | null; blocked: boolean; snoozedUntil: string | null }

// The reply draft of an opened mail: the text, or the one sentence that says why there is none.
export type DraftDto = { body: string; inDrafts: boolean; older: boolean } | { sentence: string };

// GET /api/items/:id
export interface ItemDetail {
  item: ItemDto;
  messages: { messageId: string; from: string; fromAddress: string; subject: string; receivedAt: string; text: string }[];
  task: TodoTask | null;
  nextStep: string | null; // the sorter's suggested next step, mail only
  draft: DraftDto | null; // null for a task
}

// GET /api/mailboxes (a database row, so snake_case keys) and POST /api/mailboxes (the body)
export interface Mailbox {
  id: string; address: string; label: string; area: string; kind: "password" | "google" | "microsoft";
  host: string | null; port: number | null; added_at: number; cursor_uid: number | null; uid_validity: number | null;
}
export type NewMailbox = Pick<Mailbox, "address" | "label" | "area" | "kind" | "host" | "port">;

// GET /api/writing: one per mailbox, in the mailboxes' order
export interface Writing { mailboxId: string; label: string; note: string | null; noteAt: string | null; rules: string; enoughMail: boolean }

// GET /api/oauth/:flowId. "done" is answered once; then the core forgets the flow.
export type SignInResult = { status: "pending" } | { status: "done"; refreshToken: string } | { status: "failed"; error: string };
