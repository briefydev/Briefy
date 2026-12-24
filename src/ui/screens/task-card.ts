// **One task, one card** (task row 62, the owner 2026-10-04: "the pane chat experience is still not fully creative and
// exceptional"). A task's lifecycle reached the conversation as pairs (`forms.ts`), and only the finish was keyed to the
// running row it upgrades — every other fact of the same task opened a block of its own. Driven on the dry run, task #1
// was eight blocks and eighteen rows: the tester's tests, the tests committed, the review's depth, the review reading,
// the daemon's news, the same news again as the answer to it, and the chips. Nothing said where #1 stood now.
//
// Here every pair that names a task (`task`) is drawn as **one card where the task first appeared**: its state row —
// running, done, failed, paused — on top, its other facts one dim row each under it, the newest two open and the rest
// behind a fold, a running task's steps as a progress line, and a finished task's first changed lines. Pure: the lines
// in, which line stands for which card out — the conversation draws it (`conversation.ts`), and a card of one pair
// draws exactly as that pair always did.
import { READING } from '../forms.js';
import type { Keyed } from '../state.js';
import { clipWords } from '../paint/lay.js';
import { wrapPlain } from '../markdown.js';
import { WAITS_FOR_START } from '../../core/words.js';
import { c, owned, p, row, type Cell, type Ink, type Row } from '../paint/model.js';
import type { LiveFact, LiveStep } from './live-fact.js';
import type { CardState } from './card-frame.js';
import type { ChangeTotals } from './diff.js';
import { GLYPHS } from './parts.js';
import { foldedRun, runFolds, type RunFold } from './run-fold.js';

type Pair = Extract<Keyed, { kind: 'pair' }>;

/** One task's card: the line it stands at (where the task first appeared), the line that says its state, the rest of
 *  its facts in the order they came, and the block its line compiled to (the glass chat, 2026-10-14), where it has one:
 *  the card says what that block said — its done-when and its limits — and the block is not drawn on its own. */
export type Card = { readonly task: string; readonly head: number; readonly facts: readonly number[]; readonly compiled: number | null };

/** Every card by the line it is drawn at, and every other line of a card, which draws nothing where it stands. */
export type CardPlan = { readonly at: ReadonlyMap<number, Card>; readonly folded: ReadonlySet<number> };

/** The key a task's state row carries — running, then upgraded in place to done, failed, stopped or paused. */
const STATE = 'done:';
const isState = (l: Keyed | undefined): boolean => l?.kind === 'pair' && l.key.startsWith(STATE);
/** **A task that failed is its failure's card** (design 286, slice 3): its state row, settled red, with the words its
 *  card is drawn from (`forms.ts failedPair`) — the glass card replaces the frame, and says `#7 failed` itself. */
export const failedState = (l: Keyed | undefined): l is Pair & { readonly why: string } =>
  l?.kind === 'pair' && isState(l) && l.ink === 'fail' && l.live === undefined && l.why !== undefined && l.why !== '';

/** **A failure is said where you are looking** (the R20 review): a red fact — a refusal, a kill, rules that never
 *  reached the worker — folded into a card that had scrolled away left nothing at the foot of the conversation. So a
 *  failed fact keeps its own block where it landed; only the task's state row, red or not, is the card's. */
const carded = (l: Pair): boolean => l.ink !== 'fail' || isState(l);

export const cardPlan = (lines: readonly Keyed[]): CardPlan => {
  const byTask = new Map<string, number[]>();
  const compiledAt = new Map<string, number>();
  lines.forEach((l, i) => {
    if (l.kind === 'pair' && l.task !== undefined && carded(l)) byTask.set(l.task, [...(byTask.get(l.task) ?? []), i]);
    if (l.kind === 'compiled') compiledAt.set(l.taskId, i);
  });
  const at = new Map<number, Card>();
  const folded = new Set<number>();
  for (const [task, idx] of byTask) {
    const compiled = compiledAt.get(task) ?? null;
    const head = headIn(lines, idx, compiled);
    // Drawn where the task first appeared: its compiled block, when the line compiled to one, else its first fact.
    const first = Math.min(idx[0] ?? 0, compiled ?? Number.MAX_SAFE_INTEGER);
    at.set(first, { task, head, facts: idx.filter((i) => i !== head), compiled });
    for (const i of [...idx, ...(compiled === null ? [] : [compiled])]) if (i !== first) folded.add(i);
  }
  return { at, folded };
};

/** A card with no state row to lead with: its task's compiled line is drawn in its place (`conversation.ts`). */
const NO_HEAD = -1;

/** The line a card leads with: its state row — or, with none yet (filed, waiting on your start), the task as it
 *  compiled where it compiled to one, else its first fact. */
const headIn = (lines: readonly Keyed[], idx: readonly number[], compiled: number | null): number =>
  idx.find((i) => isState(lines[i])) ?? (compiled === null ? (idx[0] ?? 0) : NO_HEAD);

/** Whether a card's facts hold one of these: a merge that landed, or the park that waits on your start. */
const factSays = (lines: readonly Keyed[], card: Card, says: (f: Pair) => boolean): boolean => card.facts.some((i) => { const f = lines[i]; return f?.kind === 'pair' && says(f); });
/** A merged task offers no merge (the R20 review): its keys go with the merge its card now records. */
/** Whether a card is a task's own, framed (`card-frame.ts`): one with a state row or the block its line compiled to. A
 *  card of facts alone — a review of another task, an alert — keeps the rows it always drew. */
export const framedCard = (lines: readonly Keyed[], card: Card): boolean => card.compiled !== null || isState(lines[card.head]);
export const landedIn = (lines: readonly Keyed[], card: Card): boolean => factSays(lines, card, (f) => f.key.startsWith('merged:'));
export const waitingIn = (lines: readonly Keyed[], card: Card): boolean => factSays(lines, card, waitsFact);
/** The park that waits on your start: said by the card's top edge ("needs your ok"), so never a fact row under it too. */
export const waitsFact = (f: Pair): boolean => f.subject.startsWith(WAITS_FOR_START);

/** How far along the bottom edge a running task's fill reaches, by the step it is on: the rail's three segments of four. */
const STEP_FILL: Readonly<Record<LiveStep, number>> = { build: 0.25, checks: 0.5, review: 0.75 };
/** A task whose row has not said a step yet — filed, its worker starting — shows the fill's first sliver. */
const STARTING_FILL = 0.06;

/** **Where a card's task stands, as its frame says it** (`card-frame.ts`): read off the state row as every surface reads
 *  it — running while its row is live, then the state the finish upgraded it to — and merged once a merge landed. */
export const cardStateOf = (head: Keyed | undefined, o: { readonly landed: boolean; readonly live: LiveFact | null; readonly waiting: boolean; /** Finished, it waits on no merge of its own (`board-waits.ts landsElsewhere`). */ readonly elsewhere?: boolean; /** Finished, its review is still out (`board-waits.ts reviewOut`). */ readonly reviewing?: boolean }): CardState => {
  if (o.landed) return { word: 'merged', ink: 'teal', fill: 1 };
  if (head?.kind !== 'pair' || !isState(head)) return o.waiting ? { word: 'needs your ok', ink: 'warn', fill: 0 } : { word: 'filed', ink: 't3', fill: 0 };
  if (head.live !== undefined) return liveState(o.live);
  return settledState(head, { elsewhere: o.elsewhere === true, reviewing: o.reviewing === true });
};

/** A task still on its live row: starting until the tree says a step, then running at that step. */
const liveState = (live: LiveFact | null): CardState => {
  if (live === null) return { word: 'starting', ink: 'busy', fill: STARTING_FILL };
  return { word: 'running', ink: 'busy', fill: live.step === undefined ? STARTING_FILL : STEP_FILL[live.step] };
};

/** A settled row that neither failed nor was stopped or paused: a finish, which waits on a merge until one lands. Read off
 *  the row's words, not its right margin — the merge keys that stood there are the `?` overlay's now (slice 6a). */
const finishedRow = (l: Pair): boolean => l.live === undefined && l.ink !== 'fail' && l.subject !== 'stopped' && !l.subject.startsWith('paused');

/** A task whose row the finish upgraded: failed, stopped or paused by its own words, else ready to merge — or done, where
 *  nothing of it is yours to merge: a plan and a review commit nothing, and a goal's task lands with its goal. The board
 *  reads the same rule (`board-waits.ts landsElsewhere`, R7); a plan's card was boxed `ready to merge` (the first-time
 *  walk, 2026-11-28). **Nor while its review is out** (the repeat walk, 2026-11-28: `ready to merge` over `review · #4 ·
 *  reading the diff`): it is on the rail's review step until the verdict lands — the offer's own reading (`offer.ts`). */
const settledState = (head: Pair, o: { readonly elsewhere: boolean; readonly reviewing: boolean }): CardState => {
  if (head.ink === 'fail') return { word: 'failed', ink: 'fail', fill: 1 };
  if (head.subject === 'stopped') return { word: 'stopped', ink: 'stop', fill: 0 };
  if (head.subject.startsWith('paused')) return { word: 'paused', ink: 'stop', fill: 0 };
  if (o.elsewhere) return { word: 'done', ink: 'ok', fill: 1 };
  return o.reviewing ? { word: 'in review', ink: 'busy', fill: STEP_FILL.review } : { word: 'ready to merge', ink: 'ok', fill: 1 };
};

/** The column a card's facts sit at: under the words of its `⎿` row, as the reference CLI lists a block's calls. */
const UNDER = '     ';
/** Facts left open under the state row: the newest — and every one that failed, which is never folded away. */
const FACTS_OPEN = 2;

/** A fact as one row's words: the card already names its task, so a `#3` a part opens with and a verb that only repeats
 *  it go — never one inside a sentence, which read "waiting on , #6" (the first-time walk, 2026-11-28). */
export const factText = (f: Pair, task: string, reading: string | null): string => {
  const own = new RegExp(`^#${task}\\b(?: ·)?`, 'u');
  // A one-call review's `reading the diff` is its clock until the verdict lands, never a fact after it (`forms.ts`).
  const fact = f.result !== '' && f.fact === READING ? '' : f.fact;
  const parts = [f.verb === `#${task}` ? '' : f.verb, f.subject, reading ?? fact, f.result].map((part) => part.replace(own, '').trim());
  // A review session's subject is `#3 → #7`: with its own task gone, what is left names the reviewer's task.
  return parts.map((part) => part.replace(/^→\s*/u, '')).filter((part) => part !== '').join(' · ');
};

/** A fact's rows: wrapped under its own column, never cut (the owner, 2026-10-14: "it hides instead of adapting"). */
const factRows = (text: string, ink: Ink, width: number): readonly Row[] => wrapPlain(text, Math.max(1, width - UNDER.length)).map((line) => row('base', [p(UNDER), c(ink, line.trimEnd())]));

/** The open facts and how many the fold keeps: all of them while it is open. */
const openFacts = <T extends { readonly ink: string }>(facts: readonly T[], o: { readonly open: boolean }): { readonly shown: readonly T[]; readonly kept: number } => {
  if (o.open || facts.length <= FACTS_OPEN) return { shown: facts, kept: 0 };
  const newest = new Set(facts.slice(-FACTS_OPEN));
  const shown = facts.filter((f) => newest.has(f) || f.ink === 'fail');
  return { shown, kept: facts.length - shown.length };
};

/** The fold's id in `callFolds`, as the `why` fold keys its own (`conversation.ts whyKey`, R7). */
export const cardFoldId = (task: string): string => `card:${task}`;

/** `+3 earlier ▸` — the press that opens a card's folded facts; `▾ fewer` closes them. */
const foldRow = (o: { readonly task: string; readonly kept: number; readonly open: boolean }): Row =>
  owned(row('base', [p(UNDER), c('t3', o.open ? 'fewer' : `+${String(o.kept)} earlier`), p(' '), c('t3', o.open ? GLYPHS.open : GLYPHS.fold)]), { kind: 'call', id: cardFoldId(o.task), open: o.open });

/** One fact of a card. A refused command too long for a few rows keeps its lines and folds, what was decided under it. */
type CardFact = { readonly text: string; readonly ink: string; readonly run?: { readonly text: string; readonly said: string; readonly fold: RunFold } };
const cardFact = (f: CardFact, width: number): readonly Row[] => {
  const ink = f.ink === 'fail' ? 'fail' : 't3';
  const run = f.run === undefined ? [] : factRows(f.run.text, ink, width);
  return f.run === undefined || !runFolds(run) ? factRows(f.text, ink, width) : [...foldedRun(run, f.run.fold, { command: f.run.text, indent: UNDER.length }), ...factRows(f.run.said, ink, width)];
};

/** A card's facts as rows: dim, a failure in its ink, the fold where facts are kept. */
export const cardFactRows = (facts: readonly CardFact[], o: { readonly task: string; readonly open: boolean; readonly width: number }): readonly Row[] => {
  const { shown, kept } = openFacts(facts, o);
  const rows = shown.flatMap((f) => cardFact(f, o.width));
  return kept > 0 || (o.open && facts.length > FACTS_OPEN) ? [foldRow({ task: o.task, kept, open: o.open }), ...rows] : rows;
};

/** The steps a running task walks, and the one after them that it is walking towards. */
const STEPS: readonly LiveStep[] = ['build', 'checks', 'review'];
const SEGMENT = '━━━';

/** **Where a running task is, at a glance** (task row 62): four segments — build, checks, review, ready — the steps
 *  behind it in the accent, the one it is on in the working ink, the rest quiet. `━` is box drawing, one cell in every
 *  font (`meters.ts gaugeLine`, the owner 2026-09-24: `▰▱` came from a fallback font and ran into the text). */
export const railCells = (step: LiveStep): readonly Cell[] => {
  const at = STEPS.indexOf(step);
  return [...STEPS.map((_, i) => c(i < at ? 'accent' : i === at ? 'busy' : 't4', SEGMENT)), c('t4', SEGMENT)];
};

/** A finished task's change, as much as a glance takes (task row 62): the file and its first changed lines, from the
 *  same `task.hunks` answer the diff pane reads. `files` counts every file the task changed; `totals` is the whole
 *  change, where the answer listed every file git changed (absent, the client was not told). */
export type Peek = { readonly file: string; readonly files: number; readonly lines: readonly string[]; readonly totals?: ChangeTotals; /** Its lock files, out of the counts, in the one line every surface says them in (`changes.ts lockSaid`). */ readonly locks?: string };

/** The changed lines a peek keeps out of a hunk: what was added and what was taken, never the context. */
const PEEK_LINES = 3;
export const peekOf = (hunk: { readonly file: string; readonly lines: readonly string[] }, files: number, totals?: ChangeTotals): Peek => ({
  file: hunk.file,
  files,
  lines: hunk.lines.filter((l) => /^[+-]/u.test(l) && !/^(?:\+\+\+|---)/u.test(l)).slice(0, PEEK_LINES),
  ...(totals === undefined ? {} : { totals }),
});

const PEEK_EDGE = '┊ ';
/** What the other files of a change are said as, beside the one the peek shows. */
const moreFiles = (files: number): string => {
  const more = files - 1;
  return more <= 0 ? '' : `  +${String(more)} more ${more === 1 ? 'file' : 'files'}`;
};
/** `┊ slug.sh  +1 more file` and the lines under it, in the diff pane's own inks: added `ok`, taken `fail`. */
export const peekRows = (peek: Peek, width: number): readonly Row[] => {
  const room = Math.max(1, width - UNDER.length - PEEK_EDGE.length);
  const head = row('base', [p(UNDER), c('t4', PEEK_EDGE), c('t3', clipWords(`${peek.file}${moreFiles(peek.files)}`, room))]);
  return [head, ...peek.lines.map((l) => row('base', [p(UNDER), c('t4', PEEK_EDGE), c(l.startsWith('+') ? 'ok' : 'fail', clipWords(l, room))]))];
};

/** The tasks whose card waits on a merge: finished and not merged since. The client reads their peek once
 *  (`engine/peek-fetch.ts`). */
/** The tasks whose card is running now: a fix round runs a finished one again (`engine/peek-fetch.ts`). */
export const runningTasks = (lines: readonly Keyed[]): readonly string[] => lines.flatMap((l) => (l.kind === 'pair' && isState(l) && l.live !== undefined && l.task !== undefined ? [l.task] : []));
export const readyTasks = (lines: readonly Keyed[]): readonly string[] => {
  const merged = new Set(lines.flatMap((l) => (l.kind === 'pair' && l.key.startsWith('merged:') && l.task !== undefined ? [l.task] : [])));
  return lines.flatMap((l) => (l.kind === 'pair' && isState(l) && l.task !== undefined && finishedRow(l) && !merged.has(l.task) ? [l.task] : []));
};
