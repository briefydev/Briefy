// Deterministic first (R1 §3.1) — but only for what the shape of a line settles on its own: a slash command, the
// `delegate:` prefix, the `#` sigil, a control line about Briefy's own tasks, and a memory opener. **Everything else is
// chat, and the front's model decides whether it is a question, a greeting or a piece of work** (2026-09-16, fix 2) —
// a mashed keyboard and a "hey" too: no list of greetings, filler words or unpronounceable letters reads them first.
//
// This used to hold a list of eighty verbs, an opener rule, a path rule and a "check if/how/whether" rule, and it
// filed a task on any of them. "check how much more time is needed" spawned a $0.88 worker to answer a question
// the front already knew; "check if he fixed it" is a question in one repo and a task in another, and no regex
// can tell which. The costly miss is a question read as work — a worker, a worktree, real money — and the model
// reading the line is the only thing that can avoid it. The `+` dialog and a `delegate:` line still file a task
// with no model on the path (`harness/front-actions.ts forcedKind`).
import type { TurnKind } from './events.js';
import { whereSaid } from './words.js';
import { preferenceOf } from './prefer.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** The shape of a slash command: `/model`, `/kill 3`. Never `/Users/me/repo/a.ts`, which is a path — the slash straight
 *  after the word says so. */
const SLASH = /^\/[a-z]+\b(?!\/)/iu;
const COMMAND = new RegExp(`${SLASH.source}|^turn (on|off)\\b`, 'iu');

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;

/** A line that asks to be kept, in so many words: `remember …`, `note that …`, `note: …`, `rule: …`. The whole line is
 *  the fact, so where it matches is where it starts.
 *
 *  **Nothing else a line opens on makes it memory** (walk 8, 2026-12-09). "always", "never", "i prefer", "from now
 *  on", "please don't" and a dozen more openers did, with no model on the path: "from now on: buttons that delete or
 *  undo things must be red. remember that as a rule" was kept as it stood — the colon and the asking words too — as
 *  feedback for every repo, and answered "kept m18". Those lines are the model's now, like any other: it keeps what
 *  should be kept with `remember`, in clean words, and says so — a line that compiles to a rule too, since the
 *  developer drive of 2026-12-10 (a question was kept as one). A preference is still a rule with no model (`prefer.ts`).
 *
 *  `note:` and `rule:` carry their own boundary, because they already end on one: a word boundary after a colon
 *  demands a *word* character next, so `rule: never push to main`, written with the space everyone types, matched
 *  nothing, and was answered as chat, the fact never kept (bugs.md, R27 2026-09-05). */
const MEMORY_OPENS = /^(remember|note that)\b|^(?:note|rule):/iu;
const URL = /https?:\/\/\S+/iu;

const isMemory = (raw: string): boolean =>
  // Anchored: an asking word can only ever lead, never be found trailing behind work. "In this project, remember …"
  // leads with where the fact holds, so the opener is read past those words too (task rows 91, 93) — and a preference
  // ("no co-author lines", "new rules apply to this project") is a rule however it opens (`prefer.ts`).
  !URL.test(raw) && (MEMORY_OPENS.test(raw) || MEMORY_OPENS.test(whereSaid(raw).line) || preferenceOf(raw) !== null);

/** **A correction of the last edit** (S47/S67/S108): "Not that edit: …", "undo that change", "that edit was wrong". It
 *  asks for that edit to be undone or redone, once — never for a standing rule. Read as one, "Not that edit: keep the
 *  retry loop" became the rule "never that edit: keep the retry loop", and a reversal offered as a standing line would
 *  make it permanent. "that", "this" or "the/your last" before the edit is what makes it about the last one. */
const LAST_EDIT = String.raw`(?:that|this|the\s+last|your\s+last)\s+(?:edit|change|commit|diff|fix)s?\b`;
const CORRECTION = new RegExp(String.raw`^(?:not\s+(?:like\s+)?${LAST_EDIT}|(?:undo|revert|roll\s+back|back\s+out)\s+${LAST_EDIT}|${LAST_EDIT}\s+(?:is|was)\s+(?:wrong|not\s+(?:it|right|what\s+i\s+(?:asked|meant|wanted))))`, 'iu');

/** What a correction of the last edit says after it ("Not that edit: never touch the lockfile" → "never touch the
 *  lockfile"), `''` when nothing, or null for a line that is not one. One reading (R7): the router keeps the line out
 *  of memory, the rule readers out of the rules (`own-words.ts standingLine`, `learned.ts toldOnce`), and the chips ask
 *  once about what follows it (`ui/offer.ts`). */
export const correctionRest = (text: string): string | null => {
  const m = CORRECTION.exec(text.trim());
  return m === null ? null : m.input.slice(m[0].length).replace(/^[\s,:;.!—–-]+/u, '').trim();
};

/** **A memory line unsure of its own kind** (S47/S67/S108, "when unsure, ask once"): "Not sure whether this is a rule or
 *  a fact: spend up to $200 a day" went to the model as chat, and nothing asked which. Two kinds, "or" between them,
 *  then the line. */
const KIND_WORD = String.raw`(?:an?\s+)?(?:rule|fact|preference)`;
const UNSURE_KIND = new RegExp(String.raw`^(?:(?:remember|note)\b[\s,:]*)?(?:(?:i\s*['’]?m\s+|i\s+am\s+)?(?:not\s+sure|unsure)\s+(?:whether|if)\s+(?:this|it)\s+(?:is|should\s+be)\s+|(?:is|should)\s+(?:this|it)\s+(?:be\s+)?)?${KIND_WORD}\s+or\s+${KIND_WORD}\s*[?:.,;—–-]+\s*`, 'iu');

/** The line past its doubt ("spend up to $200 a day"), or null for a line with none or nothing after it. One reading
 *  (R7): the router keeps it as memory, the keeper asks which kind instead of keeping it (`memory/keep.ts`), and the
 *  chips answer (`ui/offer.ts`). */
export const unsureKindRest = (text: string): string | null => {
  const m = UNSURE_KIND.exec(text.trim());
  const rest = m === null ? '' : m.input.slice(m[0].length).trim();
  return rest === '' ? null : rest;
};

const beforeModel = (raw: string): Route | null => {
  if (COMMAND.test(raw)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  // `# never push to main`: a correction filed as a constraint, in one keystroke (M12.3, the screens' sigil). A `#`
  // right against a digit is a task's number, never the sigil: "#188 is done. Once its review is clean, merge it"
  // was kept as standing rule #618, and its echo dropped the `#` (S19, 2026-10-14). `# 188 …`, spaced, is still one.
  if (/^#(?!\d)\s*\S/u.test(raw)) return { kind: 'memory', rule: 'hash-sigil' };
  // Before the memory openers: a correction of the last edit is the model's to carry out, never a rule (S47/S67/S108).
  if (correctionRest(raw) !== null) return { kind: 'chat', rule: 'correction' };
  if (unsureKindRest(raw) !== null) return { kind: 'memory', rule: 'unsure-kind' };
  if (isMemory(raw)) return { kind: 'memory', rule: 'memory-phrase' };
  return null;
};

/** Words to Briefy about its own tasks, never work for a worker: "stop all tasks" was delegated as a task, ran
 *  for $0.41 and was reviewed for $0.51 (the owner, 2026-09-02). Narrow on purpose, because the command it becomes
 *  asks no confirmation: a control verb, then Briefy's own words for its work — all or every task or worker, the
 *  tasks or the workers, everything — or one task by number. "stop the server", "kill the job", "pause the
 *  session" are the developer's own app, and stay what they were (R20 review). */
/** `now`, `please`, `right now` — what a person adds when they mean it. The line used to have to end on the
 *  object, so "stop all tasks now" missed this, fell through to the verb rule, and *filed a task* called "stop
 *  all tasks now" (R27, 2026-09-04). The panic word must never start a worker. */
const CONTROL_TAIL = /(?:\s+(?:right\s+)?(?:now|please|immediately|asap|already))*\s*[.!]*$/u.source;
const CONTROL = new RegExp(`^(stop|kill|cancel|halt|abort|pause|resume|unpause)\\s+(?:(?:all|every)\\s+(?:the\\s+)?(?:running\\s+)?(?:tasks?|workers?)|the\\s+(?:running\\s+)?(?:tasks|workers)|everything|(?:task\\s+)?#?(\\d+))${CONTROL_TAIL}`, 'iu');
/** The verb on its own, with nothing after it. "stop" filed a task called "stop" and spawned a worker to do it.
 *  It is not work and it is not a question: it is the developer reaching for the brake, so it lands on the
 *  control command and the command says what it stopped. */
const BARE_CONTROL = new RegExp(`^(stop|kill|cancel|halt|abort|pause|resume|unpause)${CONTROL_TAIL}`, 'iu');

/** The slash command a control line means — `/kill all`, `/pause 12`, `/resume 7` — or null when it is not one. */
export const controlCommand = (text: string): string | null => {
  const line = text.trim();
  const m = CONTROL.exec(line) ?? BARE_CONTROL.exec(line);
  if (!m) return null;
  const [, verb = '', id] = m;
  const name = verb.toLowerCase() === 'pause' ? '/pause' : verb.toLowerCase() === 'resume' || verb.toLowerCase() === 'unpause' ? '/resume' : '/kill';
  return `${name} ${id ?? 'all'}`;
};

const control = (line: string): Route | null => (CONTROL.test(line) ? { kind: 'command', rule: 'task-control' } : BARE_CONTROL.test(line) ? { kind: 'command', rule: 'bare-control' } : null);

/** `default` is not a residue any more: it is where a question and a piece of work both go, to be told apart by
 *  the front's model, which has `delegate` for the one and an answer for the other. */
export const route = (input: string): Route => {
  const raw = input.trim();
  return beforeModel(raw) ?? control(raw) ?? { kind: 'chat', rule: 'default' };
};
