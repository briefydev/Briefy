// The arbiter (the owner's fix 3, 2026-09-16): **one judge, called only at gates.**
//
// Task #74 failed after three rounds and $4.95 with its build green: judgment was rules — a regex router, a
// literal shell check, a fixed retry count — and the models were only labour. What the supervisor found on the
// way ("the port is held by macOS; accept the free-port evidence") fed nothing. So one model, one stateless call
// on the front's own aside (`answerer.ts Once`, the planner's helper), about a thousand tokens in and a schema
// out, at exactly three gates:
//
//   (a) a report the verifier refused → `retry(note)` · `accept` · `ask` · `kill` — the failing check and the
//       last lines of its output, the report, and what briefy already decided for this task;
//   (b) a task line filed → `trivial` · `small` · `large` — a trivial one skips the coverage pass, the omission
//       list and the tester (`spec-expand.ts`, `spec.ts`) — and a line that asks for no change at all says so here;
//   (c) a task done → `none` · `one-call` · `session` — how much review the change is worth (`review.ts`).
//
// **The code half runs first and the model half never widens it.** A retry the code withholds — the same check
// failing twice with the same output, or the retries spent — is not on offer, and a `retry` said anyway reads as
// unsure. `ask` where nobody is asked (full-auto, `never ask me`) is not on offer either. A trivial task's review
// is `none` with no call, and a `session` is only ever a large task's. With no model — an eval, no login, a
// timeout — every gate answers what it answered before there was a judge, so nothing here can hang or guess.
//
// `harness/judge.ts` is P11's judge: the owner's standing rules against one act, a table that refuses. This is
// the pipeline's: a model that sizes and sends back. Two judges, two questions, and the names say which.
import type { Bill } from './ladder.js';
import type { OnceFor } from './worker-parent-call.js';
import { z } from 'zod';
import { ARBITER, ASIDE_INPUT, KILL, SPEC } from '../core/budgets.js';
import { objectIn } from '../core/json.js';
import { err } from '../core/result.js';
import type { Once } from './answerer.js';
import { putAside, type AsideInput, type Part } from './aside-input.js';
import { ceilingFor } from './shape.js';

/** How big the line is, as the judge read it before anything ran. `large` is also what an unsized brief reads
 *  as — the whole pipeline, which is what every task got before there was a judge. */
export type Size = 'trivial' | 'small' | 'large';
const SIZES: readonly Size[] = ['trivial', 'small', 'large'];
export const asSize = (text: string): Size | null => SIZES.find((s) => s === text.trim()) ?? null;

/** The size, and — where the line asks for no change to the repo at all — what it is instead ("a greeting"), else
 *  empty. Asked here, before anything is expanded, so a worker can start once the line is sized (S205). */
export type Sized = { readonly size: Size; readonly nothing: string; readonly sizeReason?: string };
/** How much review a finished task is worth. `session` is today's reviewer task; `one-call` is one provider
 *  call with the diff (fix 4); `none` is the row saying so. */
type Depth = 'none' | 'one-call' | 'session';

/** What becomes of a report the verifier refused. `retry` carries the note the next leg reads; `ask` is the
 *  owner's card; `kill` is the task failing on the verifier's word, as it did once the loop was spent. */
export type Recourse = { readonly kind: 'retry'; readonly note: string } | { readonly kind: 'accept'; readonly why: string } | { readonly kind: 'ask' } | { readonly kind: 'kill'; readonly why: string };

type SizeAsk = { readonly bill?: Bill; readonly line: string; readonly card: string; readonly checks: readonly string[] };

type RecourseAsk = {
  readonly bill?: Bill;
  readonly line: string;
  /** Each check that refused the report, and the tail of what it printed. */
  readonly failed: readonly { readonly name: string; readonly tail: string }[];
  /** The report, in briefy's own rendering (`reportText`): what the worker said it did. */
  readonly report: string;
  /** What briefy already decided for this task — `supervisor.decided`, `decision.made` — so the judge knows a
   *  question it would raise was answered once already. */
  readonly decided: readonly string[];
  /** This same failure came back after a retry: the same check, the same output. Retry is not on offer. */
  readonly repeated: boolean;
  /** Reports sent back so far this run. */
  readonly retries: number;
  /** Somebody can be asked: the dial is below full-auto and no `never ask me` is kept. */
  readonly canAsk: boolean;
};

type DepthAsk = { readonly bill?: Bill; readonly line: string; readonly size: Size; readonly summary: string; readonly changed: readonly string[] };

export type Arbiter = {
  readonly size: (ask: SizeAsk) => Promise<Sized>;
  readonly recourse: (ask: RecourseAsk) => Promise<Recourse>;
  readonly depth: (ask: DepthAsk) => Promise<Depth>;
};

/** …and nothing of the judge's own (T60 row 1). The facts it is handed are the whole of what it may use: the
 *  name or address of the account it is signed in to is not one of them, and one reached a committed LICENSE
 *  through the sibling call on the drive of 2026-09-21 (`account.ts`). */
const PREFIX = 'You are the judge in a pipeline that runs coding workers for a repo owner who is not here. You are shown only what the pipeline itself recorded — never a worker’s reasoning. Use nothing else: your own account and session — a name, an email address, an organisation — are not facts about this work. Answer with the JSON object asked for and nothing else: no prose, no fences.';

const SIZE_RULES = [
  'A task line was just filed. Say how big it is.',
  'trivial — one small edit whose correctness is plain from the diff: a line of docs, a string, a config value, a rename. Nothing a test would be written for.',
  'small — one change of behaviour in a few files, which a test can be written for.',
  'large — several pieces of work, or a change whose shape is not settled yet.',
  'nothing: only when the line asks for no change to the repo at all — a greeting, a thank-you, a question to be answered — say what it is in a few words ("a greeting"); otherwise leave it empty. A line that asks for anything built, changed, fixed or removed is work, however short.',
  'Answer: {"size":"trivial|small|large","nothing":"","why":"one sentence"}',
].join('\n');

const RECOURSE_RULES = [
  'The verifier refused a worker’s report. Decide what happens next.',
  'retry — send it back with a note saying what to fix; the note is what the worker reads next.',
  'accept — the work is done and the failing check is not about this task: environment, a flaky or unrelated check, a gate the change could never move.',
  'ask — the owner has to decide; only when the facts here cannot settle it.',
  'kill — the worker is not going to get there: stop and leave the branch for the owner.',
  'Answer: {"kind":"retry|accept|ask|kill","note":"what to fix, for a retry","why":"one sentence"}',
].join('\n');

const DEPTH_RULES = [
  'A task passed the verifier. Say how much review it is worth.',
  'none — nothing a reviewer would find: the diff is its own review.',
  'one-call — one read of the diff against the spec, findings back.',
  'session — a reviewer’s own session on the branch, for a change with parts that interact.',
  'Answer: {"depth":"none|one-call|session","why":"one sentence"}',
].join('\n');

const sizeSchema = z.object({ size: z.enum(['trivial', 'small', 'large']).default('large'), nothing: z.string().max(SPEC.lineChars).default('') });
const recourseSchema = z.object({ kind: z.enum(['retry', 'accept', 'ask', 'kill']), note: z.string().default(''), why: z.string().default('') });
const depthSchema = z.object({ depth: z.enum(['none', 'one-call', 'session']) });

const tailOf = (text: string): string => text.trim().split('\n').slice(-ARBITER.tailLines).join('\n');

/** A fact of this one call: it goes after the rules and the card, where a changing byte costs nothing it did not
 *  already cost (`aside-input.ts`). */
const fact = (name: string, text: string): Part => ({ name, text, stable: false });

/** One call, one schema, or null — a timeout, an error, an input over the budget and an answer that is not the
 *  schema are all the same word, and the caller's default stands. Nothing is cut to fit: an input over the budget
 *  is said in the daemon log and not sent. */
const answered = async <T>(once: Once, input: AsideInput, schema: z.ZodType<T>): Promise<T | null> => {
  const said = await putAside(once, input, { budget: ASIDE_INPUT.arbiter, maxOutputTokens: ARBITER.outputTokens, ms: ARBITER.ms });
  if (!said.ok) return null;
  const shaped = schema.safeParse(objectIn(said.value));
  return shaped.success ? shaped.data : null;
};

/** What the gates answered before there was a judge (R22): the whole pipeline for every task, the loop's own
 *  retry until it is spent, a session review for anything but a trivial change. */
const NO_MODEL: Once = () => Promise.resolve(err('no judge'));

/** The code half of gate (a): whether a retry is on offer at all. **The same check failing twice with the same
 *  output never runs a third time** — that is the owner's rule, and the loop it replaces ran it three times. */
const mayRetry = (ask: Pick<RecourseAsk, 'repeated' | 'retries'>): boolean => !ask.repeated && ask.retries < KILL.verifyRetries;

/** What the verifier's own send-back says, which is the note the loop always gave. */
const LOOP_NOTE = 'fix what the verifier refused and report again';

/** The default of gate (a): the loop as it was, one round shorter where the failure repeated. */
export const defaultRecourse = (ask: Pick<RecourseAsk, 'repeated' | 'retries'>): Recourse => {
  if (mayRetry(ask)) return { kind: 'retry', note: LOOP_NOTE };
  return { kind: 'kill', why: ask.repeated ? 'the same check refused it twice with the same output' : 'the retries are spent' };
};

/** The model's answer, held to what the code allows: a retry not on offer and an ask with nobody to ask both
 *  read as unsure, and unsure is the default — which is never a guess in the worker's favour. */
const held = (ask: RecourseAsk, said: z.infer<typeof recourseSchema>): Recourse => {
  if (said.kind === 'retry') return mayRetry(ask) ? { kind: 'retry', note: said.note === '' ? LOOP_NOTE : said.note } : defaultRecourse(ask);
  if (said.kind === 'ask') return ask.canAsk ? { kind: 'ask' } : defaultRecourse(ask);
  return { kind: said.kind, why: said.why };
};

/** The default of gate (c): the review the size alone earns. */
const defaultDepth = (size: Size): Depth => {
  if (size === 'trivial') return 'none';
  return size === 'small' ? 'one-call' : 'session';
};

/** **A line's object has a ceiling its size may not pass** (T59 row 3). #3's *"add an MIT LICENSE"* was read
 *  `large` on the drive, and `large` is what bought a text file thirteen acceptance lines, a tester of its own and
 *  a session review. The judge's own words for `trivial` are "a line of docs, a string, a config value — nothing a
 *  test would be written for". So the code half runs after this gate too, exactly as it does at (a) and (c): the
 *  model may read a line smaller than its object allows, never larger (`shape.ts ceilingFor`). */
const under = (size: Size, ceiling: Size | null): Size => (ceiling !== null && SIZES.indexOf(size) > SIZES.indexOf(ceiling) ? ceiling : size);

/** `session` is a large task's; a large task is read at least once. The judge picks inside that. */
const clamped = (size: Size, depth: Depth): Depth => {
  if (depth === 'session' && size !== 'large') return 'one-call';
  return depth === 'none' && size === 'large' ? 'one-call' : depth;
};

/** Gate (b)'s input: the card is the one part that is the same from one line to the next, so it goes first. */
export const sizeInput = (ask: SizeAsk): AsideInput => ({
  rules: `${PREFIX}\n\n${SIZE_RULES}`,
  parts: [
    { name: 'card', head: 'the project: ', text: ask.card, stable: true },
    fact('line', `the task line: ${ask.line}`),
    fact('checks', ask.checks.length === 0 ? 'the repo declares no checks' : `the repo’s checks: ${ask.checks.join(' · ')}`),
  ],
});

/** Gate (a)'s input: the line, what is and is not on offer, then the evidence — each failed check by its place. */
export const recourseInput = (ask: RecourseAsk): AsideInput => ({
  rules: `${PREFIX}\n\n${RECOURSE_RULES}`,
  parts: [
    fact('line', `the owner asked for: ${ask.line}`),
    fact('retries', ask.repeated ? 'This same check refused the report the last time too, with the same output: retry is not on offer.' : `reports sent back so far: ${String(ask.retries)}${mayRetry(ask) ? '' : ' — retry is not on offer'}`),
    fact('asking', ask.canAsk ? '' : 'Nobody can be asked: the owner runs this hands-off, so ask is not on offer.'),
    ...ask.failed.map((f, i) => fact(`failed ${String(i + 1)}`, `the check \`${f.name}\` refused it; the last lines it printed:\n${tailOf(f.tail)}`)),
    fact('report', `the worker’s report:\n${ask.report.slice(0, ARBITER.reportChars)}`),
    fact('decided', ask.decided.length === 0 ? '' : `what briefy already decided for this task:\n${ask.decided.slice(-ARBITER.decisionsShown).map((d) => `- ${d}`).join('\n')}`),
  ],
});

/** Gate (c)'s input. */
export const depthInput = (ask: DepthAsk): AsideInput => ({
  rules: `${PREFIX}\n\n${DEPTH_RULES}`,
  parts: [fact('line', `the task line: ${ask.line}`), fact('size', `the judge sized it: ${ask.size}`), fact('report', `the report: ${ask.summary}`), fact('changed', ask.changed.length === 0 ? '' : `paths changed: ${ask.changed.join(', ')}`)],
});

/** The judge on one call — or on none, when nothing can answer (`arbiterOn()`), and every gate keeps its default. */
export const arbiterOn = (once: Once = NO_MODEL, ownCalls?: () => boolean, onceFor?: OnceFor): Arbiter => ({
  size: async (ask) => {
    const said = await answered(onceFor?.(ask.bill ?? {}) ?? once, sizeInput(ask), sizeSchema);
    return { size: under(said?.size ?? 'large', ceilingFor(ask.line)), nothing: said?.nothing.trim() ?? '' };
  },
  recourse: async (ask) => {
    if (ownCalls?.()) {
      const fallback = defaultRecourse(ask);
      return fallback.kind === 'kill' && ask.canAsk ? { kind: 'ask' } : fallback;
    }
    const said = await answered(onceFor?.(ask.bill ?? {}) ?? once, recourseInput(ask), recourseSchema);
    return said === null ? defaultRecourse(ask) : held(ask, said);
  },
  depth: async (ask) => {
    if (ownCalls?.()) return defaultDepth(ask.size);
    if (ask.size === 'trivial') return 'none';
    const said = await answered(onceFor?.(ask.bill ?? {}) ?? once, depthInput(ask), depthSchema);
    return said === null ? defaultDepth(ask.size) : clamped(ask.size, said.depth);
  },
});

/** Output as it compares across rounds: numbers vary run to run — a duration, a pid, a port — and the same
 *  failure with a different millisecond count is the same failure. A number is masked whole, its decimals with
 *  it: `0.9ms` one round and `12ms` the next are one duration, not two failures. */
export const numbersMasked = (text: string): string => text.replaceAll(/\d+(?:\.\d+)?/gu, '#');

/** The line a failed check's evidence is compared on across rounds, its numbers masked. */
export const failureKey = (checks: readonly { readonly name: string; readonly ok: boolean; readonly evidence: string }[]): string =>
  checks
    .filter((c) => !c.ok)
    .map((c) => `${c.name}: ${numbersMasked(c.evidence)}`)
    .join('\n');

/** The report as the judge reads it: what was said, decided and left open — never the worker's reasoning. */
export const reportText = (r: { readonly summary: string; readonly decisions: readonly string[]; readonly open_questions: readonly string[] }): string =>
  [r.summary, ...(r.decisions.length === 0 ? [] : [`decisions: ${r.decisions.join(' · ')}`]), ...(r.open_questions.length === 0 ? [] : [`open: ${r.open_questions.join(' · ')}`])].join('\n');
