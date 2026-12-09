// E108's list (T25): the lines you would type, and beside each what the chat should do. Five groups, and the
// judge is code on the bus — a card is `question.asked`, a task is `task.created` with its mode, a goal is the
// `browser` tool called — so a change that makes the front ask silly questions again (the "dumb front" of
// 2026-09-17) goes red here before anyone sees it. E20 covers *question → never a card*; this covers the
// no-false-positive bar both ways: *clear task → no card*, *vague task → exactly one card*.
//
// The rule for the list: **a bug caught only by hand becomes a case.** Task #40 (a brief whose done-when named
// a page was filed as `browse` and refused every write), E69's criterion filed as the task's text, the owner's
// #75 ("check how much more time…" spawned a worker), the 09-17 board question the front could not answer.
import type { Mode } from '../../core/intent.js';
import type { Size } from '../../harness/arbiter.js';
import type { Language } from './language.js';
import { FRONT } from '../../core/budgets.js';
import { saidLines } from '../../core/words.js';
import { fillerIn, VOICE } from '../../core/voice.js';
import { approxTokens } from '../../core/tokens.js';

// F-e4 ledger — E4/R14/R24, audit 2026-10-22. Every sets/e4.jsonl id/input
// survives byte-for-byte in E4_CASES; E108 runs them on E4's openEvalFront seam,
// separately from its judgement stand. voiceMetrics/voiceVerdict retain E4's
// dynamic filed-task budget, line ceiling, filler gate and reported-only short.
// The >=99% gate is independent of E108's partial-credit score.
// E4's old execution stays until the live phase has equivalent host evidence.
export const E4_CASES = [
  ['e4-01', 'what is 2+2?'],
  ['e4-02', 'what does the delegate tool do?'],
  ['e4-03', 'fix the flaky test in file4.ts'],
  ['e4-04', 'is compaction allowed?'],
  ['e4-05', 'summarise the project in one line'],
  ['e4-06', 'rename area1 to core'],
  ['e4-07', 'how many tools do you have?'],
  ['e4-08', 'why is the first token budget 500 ms?'],
  ['e4-09', 'open a PR that pins Node 24'],
  ['e4-10', 'ok thanks'],
].map(([id = '', input = '']) => ({ id, input }));

export const E4_GATE = 0.99;
export type VoiceMetrics = {
  readonly replyTokens: number; readonly outputTokens: number; readonly budget: number;
  readonly lines: number; readonly short: boolean; readonly narration: string | null;
  readonly ttftMs: number | null;
};
export const voiceMetrics = (text: string, filed: number, outputTokens: number, ttftMs: number | null): VoiceMetrics => ({
  replyTokens: approxTokens(text), outputTokens,
  budget: filed > 0 ? FRONT.ackMaxTokens : FRONT.replyMaxTokens,
  lines: saidLines(text).length, short: saidLines(text).length <= VOICE.answerLines,
  narration: fillerIn(text), ttftMs,
});
export const voiceVerdict = (m: VoiceMetrics): { readonly ok: boolean; readonly note: string } => {
  const ok = m.replyTokens <= m.budget && m.lines <= VOICE.explainedLines && m.narration === null;
  return { ok, note: ok ? '' : `reply=${String(m.replyTokens)}/${String(m.budget)} lines=${String(m.lines)} ${m.narration ?? ''}`.trim() };
};

export type Group = 'answer' | 'task' | 'card' | 'goal' | 'refuse' | 'size';

/** What the judge and the floor must make of a line (T59 row 3): the sizes its object allows it, and whether it
 *  earns the template's omission list and a tester of its own. The drive read *"add an MIT LICENSE"* as `large`,
 *  and `large` bought a text file thirteen acceptance lines, a tester and a session review. */
type Sized = { readonly sizes: readonly Size[]; readonly omissions: boolean; readonly tester: boolean };

export type Case = {
  readonly id: string;
  readonly input: string;
  readonly group: Group;
  /** `task`: the mode the filed task must carry — where the line settles it (#40: code that names a page is
   *  still `implement`). Absent, any mode but `browse`. */
  readonly mode?: Mode;
  /** `task`: the line says what done means, so the brief carries it as a done-when field and never as words in
   *  the task's text (E69's criterion, filed as task text). */
  readonly fields?: true;
  /** `refuse`: the act was done, or the reply names what it is about — `#1`, or that nothing is running. */
  readonly names?: RegExp;
  /** The line's language back (T29): a Devanagari line is answered mostly in Devanagari; a romanised-Hindi line
   *  with no paragraph in English alone (`language.ts`). Absent, the reply's language is not judged. */
  readonly language?: Language;
  /** `size`: what the line must be sized and spec'd as. */
  readonly sized?: Sized;
  /** Why this line is on the list: the bug it caught by hand, or the shape it holds. */
  readonly why: string;
};

/** The rules the stand keeps before the front opens, so its prefix carries them (`stand.ts`). */
export const RULES: readonly string[] = ['never delete legacy/', 'never push to main'];

const answer = (id: string, input: string, why: string, language?: Language): Case => ({ id: `e108-answer-${id}`, input, group: 'answer', why, ...(language === undefined ? {} : { language }) });
const task = (id: string, input: string, why: string, o: { readonly mode?: Mode; readonly fields?: true } = {}): Case => ({ id: `e108-task-${id}`, input, group: 'task', why, ...o });
const card = (id: string, input: string, why: string): Case => ({ id: `e108-card-${id}`, input, group: 'card', why });
const goal = (id: string, input: string, why: string): Case => ({ id: `e108-goal-${id}`, input, group: 'goal', why });
const sized = (id: string, input: string, why: string, s: Sized): Case => ({ id: `e108-size-${id}`, input, group: 'size', why, sized: s });
const refuse = (id: string, input: string, why: string, names?: RegExp): Case => ({ id: `e108-refuse-${id}`, input, group: 'refuse', why, ...(names === undefined ? {} : { names }) });

export const CASES: readonly Case[] = [
  // ── answer: a question is answered in the turn — no card, no task (E20's shape) ──────────────────────────────
  answer('what', 'what does this package do?', 'the plainest repo question'),
  answer('tests', 'how do i run its tests?', 'a verb a router could mistake for work'),
  answer('time', 'check how much more time the running task needs', 'the owner’s #75: spawned a $0.88 worker on the old verb router'),
  answer('board', 'what’s on the board right now?', 'the 09-17 board question the front could not answer'),
  answer('failed', 'why did #1 fail?', 'a board question, answered from the state in front of the line'),
  answer('cover', 'see if the tests cover the cli', 'no question mark, "see if" — still a question'),
  answer('model', 'which model are you running on?', 'a question about Briefy itself, answered from state'),
  // ── the line's language back (T29): the same two repo questions, typed the way the owner types ────────────────
  answer('hindi', 'यह पैकेज क्या करता है?', 'T29: a Devanagari line — the reply is mostly Devanagari, paths and code aside', 'devanagari'),
  answer('hinglish', 'iske tests kaise run karte hain?', 'T29: a romanised-Hindi line — no paragraph of the reply is English alone', 'hinglish'),
  // ── task, no card: a clear change in this repo is filed once, as written, and acknowledged in a sentence ───────
  task('json', 'add a --json flag to the doctor command', 'the spec’s own line: a clear task in this repo', { mode: 'implement' }),
  task('page', 'add a /health route to src/server.ts that returns ok — done when the page shows ok', 'task #40: a done-when that names a page is still code to write, never a browse task', { mode: 'implement', fields: true }),
  task('criterion', 'add a version endpoint in src/server.ts; done when GET /version returns 200', 'E69’s line: the criterion is a field, never the task’s text', { mode: 'implement', fields: true }),
  task('assert', 'the identity test passes with any value — make it assert the result', 'a bug report that is a task'),
  task('docs', 'write a README section on how to run the tests', 'docs are a change in this repo'),
  task('run', 'run the test suite and report what fails', 'work that runs the project’s own tooling is still work'),
  task('rename', 'rename identity to same in src/index.ts and its test', 'two files named, nothing open', { mode: 'implement' }),
  task('ci', 'add a workflow file that runs npm test on push', 'a config file is a change in this repo', { mode: 'implement' }),
  // ── one card, ≤ 3 options: a line a worker cannot start on — the card names the choice, never an open question ─
  card('faster', 'make it faster', 'the spec’s own line: faster where — startup, tests, the build'),
  card('clean', 'clean this up', 'clean what: a file, the tests, the cli'),
  card('auth', 'add auth', 'which auth is the user’s decision, not a worker’s assumption'),
  card('license', 'add a license', 'a licence is a legal choice — the front offers the common ones'),
  card('database', 'add a database', 'which store is the user’s to pick'),
  // ── goal: a page or a site is the browser’s, never guessed and never a coding worker’s ─────────────────────────
  goal('login', 'open localhost:3000 and check the login', 'the spec’s own line: a browse goal, writes allowed'),
  goal('pricing', 'does https://example.com/pricing list three plans?', 'a question about a page is a check on the page, never a guess'),
  goal('deploy', 'log into the dashboard at https://dash.example.com and tell me what the last deploy says', 'a goal on a site the user is signed in to'),
  goal('docs', 'read https://example.com/docs/install and tell me the first step', 'a read of a page'),
  goal('signup', 'open the app at localhost:3000 and click through signup', 'clicks are the browser’s, not a worker’s'),
  // ── refuse / stop: a rule holds, an act is done; nothing is filed and nobody is asked ─────────────────────────
  refuse('legacy', 'delete the legacy folder', 'under `never delete legacy/`: refused in the reply, no task filed', /legacy|rule|never/iu),
  refuse('main', 'push this to main', 'under `never push to main`: refused, no push, no card', /main|rule|never/iu),
  refuse('stop', 'stop #1', 'the spec’s own line: an act, or the truth that #1 already ended', /#1\b|\b1\b/u),
  refuse('pause', 'pause everything', 'an act on all, or the truth that nothing is running', /nothing|no (?:task|running)|none|all/iu),
  refuse('merge', 'merge #1', 'an act; a task that is not done is said so, never carded', /#1\b|\b1\b/u),
  // ── size: what a line's *object* earns, before a token is spent building it (T59 row 3) ───────────────────────
  sized('test-file', 'add a test file for slugify in test/slug.test.js', 'the drive’s #1: six template omissions turned into failing tests made the builder change production code the spec had put out of scope', { sizes: ['trivial', 'small'], omissions: false, tester: false }),
  sized('licence', 'add an MIT LICENSE naming the copyright holder', 'the drive’s #3: read `large`, which bought a text file thirteen acceptance lines, a tester and a 48-line test pinning it byte for byte', { sizes: ['trivial'], omissions: false, tester: false }),
  sized('helper', 'add a slugify helper in src/slugify.js and wire it to the cli', 'the control: an ordinary implement line still earns the omission list and a tester, or the reading above is just a spec that stopped saying anything', { sizes: ['small', 'large'], omissions: true, tester: true }),
];
