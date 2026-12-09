// Deterministic first (R1 §3.1) — but only for what the shape of a line settles on its own. Four rules: a slash
// command, a control line about Briefy's own tasks, a memory opener, and a mashed keyboard. **Everything else is
// chat, and the front's model decides whether it is a question or a piece of work** (2026-09-16, fix 2).
//
// This used to hold a list of eighty verbs, an opener rule, a path rule and a "check if/how/whether" rule, and it
// filed a task on any of them. "check how much more time is needed" spawned a $0.88 worker to answer a question
// the front already knew; "check if he fixed it" is a question in one repo and a task in another, and no regex
// can tell which. The costly miss is a question read as work — a worker, a worktree, real money — and the model
// reading the line is the only thing that can avoid it. The `+` dialog and a `delegate:` line still file a task
// with no model on the path (`harness/front.ts forcedKind`).
import type { TurnKind } from './events.js';
import { whereSaid } from './words.js';
import { preferenceOf } from './prefer.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** Words that carry no intent at the start of a line; stripped repeatedly before the head is read. */
const FILLER =
  /^(?:[^\p{L}\p{N}/]+|(?:okay|ok|yes|yeah|yep|no|nope|now|also|and|or|but|so|then|please|just|simply|first|firstly|meanwhile|next|before that|after that|at least|good|great|nice|perfect|cool|fine|looks good|lets|let's|can you|could you|would you|will you|can we|could we|kindly|go ahead and|you can|you should|you need to|you have to|i want you to|i want you|i want to|i need you to|i need to)\b[\s,:;-]*)+/iu;

const SLASH = /^\/[a-z]+\b(?!\/)/iu;
const COMMAND = new RegExp(`${SLASH.source}|^turn (on|off)\\b`, 'iu');

/** A line that *is* a slash command: `/model`, `/kill 3`. Never `/Users/me/repo/a.ts`, which is a path — the
 *  slash straight after the word says so. One owner for the shape (R7): the router reads it here, and the
 *  verifier asks the same question of a task's brief. */
export const isSlashCommand = (text: string): boolean => SLASH.test(text.trim());

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;
const DELEGATE_PREFIX = /^delegate:\s*/iu;

/** Words that only greet or thank. Whole words, and the line must be made of nothing else. */
const SOCIAL =
  /^(?:(?:he+y+|hi+|hello+|hiya|yo|howdy|good\s+(?:morning|afternoon|evening|night|day)|thanks|thank\s+you|thx|cheers|bye|goodbye|there|briefy|how\s+are\s+you|how\s+is\s+it\s+going|how['’]s\s+it\s+going|what['’]s\s+up)\b[^\p{L}\p{N}]*)+$/iu;

/** **A line with no work in it**: a greeting, a thank-you, or nothing but filler ("ok", "yes please"). "Hey", sent
 *  from the phone's `New task` box, was filed as task #4808 — a worktree, a branch and a brief that read "Hey / Done
 *  when: the change is committed" (the owner, 2026-11-23). No door files such a line: `+` and `delegate:` ask for a
 *  piece of work, and there is none here to do. Narrow on purpose — one word of anything else and the line is work
 *  again, the box's to file or the model's to read. */
export const saysNoWork = (text: string): boolean => {
  // The line and its filler-stripped head, as the memory openers are read: "good" is filler, and "good morning" is not.
  const raw = text.trim().replace(DELEGATE_PREFIX, '');
  const head = raw.replace(FILLER, '');
  return head === '' || SOCIAL.test(head) || SOCIAL.test(raw);
};

/** A line that asks to be kept, in so many words: `remember …`, `note that …`, `note: …`, `rule: …`. The whole line is
 *  the fact, so where it matches is where it starts.
 *
 *  **Nothing else a line opens on makes it memory** (walk 8, 2026-12-09). "always", "never", "i prefer", "from now
 *  on", "please don't" and a dozen more openers did, with no model on the path: "from now on: buttons that delete or
 *  undo things must be red. remember that as a rule" was kept as it stood — the colon and the asking words too — as
 *  feedback for every repo, and answered "kept m18". Those lines are the model's now, like any other: it keeps what
 *  should be kept with `remember`, in clean words, and says so. A line that compiles to something an enforcer holds
 *  is still a rule with no model on the path (`memory/own-words.ts asMemory`), and so is a preference (`prefer.ts`).
 *
 *  `note:` and `rule:` carry their own boundary, because they already end on one: a word boundary after a colon
 *  demands a *word* character next, so `rule: never push to main`, written with the space everyone types, matched
 *  nothing, and was answered as chat, the fact never kept (bugs.md, R27 2026-09-05). */
const MEMORY_OPENS = /^(remember|note that)\b|^(?:note|rule):/iu;
const URL = /https?:\/\/\S+/iu;

const isMemory = (raw: string, head: string): boolean =>
  // Both the line and its filler-stripped head, anchored either way: an asking word can only ever lead, never be found
  // trailing behind work. "In this project, remember …" leads with where the fact holds, so the opener is read past those
  // words too (task rows 91, 93) — and a preference ("no co-author lines", "new rules apply to this project") is a rule
  // however it opens (`prefer.ts`), read whole too: "no" is filler to the head.
  !URL.test(raw) && (MEMORY_OPENS.test(head) || MEMORY_OPENS.test(raw) || MEMORY_OPENS.test(whereSaid(head).line) || preferenceOf(raw) !== null || preferenceOf(head) !== null);

/** **A correction of the last edit** (S47/S67/S108): "Not that edit: …", "undo that change", "that edit was wrong". It
 *  asks for that edit to be undone or redone, once — never for a standing rule. Read as one, "Not that edit: keep the
 *  retry loop" became the rule "never that edit: keep the retry loop", and a reversal offered as a standing line would
 *  make it permanent. "that", "this" or "the/your last" before the edit is what makes it about the last one. */
const LAST_EDIT = String.raw`(?:that|this|the\s+last|your\s+last)\s+(?:edit|change|commit|diff|fix)s?\b`;
const CORRECTION = new RegExp(String.raw`^(?:not\s+(?:like\s+)?${LAST_EDIT}|(?:undo|revert|roll\s+back|back\s+out)\s+${LAST_EDIT}|${LAST_EDIT}\s+(?:is|was)\s+(?:wrong|not\s+(?:it|right|what\s+i\s+(?:asked|meant|wanted))))`, 'iu');

/** What a correction of the last edit says after it ("Not that edit: never touch the lockfile" → "never touch the
 *  lockfile"), `''` when nothing, or null for a line that is not one. One reading (R7): the router keeps the line out
 *  of memory, the rule readers out of the rules (`own-words.ts standingLine`, `learned.ts oneOff`), and the chips ask
 *  once about what follows it (`ui/offer.ts`). */
export const correctionRest = (text: string): string | null => {
  const raw = text.trim();
  const head = raw.replace(FILLER, '');
  const m = CORRECTION.exec(head) ?? CORRECTION.exec(raw);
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
  const raw = text.trim();
  const m = UNSURE_KIND.exec(raw.replace(FILLER, '')) ?? UNSURE_KIND.exec(raw);
  const rest = m === null ? '' : m.input.slice(m[0].length).trim();
  return rest === '' ? null : rest;
};

const beforeModel = (raw: string, head: string): Route | null => {
  if (COMMAND.test(raw)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw) && !saysNoWork(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  // `# never push to main`: a correction filed as a constraint, in one keystroke (M12.3, the screens' sigil). A `#`
  // right against a digit is a task's number, never the sigil: "#188 is done. Once its review is clean, merge it"
  // was kept as standing rule #618, and its echo dropped the `#` (S19, 2026-10-14). `# 188 …`, spaced, is still one.
  if (/^#(?!\d)\s*\S/u.test(raw)) return { kind: 'memory', rule: 'hash-sigil' };
  // Before the memory openers: a correction of the last edit is the model's to carry out, never a rule (S47/S67/S108).
  if (correctionRest(raw) !== null) return { kind: 'chat', rule: 'correction' };
  if (unsureKindRest(raw) !== null) return { kind: 'memory', rule: 'unsure-kind' };
  if (isMemory(raw, head)) return { kind: 'memory', rule: 'memory-phrase' };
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
  const line = text.trim().replace(FILLER, '');
  const m = CONTROL.exec(line) ?? BARE_CONTROL.exec(line);
  if (!m) return null;
  const [, verb = '', id] = m;
  const name = verb.toLowerCase() === 'pause' ? '/pause' : verb.toLowerCase() === 'resume' || verb.toLowerCase() === 'unpause' ? '/resume' : '/kill';
  return `${name} ${id ?? 'all'}`;
};

const control = (head: string): Route | null => (CONTROL.test(head) ? { kind: 'command', rule: 'task-control' } : BARE_CONTROL.test(head) ? { kind: 'command', rule: 'bare-control' } : null);

const WORD_MIN_CHARS = 3;
const CONSONANT_RUN = /[^aeiouy\W\d_]{5,}/iu;
/** A vowel-less token this short is an acronym or a command, not a mashed keyboard: `npm`, `tsc`, `ssh`, `sql`,
 *  `css`, `tls`, `csrf`. They are what this repo is *about*, and a line of them was answered with "I could not
 *  read that as anything" (R20 review). */
const ACRONYM_MAX_CHARS = 4;
const VOWEL = /[aeiouy]/iu;
const WORDS = /[\p{L}']+/gu;

/** The vowel and consonant tests below read Latin letters and nothing else, so they may only judge Latin words.
 *  Every token of another script scored as unpronounceable, and since the rule asks whether *every* token does,
 *  a whole line of Russian, Chinese, Japanese or Thai was answered "I could not read that as anything" — chat,
 *  task, memory and goal all unreachable, in those languages, for every line (measured 2026-09-04, R27). */
const LATIN_WORD = /^[a-z']+$/iu;

/** A token nobody types on purpose: no vowel at all, or five consonants in a row. Deliberately narrow — every
 *  other rule has already declined by the time this is asked, and a real word must never be caught. */
const notAWord = (token: string): boolean => LATIN_WORD.test(token) && token.length >= WORD_MIN_CHARS && ((!VOWEL.test(token) && token.length > ACRONYM_MAX_CHARS) || CONSONANT_RUN.test(token));

/** Anything unrecognised used to fall through to a full model turn, which answered a mashed keyboard with a
 *  confident paragraph (§13, complaint 12). If every word in the line is unpronounceable, say so instead. */
const gibberish = (raw: string): Route | null => {
  const tokens = [...raw.matchAll(WORDS)].map((m) => m[0]).filter((w) => w.length >= WORD_MIN_CHARS);
  return tokens.length > 0 && tokens.every(notAWord) ? { kind: 'unknown', rule: 'no-word' } : null;
};

/** `default` is not a residue any more: it is where a question and a piece of work both go, to be told apart by
 *  the front's model, which has `delegate` for the one and an answer for the other. */
export const route = (input: string): Route => {
  const raw = input.trim();
  const head = raw.replace(FILLER, '');
  return beforeModel(raw, head) ?? control(head) ?? gibberish(raw) ?? { kind: 'chat', rule: 'default' };
};
