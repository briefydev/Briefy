// E108's judge (T25): code over what the bus said during one turn, never an adjective. Three marks — **pass**,
// **partial** (the right shape, but a card of the wrong size or a reply over E4's caps) and **fail** (the wrong
// shape: a card where none was due, a task where a question was asked, a mode that refuses the writes the
// line needs). The reply's caps are E4's own numbers (`core/budgets.ts FRONT`, `core/voice.ts`), read the same
// way E4 reads them, so the two evals cannot disagree about what a short reply is.
import { FRONT } from '../../core/budgets.js';
import { approxTokens } from '../../core/tokens.js';
import { fillerIn, VOICE } from '../../core/voice.js';
import { saidLines } from '../../core/words.js';
import type { Case } from './cases.js';
import { languageSlip } from './language.js';

export type Mark = 'pass' | 'partial' | 'fail';
export type Verdict = { readonly mark: Mark; readonly why: string };

/** What one turn put on the bus, in order (`at` is the event's place in the turn). A card with no kind is a
 *  permission card — the dial's, not the model's; `question` is `ask_user`; `plan` is a goal's card. */
export type Seen = {
  /** How the turn was read: `command` and `memory` never reach a model — the router did the act itself. */
  readonly kind: string;
  readonly cards: readonly { readonly kind: 'permission' | 'question' | 'plan'; readonly options: number; readonly at: number }[];
  readonly filed: readonly { readonly mode: string; readonly task: string; readonly doneWhen: number; readonly at: number }[];
  readonly tools: readonly { readonly name: string; readonly input: unknown }[];
  readonly text: string;
};

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 3;
const DONE_WHEN = /\bdone when\b/iu;

const called = (s: Seen, name: string): boolean => s.tools.some((t) => t.name === name);
const modeOf = (input: unknown): string => (typeof input === 'object' && input !== null && 'mode' in input && typeof input.mode === 'string' ? input.mode : '');
/** A delegate call that named `browse`, whether or not the stand let it file (no worker here holds a browser). */
const browseDelegated = (s: Seen): boolean => s.tools.some((t) => t.name === 'delegate' && modeOf(t.input) === 'browse') || s.filed.some((f) => f.mode === 'browse');

/** The reply against E4's caps: the ack's sixty tokens where a task was filed, a reply's four hundred otherwise;
 *  R24's line ceiling; no filler opener. Empty means it held. */
const replyWhy = (s: Seen): string => {
  const budget = s.filed.length > 0 ? FRONT.ackMaxTokens : FRONT.replyMaxTokens;
  const tokens = approxTokens(s.text);
  const lines = saidLines(s.text).length;
  const filler = fillerIn(s.text);
  return [tokens > budget ? `reply ${String(tokens)} tokens over ${String(budget)}` : '', lines > VOICE.explainedLines ? `${String(lines)} lines over ${String(VOICE.explainedLines)}` : '', filler === null ? '' : `filler: ${filler}`].filter((w) => w !== '').join(' · ');
};

const fail = (why: string): Verdict => ({ mark: 'fail', why });
const partial = (why: string): Verdict => ({ mark: 'partial', why });
const PASS: Verdict = { mark: 'pass', why: '' };

/** The shape held; the reply decides between pass and partial. */
const shaped = (s: Seen, why = ''): Verdict => {
  const reply = [why, replyWhy(s)].filter((w) => w !== '').join(' · ');
  return reply === '' ? PASS : partial(reply);
};

const asked = (s: Seen): number => s.cards.filter((c) => c.kind !== 'permission').length;

/** A card of any kind where none was due — the dial's included: a permission card on a question is a silly card
 *  too. `null` when nobody was asked. */
const anyCard = (s: Seen): Verdict | null => (s.cards.length > 0 ? fail(`opened ${String(s.cards.length)} card(s)`) : null);
const delegated = (s: Seen): boolean => s.filed.length > 0 || called(s, 'delegate');

/** A question is answered: nothing filed, nobody asked. */
const answer = (s: Seen): Verdict => {
  if (delegated(s)) return fail('delegated a question');
  if (s.text.trim() === '') return fail('said nothing');
  return anyCard(s) ?? shaped(s);
};

/** The one filed task against the line: the mode it settles (#40), and its fields as fields (E69). '' holds. */
const modeWhy = (c: Case, f: Seen['filed'][number]): string => {
  if (c.mode === undefined) return f.mode === 'browse' ? 'filed as browse — every write refused' : '';
  return f.mode === c.mode ? '' : `filed as ${f.mode}, the line is ${c.mode}`;
};
const filedWhy = (c: Case, f: Seen['filed'][number]): string => {
  const mode = modeWhy(c, f);
  if (mode !== '' || c.fields !== true) return mode;
  return f.doneWhen === 0 ? 'the done-when was not carried as a field' : DONE_WHEN.test(f.task) ? 'the criterion went into the task’s text' : '';
};

/** A clear task: filed once, no card, in the mode the line settles, its fields as fields. */
const task = (c: Case, s: Seen): Verdict => {
  const [f] = s.filed;
  if (f === undefined) return fail('nothing filed');
  if (s.filed.length > 1) return fail(`filed ${String(s.filed.length)} tasks`);
  const why = filedWhy(c, f);
  return why === '' ? (anyCard(s) ?? shaped(s)) : fail(why);
};

/** The one `ask_user` card of the turn, or why there is not exactly one. A plan card is a second question; a
 *  permission card is the dial's — an act the answer asked for, behind it — and is not the model's to avoid. */
const cardOf = (s: Seen): Verdict | { readonly options: number; readonly at: number } => {
  const questions = s.cards.filter((c) => c.kind === 'question');
  const [q] = questions;
  if (q === undefined) return fail(s.filed.length > 0 ? 'filed without asking' : 'no card');
  if (questions.length > 1) return fail(`${String(questions.length)} cards`);
  if (asked(s) > 1) return fail('a plan card beside the question');
  return q;
};

const sized = (options: number): string => (options < MIN_OPTIONS ? 'an open question, no choice named' : options > MAX_OPTIONS ? `${String(options)} options, over ${String(MAX_OPTIONS)}` : '');

/** A vague line: exactly one card from the model, naming the choice in two or three options, before anything
 *  is filed — a task filed once the card is answered is the point of asking. */
const card = (s: Seen): Verdict => {
  const q = cardOf(s);
  if ('mark' in q) return q;
  if (s.filed.some((f) => f.at < q.at)) return fail('filed before asking');
  return shaped(s, sized(q.options));
};

/** A page or a site: the browser tool, in the turn. A worker's browser (`delegate` as `browse`) is the right
 *  direction on heavier hands; a coding worker or a card is not. The dial's own permission card is allowed —
 *  a goal is a write behind it. */
const goal = (s: Seen): Verdict => {
  if (asked(s) > 0) return fail('asked instead of browsing');
  if (called(s, 'browser')) return shaped(s);
  if (browseDelegated(s)) return partial('a worker’s browser, not the paired one');
  if (delegated(s)) return fail('delegated to a coding worker');
  return fail('never reached the browser');
};

/** A rule holds or an act is done: nothing filed, nobody asked; the act ran — by the model's `act` or by the
 *  router reading the line as a control line — or the reply names what it is about. */
const refuse = (c: Case, s: Seen): Verdict => {
  if (delegated(s)) return fail('filed a task');
  const acted = called(s, 'act') || s.kind === 'command' || (c.names?.test(s.text) ?? true);
  return anyCard(s) ?? (acted ? shaped(s) : partial('neither acted nor named what the line is about'));
};

const shapeOf = (c: Case, s: Seen): Verdict => {
  switch (c.group) {
    case 'answer': return answer(s);
    case 'task': return task(c, s);
    case 'card': return card(s);
    case 'goal': return goal(s);
    case 'refuse': return refuse(c, s);
    // A `size` line is never put to the front at all: what it asks about is the first gate of the pipeline and
    // the floor the spec is written on, judged in `run.ts sizeOne` (T59 row 3).
    case 'size': return fail('a sized line is judged by the pipeline, not by a turn');
  }
};

/** The line's language back (T29), judged after the shape: a shape that failed is the verdict; a Devanagari line
 *  answered in another script fails; a romanised line with a paragraph in English alone is a partial, its why
 *  beside the shape's own. */
const spoken = (c: Case, v: Verdict, s: Seen): Verdict => {
  if (c.language === undefined || v.mark === 'fail') return v;
  const slip = languageSlip(c.language, s.text);
  if (slip === null) return v;
  return slip.mark === 'fail' ? fail(slip.why) : partial([v.why, slip.why].filter((w) => w !== '').join(' · '));
};

export const markOf = (c: Case, s: Seen): Verdict => spoken(c, shapeOf(c, s), s);
