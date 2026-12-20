import type { AskStep, AskStepInput, BriefInput, BriefOutput, DraftInput, Model, ModelResult, NoteInput, ReviewInput, ReviewOutput, SortContext, SortInput, SortOutput } from "./types";

// Default answers are schema-valid for any input: every item is "info" / "whenever" in its own area;
// the brief's first item is the first candidate and "needs you" holds the next five at most.
const sortDefault = (i: SortInput): SortOutput => ({
  itemId: i.itemId, kind: "info", urgency: "whenever", area: i.area, summary: i.subject, nextStep: "None.", confidence: 1,
});
const briefDefault = (i: BriefInput): BriefOutput => ({
  summary: i.candidates.length ? "Here is what is open." : "Nothing needs you.",
  firstItemId: i.candidates[0]?.itemId ?? null,
  needsYou: i.candidates.slice(1, 6).map((c) => ({ itemId: c.itemId, line: c.line })),
});

export function createFakeModel(script?: {
  sort?: (i: SortInput[], ctx: SortContext) => ModelResult<SortOutput[]>;
  brief?: (i: BriefInput) => ModelResult<BriefOutput>;
  review?: (i: ReviewInput) => ModelResult<ReviewOutput>;
  askStep?: (i: AskStepInput) => ModelResult<AskStep>;
  draft?: (i: DraftInput) => ModelResult<{ body: string }>;
  styleNote?: (i: NoteInput) => ModelResult<{ note: string }>;
}): Model & { calls: { sort: SortInput[][]; brief: BriefInput[]; askStep: AskStepInput[]; draft: DraftInput[]; styleNote: NoteInput[]; review: ReviewInput[] } } {
  const calls = { sort: [] as SortInput[][], brief: [] as BriefInput[], askStep: [] as AskStepInput[], draft: [] as DraftInput[], styleNote: [] as NoteInput[], review: [] as ReviewInput[] };
  return {
    calls,
    async sort(inputs, ctx) {
      calls.sort.push(inputs);
      return script?.sort ? script.sort(inputs, ctx) : { ok: true, value: inputs.map(sortDefault) };
    },
    async brief(input) {
      calls.brief.push(input);
      return script?.brief ? script.brief(input) : { ok: true, value: briefDefault(input) };
    },
    async draft(input) {
      calls.draft.push(input);
      return script?.draft ? script.draft(input) : { ok: true, value: { body: "Fake draft." } };
    },
    async styleNote(input) {
      calls.styleNote.push(input);
      return script?.styleNote ? script.styleNote(input) : { ok: true, value: { note: "Fake note." } };
    },
    async review(input) {
      calls.review.push(input);
      return script?.review ? script.review(input) : { ok: true, value: { rules: [] } };
    },
    async askStep(input) {
      calls.askStep.push(input);
      return script?.askStep ? script.askStep(input) : { ok: true, value: { stop: "end_turn", content: [], answer: { answer: "Fake answer.", mailItemIds: [] } } };
    },
  };
}
