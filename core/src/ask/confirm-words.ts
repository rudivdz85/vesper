export const YES = ["yes", "yes please", "yeah", "yep", "do it", "yes do it", "go ahead", "confirm"];
export const NO = ["no", "no thanks", "not now", "leave it", "cancel", "dont"];

/** Lowercase, keep only letters, digits and spaces, collapse spaces, trim. */
export const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/ +/g, " ").trim();

/** Whether the whole of what was said is a yes or a no to the waiting change; anything else, or a word both ways, is neither. */
export function decision(said: string, action: string): "yes" | "no" | null {
  const n = normalise(said);
  const yes = n !== "" && (YES.includes(n) || n === normalise(action)), no = NO.includes(n);
  return yes === no ? null : yes ? "yes" : "no";
}
