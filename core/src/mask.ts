// Every piece of mail text passes through mask() or maskMail() before a model sees it.
// shortcut: ASCII digits only (full-width and Arabic-Indic digits are not seen), upgrade if mail shows them.

type Span = [number, number];

// The replacement labels contain keywords (account, code, password). A label is never a keyword: rules
// read text with labels blanked out. A rule's window may span labels from earlier rules but stops at its
// own label and at later ones, so mask(mask(x)) equals mask(x).
const LABEL = String.raw`\[(?:ID NUMBER|CARD NUMBER|ACCOUNT NUMBER|CODE|PASSWORD|NUMBER)\]`;
const blankLabels = (s: string) => s.replace(new RegExp(LABEL, "g"), (l) => "\0".repeat(l.length));

// Keywords match as whole words. Digits do not count as word characters: "OTP123456" is an OTP, and a
// keyword that follows digits stays a keyword once rule 6 swaps those digits for a label (idempotence).
const BEFORE = String.raw`(?<![\p{L}_])`;
const AFTER = String.raw`(?![\p{L}_])`;
const word = (keywords: string) => `${BEFORE}(?:${keywords})${AFTER}`;

// Digit groups joined by one separator: a Unicode space (nbsp too), tab, hyphen, U+2011 or en dash. Cards also take a dot.
const CHAIN = /\d+(?:[\p{Zs}\t\-‑–]\d+)*/gu;
const CARD_CHAIN = /\d+(?:[\p{Zs}\t\-‑–.]\d+)*/gu;

// Every run of whole groups within one chain that has min..max digits and passes `accept`.
function* windows(chain: RegExpMatchArray, min: number, max: number, accept: (digits: string) => boolean): Generator<Span> {
  const groups = [...chain[0].matchAll(/\d+/g)];
  for (let i = 0; i < groups.length; i++) {
    let digits = "";
    for (let j = i; j < groups.length; j++) {
      digits += groups[j][0];
      if (digits.length > max) break;
      if (digits.length >= min && accept(digits)) yield [chain.index! + groups[i].index!, chain.index! + groups[j].index! + groups[j][0].length];
    }
  }
}
const groupWindows = (text: string, min: number, max: number, accept = (_: string) => true, chains = CHAIN) =>
  [...text.matchAll(chains)].flatMap((c) => [...windows(c, min, max, accept)]);

// Replaces each span (overlapping spans join into one) with the label.
function replaceSpans(text: string, spans: Span[], label: string): string {
  const joined: Span[] = [];
  for (const span of spans.sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
    else joined.push([...span]);
  }
  let out = "", at = 0;
  for (const [start, end] of joined) { out += text.slice(at, start) + label; at = end; }
  return out + text.slice(at);
}

// Replaces every candidate span that starts at most `gap` characters after a keyword (or, with `leading`,
// ends at most `gap` before one). Labels of the rules before this one count as zero length; any other label
// between them is a barrier. Only the nearest keyword needs checking.
const nearKeyword = (
  keywords: string, gap: number, earlier: string[], label: string, candidates: (scan: string) => Span[], leading = false,
) => {
  const keyword = new RegExp(word(keywords), "giu");
  return (text: string) => {
    const scan = blankLabels(text);
    const found = [...scan.matchAll(keyword)].map((m): Span => [m.index, m.index + m[0].length]);
    if (!found.length) return text;
    // Running counts of earlier-label and barrier-label characters, so any distance is O(1).
    const zero = new Int32Array(text.length + 1), barred = new Int32Array(text.length + 1);
    for (const m of text.matchAll(new RegExp(LABEL, "g"))) {
      const count = earlier.includes(m[0].slice(1, -1)) ? zero : barred;
      for (let k = m.index + 1; k <= m.index + m[0].length; k++) count[k] = 1;
    }
    for (let k = 1; k <= text.length; k++) { zero[k] += zero[k - 1]; barred[k] += barred[k - 1]; }
    const near = (from: number, to: number) => barred[to] === barred[from] && to - from - (zero[to] - zero[from]) <= gap;
    const firstWhere = (test: (k: Span) => boolean) => {
      let lo = 0, hi = found.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (test(found[mid])) hi = mid; else lo = mid + 1; }
      return lo;
    };
    const hits = candidates(scan).filter(([start, end]) => {
      const before = found[firstWhere((k) => k[1] > start) - 1];
      if (before && near(before[1], start)) return true;
      const after = found[firstWhere((k) => k[0] >= end)];
      return leading && after !== undefined && near(end, after[0]);
    });
    return replaceSpans(text, hits, label);
  };
};

const luhn = (digits: string) => {
  let sum = 0;
  for (let i = digits.length - 1, double = false; i >= 0; i--, double = !double) {
    let d = Number(digits[i]);
    if (double && (d *= 2) > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
};

// Rule 0: a link keeps its scheme and host. Path, query, fragment and any user and password go, and with them
// sign-in and reset tokens. Closing punctuation after the link stays. The scheme is bounded, so the scan stays linear.
const CLOSERS = ")]}>\"'.,;:!?";
// Bold or italic markers (*Password:*, _Password_:) never stand between a keyword and its value. A marker counts only at a
// word's edge, so "5 * 3" and snake_case stay.
const EMPHASIS = /(?<![\p{L}\d*_\]])[*_]+(?=[\p{L}\d])|(?<=[^\s*_])[*_]+(?![\p{L}\d*_[])/gu; // "]" and "[" stand in for a label's digits
const links = (s: string) =>
  s.replace(EMPHASIS, "").replace(/\b[a-z][a-z\d+.-]{0,30}:\/\/\S*/giu, (url) => {
    let end = url.length;
    while (end > 0 && CLOSERS.includes(url[end - 1]!)) end--;
    const [, scheme, authority] = /^([^:]+:\/\/)([^/?#\\]*)/.exec(url.slice(0, end))!;
    return scheme + authority!.slice(authority!.lastIndexOf("@") + 1) + url.slice(end);
  });

const idNumber = (s: string) =>
  s.replace(/(?<!\d)\d{13}(?!\d)/g, (run) => {
    const month = Number(run.slice(2, 4)), day = Number(run.slice(4, 6));
    return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? "[ID NUMBER]" : run;
  });

// A card is a run of whole groups, 13 to 19 digits, that passes Luhn. Every group inside any such run is
// masked, so a chance Luhn match with a number in front cannot leave part of a real card.
const cardNumber = (s: string) => replaceSpans(s, groupWindows(s, 13, 19, luhn, CARD_CHAIN), "[CARD NUMBER]");

// A chain that is exactly a date (2026-12-14, 14-12-2026) or follows a currency (R1 250 000) is not an account number.
const valid = (month: number, day: number) => month >= 1 && month <= 12 && day >= 1 && day <= 31;
function isDate(chain: string): boolean {
  const g = chain.split(/\D/);
  if (g.length !== 3) return false;
  const [a, b, c] = g.map(Number) as [number, number, number];
  if (g[0]!.length === 4 && g[1]!.length === 2 && g[2]!.length === 2) return valid(b, c);
  return g[0]!.length === 2 && g[1]!.length === 2 && g[2]!.length === 4 && (valid(b, a) || valid(a, b));
}
const afterCurrency = (scan: string, at: number) => /(?<![\p{L}\d])(?:R|ZAR|USD|EUR|GBP|[$€£])\s?$/u.test(scan.slice(Math.max(0, at - 5), at));
// An amount ("R500") is never a code or a password: masking it would also uncover the digits after it on a second pass.
const amount = (token: string) => /^(?:R|ZAR|USD|EUR|GBP|[$€£])\d[\d.,]*$/u.test(token.replace(/[.,;:!?)\]}"']+$/, ""));
// The groups an account number or a code can be: neither is ever written as a date or an amount.
const plainWindows = (scan: string, min: number, max: number) =>
  [...scan.matchAll(CHAIN)].filter((c) => !isDate(c[0]) && !afterCurrency(scan, c.index!)).flatMap((c) => [...windows(c, min, max, () => true)]);
const account = nearKeyword(
  String.raw`accounts?|accts?|accs?|a\/c|rekenings?|rekeninge|rekeningnommers?|rek|iban`, 30, ["ID NUMBER", "CARD NUMBER"], "[ACCOUNT NUMBER]",
  (scan) => plainWindows(scan, 7, 12),
);

// Rule 4, codes. A strong keyword anywhere in the mail, or any code keyword or sign-in word in the subject, masks every
// 4 to 8 digit group in the mail. Otherwise a bare "code" masks only within 40 characters, so a postal code does not blank a mail.
const STRONG = String.raw`otps?|one[- ]time\s+(?:pins?|passwords?|passcodes?|codes?)|(?:verification|security|login|log[- ]in|sign[- ]?in|confirmation|authentication|access)\s+(?:codes?|numbers?|pins?)|pins?`;
const CODE = `${STRONG}|codes?|kodes?`;
// Sign-in words: in the subject they mark the whole mail as a code mail; in the body they count like a bare "code".
const SIGN_IN = String.raw`verif(?:y|ication)|log[- ]?in|sign[- ]?in|2fa|mfa|two[- ]factor`;
const strongIn = (scan: string) => new RegExp(word(STRONG), "iu").test(scan);
const codeSubject = (scan: string) => new RegExp(word(`${CODE}|${SIGN_IN}|confirm|activat(?:e|ion)`), "iu").test(scan);
const everyCode = (s: string) => replaceSpans(s, plainWindows(blankLabels(s), 4, 8), "[CODE]");
const nearCode = nearKeyword(`${CODE}|${SIGN_IN}`, 40, ["ID NUMBER", "CARD NUMBER", "ACCOUNT NUMBER"], "[CODE]", (scan) => plainWindows(scan, 4, 8), true);

// A letter-and-digit code right after a code keyword: 4 to 10 letters, digits and inner hyphens, at least one of each.
const ALNUM = new RegExp(String.raw`${word(CODE)}(?:\s*[:\-–]\s*|\s+is\s*[:\-–]?\s*|\s+)((?=[\p{L}\d-]*\d)(?=[\p{L}\d-]*\p{L})[\p{L}\d][\p{L}\d-]{2,8}[\p{L}\d])(?![\p{L}\d_-])`, "giu");
const alnumCode = (s: string) =>
  replaceSpans(s, [...blankLabels(s).matchAll(ALNUM)].filter((m) => /\p{L}/u.test(m[1]!) && /\d/.test(m[1]!) && !amount(m[1]!))
    .map((m): Span => [m.index + m[0].length - m[1]!.length, m.index + m[0].length]), "[CODE]");

// A code or password alone on its own line shortly after its keyword ("Your password is below:", then the password).
const loneLines = (test: (token: string) => boolean) => (scan: string) =>
  [...scan.matchAll(/^[^\S\n]*([^\s\0]{4,64})[^\S\n]*$/gmu)].filter((m) => test(m[1]!))
    .map((m): Span => { const start = m.index + m[0].indexOf(m[1]!); return [start, start + m[1]!.length]; });
const loneCode = nearKeyword(CODE, 80, ["ID NUMBER", "CARD NUMBER", "ACCOUNT NUMBER"], "[CODE]",
  loneLines((t) => /^[\p{L}\d][\p{L}\d-]{2,8}[\p{L}\d]$/u.test(t) && /\p{L}/u.test(t) && /\d/.test(t) && !amount(t)));

// Rule 5, passwords. After a colon, an equals sign or "is", any token. After a dash, a bracketed word, "set to", a line
// break or a space, only a token with a digit or a symbol, so "Your password must contain 8 characters" stays readable.
// The token (a label counts as one piece, spaces and all) may run across labels; a token that is only a label is already masked.
const ANY_TOKEN = String.raw`\s*[:=]\s*|\s+is(?=[\s:=-])(?:\s*[:=-])?\s*`;
const MARKED_TOKEN = String.raw`\s*[-–—]\s*|\s*\([^()\n]{1,40}\)\s*[:=-]?\s*|\s+(?:has\s+been\s+|was\s+)?(?:re)?set\s+to\s+|\s+`;
const PASSWORD = String.raw`passwords?|passcodes?|passwd|pwd|pw|wagwoorde?`;
const marked = (token: string) => /[^\p{L}]/u.test(token.replace(/[.,;:!?)\]}"']+$/, "")) && !amount(token);
const onlyLabel = (token: string) => new RegExp(`^(?:${LABEL}|[\\-‑–])+$`).test(token); // labels joined by a dash are masked already
// After ":", "=" or "is" even an amount-like token ("Password: R4829") is the password, and the digit groups joined to it
// (which the code and account rules read as part of that amount) go with it, so a second pass uncovers nothing.
const password = (s: string) =>
  s.replace(
    new RegExp(`(${word(PASSWORD)}(?:(${ANY_TOKEN})|${MARKED_TOKEN}))((?:${LABEL}|\\S)+)((?:[\\p{Zs}\\t\\-‑–]\\d+)*)`, "giu"),
    (all, head: string, any: string | undefined, token: string, joined: string) => {
      if (onlyLabel(token) || (any === undefined && !marked(token))) return all;
      if (amount(token)) return any === undefined ? all : `${head}[PASSWORD]`;
      return `${head}[PASSWORD]${joined}`;
    },
  );
// "pass" is an everyday word, so only "pass:" or "pass=" counts.
const pass = (s: string) =>
  s.replace(new RegExp(`(${word("pass")}\\s*[:=]\\s*)((?:${LABEL}|\\S)+)`, "giu"), (all, head: string, token: string) => (onlyLabel(token) ? all : `${head}[PASSWORD]`));
// A letter-and-digit token of 6 or more characters within 40 characters after a password word, whatever words come
// between ("The password for the file is …", "… will be …"). Links and mail addresses are not passwords.
const nearPassword = nearKeyword(PASSWORD, 40, ["ID NUMBER", "CARD NUMBER", "ACCOUNT NUMBER", "CODE"], "[PASSWORD]", (scan) =>
  [...scan.matchAll(/[^\s\0]+/gu)].flatMap((m): Span[] => {
    const token = m[0].replace(/^[("'\[{<]+/, ""), start = m.index + m[0].length - token.length;
    const core = token.replace(/[.,;:)\]}>"']+$/, "");
    const keep = core.length < 6 || !/\p{L}/u.test(core) || !/\d/.test(core) || core.includes("@") || core.includes("://") || amount(core);
    return keep ? [] : [[start, start + core.length]];
  }));
const lonePassword = nearKeyword(PASSWORD, 80, ["ID NUMBER", "CARD NUMBER", "ACCOUNT NUMBER", "CODE"], "[PASSWORD]", loneLines(marked));

const number = (s: string) => s.replace(/\d{9,}/g, "[NUMBER]");

const apply = (text: string, every: boolean) =>
  [idNumber, cardNumber, account, every ? everyCode : nearCode, alnumCode, loneCode, lonePassword, password, pass, nearPassword, number].reduce((t, rule) => rule(t), text);

export function mask(text: string): string {
  const t = links(text);
  return apply(t, strongIn(blankLabels(t)));
}

// A subject and its text (or a title and its line), masked as one text so neither hides the other's keyword, then split.
// No rule removes a line break, so the split falls after the subject's own line breaks.
export function maskMail(subject: string, text: string): [string, string] {
  const joined = links(`${subject}\n\n${text}`);
  const out = apply(joined, strongIn(blankLabels(joined)) || codeSubject(blankLabels(links(subject))));
  let at = -1;
  for (let breaks = subject.split("\n").length; breaks > 0; breaks--) at = out.indexOf("\n", at + 1);
  return [out.slice(0, at), out.slice(at + 2)];
}
