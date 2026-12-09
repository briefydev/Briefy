// What a compiled rule may depend on (P13), and nothing else: a clock, a check's state, a branch, a mode — and
// the honest fifth, a clause this grammar cannot read at all.
//
// **A condition is code's, never a model's.** The judge evaluates one from facts it already holds (the clock,
// the row's branch, the row's reading of the repo's own check, the dial); it never asks anything to interpret a
// sentence at the moment it has to decide. That is the whole split this item rests on: understanding happens
// once, at save time, and enforcement re-reads only what understanding produced.
//
// **A condition it cannot evaluate makes the rule `ask`** (the item's own line). `unknown` is therefore not a
// failure mode to be tidied away — it is the shape that carries "I read a qualifier here and I cannot check it",
// and the judge turns that into a card rather than into a silent allow or a silent deny.
//
// A **host** and a **path** are deliberately not conditions here. In this grammar they are what a rule's object
// already is, read by `targetsOf`, and a second reading of the same words is how two halves of one rule come to
// disagree about what it covers (R7). §26.

/** The four kinds a judge can settle from facts, and the one it cannot.
 *
 *  `value` is what the fact is compared against: `friday` · `weekend` · `after:18:00` · `green` · `main` ·
 *  `full-auto`, or the owner's own words for an `unknown`.
 *
 *  `negated` means the rule binds when the fact is **false**: "merge only when tests are green" is the rule
 *  "never merge **unless** tests are green", and what it forbids is the merge on a red tree. */
export type Condition = { readonly kind: 'clock' | 'check' | 'branch' | 'mode' | 'unknown'; readonly value: string; readonly negated: boolean };

/** What the compiled form reads, so a condition survives a round trip through the stored text: every rule is
 *  kept as the sentence the owner was shown, and the judge re-reads that sentence rather than a second field
 *  nothing displays (R7). */
export const conditionText = (c: Condition): string => {
  const when = c.negated ? 'unless' : 'when';
  if (c.kind === 'clock') return clockText(c.value);
  if (c.kind === 'check') return `${when} tests are ${c.value}`;
  if (c.kind === 'branch') return `${when} on ${c.value}`;
  if (c.kind === 'mode') return `${when} in ${c.value}`;
  return `${when} ${c.value}`;
};

const AFTER = 'after:';
const BEFORE = 'before:';

const clockText = (value: string): string => {
  if (value.startsWith(AFTER)) return `after ${value.slice(AFTER.length)}`;
  if (value.startsWith(BEFORE)) return `before ${value.slice(BEFORE.length)}`;
  if (value === 'night') return 'at night';
  return `on ${value}s`;
};

/** The weekdays, in the order `Date.getDay()` counts them. */
export const DAYS: readonly string[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const DAY = /\b(?:on\s+)?(sun|mon|tues|wednes|thurs|fri|satur)days?\b/iu;
const WEEKEND = /\b(?:on\s+|at\s+)?(?:the\s+)?weekends?\b/iu;
const WEEKDAY = /\b(?:on\s+)?(?:the\s+)?weekdays?\b/iu;
const NIGHT = /\b(?:at\s+|during\s+the\s+)night\b/iu;
const HOURS = /\b(after|before)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/iu;
const WHEN = /\b(only\s+when|only\s+if|only\s+after|unless|when|while|if)\s+/iu;
const CHECK = /\b(?:only\s+when|only\s+if|only\s+after|unless|when|while|if)\s+(?:the\s+)?(?:tests?|ci|checks?|build|lint|typecheck)\s+(?:are\s+|is\s+|'s\s+)?(green|red|pass\w*|fail\w*)\b/iu;
const MODE = /\b(?:only\s+when|only\s+if|unless|when|while|if|in)\s+(?:in\s+)?(full[- ]auto|manual|auto[- ]edits|read[- ]only|plan)(?:\s+mode)?\b/iu;
const BRANCH = /\b(?:only\s+when|only\s+if|unless|when|while|if)\s+(?:i(?:'m|\s+am)\s+)?on\s+(?:the\s+)?(?:branch\s+)?([\w./*-]+)\b/iu;
const BRANCH_NAMED = /\bon\s+(?:the\s+)?branch\s+([\w./*-]+)\b/iu;
const UNREADABLE = /\b(?:only\s+when|only\s+if|only\s+after|unless|when|while|if)\s+(\S.*)$/iu;

/** `unless` and `only when` both mean "the rule bites on the other side of this fact". */
const NEGATIVE_WHEN = /^(?:unless|only\s+when|only\s+if|only\s+after)$/iu;
const negated = (text: string): boolean => NEGATIVE_WHEN.test(WHEN.exec(text)?.[1]?.trim() ?? '');

const HOUR_PAD = 2;
const NOON = 12;
const pad = (n: number): string => String(n).padStart(HOUR_PAD, '0');

const hoursOf = (m: RegExpExecArray): string => {
  const raw = Number(m[2]);
  const meridiem = m[4]?.toLowerCase() ?? '';
  const hour = meridiem === 'pm' && raw < NOON ? raw + NOON : meridiem === 'am' && raw === NOON ? 0 : raw;
  return `${m[1]?.toLowerCase() ?? 'after'}:${pad(hour)}:${m[3] ?? '00'}`;
};

/** Every reading, in the order a line is offered to them. A closed vocabulary first, so a bare `on fridays` is
 *  read as a clock while a bare `to main` stays the object it is; the catch-all last, and only behind an
 *  explicit `when` · `while` · `if` · `unless`, so ordinary prose is never mistaken for a qualifier. */
const READINGS: readonly { readonly re: RegExp; readonly of: (m: RegExpExecArray) => Condition }[] = [
  { re: CHECK, of: (m) => ({ kind: 'check', value: /^(?:green|pass)/iu.test(m[1] ?? '') ? 'green' : 'red', negated: negated(m[0]) }) },
  { re: MODE, of: (m) => ({ kind: 'mode', value: (m[1] ?? '').toLowerCase().replace(' ', '-'), negated: negated(m[0]) }) },
  { re: BRANCH, of: (m) => ({ kind: 'branch', value: m[1] ?? '', negated: negated(m[0]) }) },
  { re: BRANCH_NAMED, of: (m) => ({ kind: 'branch', value: m[1] ?? '', negated: false }) },
  { re: DAY, of: (m) => ({ kind: 'clock', value: DAYS.find((d) => d.startsWith((m[1] ?? '').toLowerCase())) ?? 'friday', negated: false }) },
  { re: WEEKEND, of: () => ({ kind: 'clock', value: 'weekend', negated: false }) },
  { re: WEEKDAY, of: () => ({ kind: 'clock', value: 'weekday', negated: false }) },
  { re: NIGHT, of: () => ({ kind: 'clock', value: 'night', negated: false }) },
  { re: HOURS, of: (m) => ({ kind: 'clock', value: hoursOf(m), negated: false }) },
  { re: UNREADABLE, of: (m) => ({ kind: 'unknown', value: (m[1] ?? '').trim(), negated: negated(m[0]) }) },
];

export type Split = { readonly body: string; readonly condition: Condition | null };

/** The condition a rule's body carries, and the body with it taken out — because what is left is what
 *  `targetsOf` reads, and a weekday matched as if it were a branch name is a card nobody should ever see.
 *
 *  Nothing is stripped when the body would be left empty: "on fridays" alone names no act, and a rule that
 *  forbids nothing at all is advice, not a Friday-shaped denial of everything. */
export const splitCondition = (body: string): Split => {
  for (const r of READINGS) {
    const m = r.re.exec(body);
    if (m === null) continue;
    const rest = `${body.slice(0, m.index)} ${body.slice(m.index + m[0].length)}`.replace(/\s+/gu, ' ').trim();
    if (rest !== '') return { body: rest, condition: r.of(m) };
  }
  return { body, condition: null };
};
