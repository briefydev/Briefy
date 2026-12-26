// `/report <task>` as a surface (pass 4 §2): what the worker changed, what it proved, and what is left for you —
// read once, acted on once. It used to be the whole report as text in the middle of the conversation, which is the
// one thing this pass exists to stop.
//
// The modal reads one saved body through board.report. The board supplies its title, branch and worktree;
// report/checkpoint/spec bodies stay in the daemon until the user opens the relevant surface.
//
// **Every block here wraps, and only one thing wraps them** (the 2026-09-22 drive, row 12). A criterion, a
// question or a finding's claim built *one* row of whatever length the worker wrote, and the dialog cut them at its
// own edge, mid-word. `block` below is the one wrap: it takes the words' column, their ink and the cells that open
// them, and `wrapPlain` — which is what the conversation and every other prose row here already use (R7) — honours
// the worker's own line breaks.
//
// **The face is a developer's view, read at a glance** (the owner, 2026-10-15: reports were raw-text stories).
// Exactly, in this order: the headline (`workers/report.ts headlineOf`), **Changed** — a row per file with its
// `+a −d` and a few words — **Proved** — `✓`/`✕` with the command, its output held back behind slice 4's `+N ▸`
// (`parts.ts moreCells`) — then **Checks** and **Review**, from the verifier's and the reviewer's own records, then
// **Needs you** and **Risks or follow-ups**, each only when it has something. The
// worker's reasoning (`notes`), its decisions, lessons and the evidence itself are the trace's, never the face's.
// Every row is laid out to the pane it opens in (`widthOr`), not to a fixed margin.
import { foundWord, openIn, settledWord } from '../../harness/severity.js';
import { headlineOf, tickOf, type Tick } from '../../workers/report.js';
import { wrapPlain } from '../markdown.js';
import { GLYPHS, groupRule, keysFooter, moreCells, widthOr, type Hint } from './parts.js';
import { cellsWide, clipMiddle, clipWords, padEnd, takeCells, widest } from '../paint/lay.js';
import { bold, c, p, row, widthOf, type Cell, type Ink, type Row, type Screen, type Surface } from '../paint/model.js';
import { executionLines } from '../../core/check-words.js';
import { checksSaid, type VerifiedCheck } from '../verification.js';

const BODY_AT = 2;
const LABEL = 11;
/** The air a title row spends before its first field. */
const TITLE_AIR = 2;
/** The column a mark opens its row in: `+` `~` `−` on a change, `✓` `✕` on an acceptance line, `•` on an item,
 *  and the space after it. */
const MARK_AT = 2;
/** The column the title's own words start at, past `#` and the air after it. */
const TITLE_AT = 1;
/** The air between a row's columns: a path and its counts, the counts and the note, a criterion and its command. */
const GAP = 2;
/** The most of the room a path column may take before it is cut in the middle: the note still gets the rest. */
const PATH_SHARE = 0.5;
const BULLET = '•';

/** A path, what happened to it, the worker's few words about it, and its `+a −d` where the worker counted them. */
type Change = { readonly path: string; readonly kind: string; readonly note: string; readonly added?: number | null | undefined; readonly removed?: number | null | undefined };
/** What a review said, where. `severity` decides the ink: a blocker is the one red thing on the screen. */
type Finding = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string; readonly superseded?: string; readonly fixed?: string };
/** One acceptance line, whether the evidence admitted it — or that it does not apply — and the command that proved it. */
type Criterion = { readonly criterion: string; readonly met: boolean; readonly evidence: string; readonly applies?: boolean | null | undefined; readonly command?: string | null | undefined };

export type Report = {
  readonly id: string;
  readonly summary: string;
  readonly branch: string;
  /** Where the checkout is — `/open`'s whole answer, on the row that names the task (the audit). */
  readonly worktree: string;
  readonly changes: readonly Change[];
  /** The lock files the change holds, in the one line every surface says them in (`core/changes.ts lockSaid`): left out
   *  of Changed as git's list leaves them out; '' or absent where none changed. */
  readonly lock?: string;
  readonly doneWhen: readonly Criterion[];
  readonly checks?: readonly VerifiedCheck[];
  /** The merge its checks held back (`verification.ts redMergeSaid`), '' where none did. */
  readonly redMerge?: string;
  /** **What the task made**, in the record's own lines (`core/made.ts madeLines`, read by `opened-wire.ts madeFor`): each
   *  file with Briefy's measures and copy, and the person's draft and final. Absent or empty where it made none. */
  readonly made?: readonly string[];
  /** The reviewer's own verdict, its mark first and the model that read it last (`opened-wire.ts reviewFor`); '' or
   *  absent where no review has spoken. */
  readonly review?: string;
  /** What there is of a task that wrote no report, in the daemon's own lines (`tools/unreported.ts`). */
  readonly unreported?: readonly string[];
  /** The worker's own decisions and lessons: memory's (`/decisions`, `/memory`), never the face's. */
  readonly decisions: readonly string[];
  readonly lessons: readonly string[];
  /** **Needs you**: what the developer must decide, one line each. */
  readonly needsAnswer: readonly string[];
  /** **Left open**: what the worker assumed or left, which waits on nobody, one line each. */
  readonly openQuestions: readonly string[];
  /** **Risks or follow-ups**, one line each; a review's findings are said in the same section. */
  readonly risks: readonly string[];
  readonly findings: readonly Finding[];
  /** **What the whole task cost, and whose the money was** (the 2026-09-22 drive, rows 6 and 9): the total off
   *  the ledger, the split by leg, and what each review of it cost on its own row. Empty total for a task
   *  nothing priced — a plan login books `$0`, and a `$0.00` invented for it would be its own lie. `usage` is its
   *  tokens by kind and model, tool calls and cache hits, a line each (`spend-usage.ts usageLines`) — said even
   *  where nothing is priced, because the tokens are real. `short` is the same usage in one row (`usageShort`): the face
   *  says it, the reading tab says the lines. */
  readonly cost: { readonly total: string; readonly split: string; readonly reviews: readonly string[]; readonly usage: readonly string[]; readonly short: string };
  readonly keys: readonly Hint[];
};

/** Prose at column `at`, wrapped to the room left there, every line after the first indented to it, and `lead` —
 *  the mark or the place that opens it — said once in that column. **The one wrap this screen has** (row 12);
 *  `takeCells` is the guard under it, for a token no wrap can break (a URL, a stack frame). */
const block = (text: string, o: { readonly room: number; readonly at: number; readonly ink: Ink; readonly lead?: readonly Cell[]; readonly surface?: Surface; readonly from?: number }): readonly Row[] => {
  const from = o.from ?? BODY_AT;
  const room = Math.max(1, o.room - from - o.at);
  const lead = o.lead ?? [];
  return wrapPlain(text, room).map((line, i): Row =>
    row(o.surface ?? 'base', [p(' '.repeat(from)), ...(i === 0 && lead.length > 0 ? [...lead, p(' '.repeat(Math.max(0, o.at - cellsWide(lead))))] : [p(' '.repeat(o.at))]), c(o.ink, takeCells(line, room))]));
};

/** `+ added` `~ modified` `− deleted` — the mark a diff would use, so the column reads without its word. */
const MARK: Readonly<Record<string, string>> = { added: '+', modified: '~', deleted: '−' };

/** `+24 −3`, or '' where the worker did not count them: a guessed count is worse than none. */
const countsOf = (k: Change): string => (k.added === undefined || k.added === null || k.removed === undefined || k.removed === null ? '' : `+${String(k.added)} −${String(k.removed)}`);

/** **Changed**: one row a file — its mark, its path (cut in the middle, never wrapped: a path is a token), its
 *  `+a −d` in the diff's own inks, and the worker's few words cut at a word to what the row has left. The paths
 *  and the counts are columns, so the notes start in one place down the section. */
const changedRows = (changes: readonly Change[], room: number): readonly Row[] => {
  const pathAt = BODY_AT + MARK_AT;
  const pathWide = Math.min(widest(changes.map((k) => k.path)), Math.floor((room - pathAt) * PATH_SHARE));
  const countWide = widest(changes.map(countsOf));
  const noteAt = pathAt + pathWide + GAP + (countWide === 0 ? 0 : countWide + GAP);
  return changes.map((k) =>
    row('sink', [p(' '.repeat(BODY_AT)), c(k.kind === 'deleted' ? 'fail' : 'ok', padEnd(MARK[k.kind] ?? '·', MARK_AT)), c('t1', padEnd(clipMiddle(k.path, pathWide), pathWide)), ...countCells(countsOf(k), countWide), ...noteCells(k.note, room - noteAt)]),
  );
};

/** The `+a −d` column: the added count green, the removed red, padded to the widest so the notes line up. */
const countCells = (counts: string, wide: number): readonly Cell[] => {
  if (wide === 0) return [];
  const [plus = '', minus = ''] = counts.split(' ');
  return [p(' '.repeat(GAP)), c('ok', plus), p(counts === '' ? '' : ' '), c('fail', minus), p(' '.repeat(wide - widthOf(counts)))];
};

/** A change's few words: its first line, cut at a word to the room the row has left. */
const noteCells = (note: string, room: number): readonly Cell[] => (note === '' || room < 1 ? [] : [p(' '.repeat(GAP)), c('t3', clipWords(note.split('\n')[0] ?? '', room))]);

/** One acceptance line's tick. A criterion with no evidence is drawn as unmet whatever it claims — the verifier's
 *  own rule, said the same way here. One that does not apply is a quiet dash, never a tick (row 13). */
const TICK: Readonly<Record<Tick, { readonly ink: 'ok' | 'fail' | 't3'; readonly glyph: string; readonly text: 't1' | 't2' | 't3' }>> = {
  met: { ink: 'ok', glyph: GLYPHS.check, text: 't2' },
  unmet: { ink: 'fail', glyph: GLYPHS.cross, text: 't1' },
  moot: { ink: 't3', glyph: GLYPHS.moot, text: 't3' },
};

/** The lines an evidence block holds, as the fold counts them: its own line breaks, never a wrap's. */
const evidenceLines = (evidence: string): number => (evidence.trim() === '' ? 0 : evidence.trim().split('\n').length);

/** The command as a code span and the evidence behind slice 4's `+N ▸`: the output is the trace's, the face says
 *  only how much of it there is. */
const proofCells = (k: Criterion, room: number): readonly Cell[] => {
  const fold = evidenceLines(k.evidence) === 0 ? [] : moreCells(evidenceLines(k.evidence));
  const command = k.command ?? '';
  const foldWide = cellsWide(fold) + (fold.length === 0 ? 0 : GAP);
  return [...(command === '' ? [] : [c('accent', clipMiddle(command, Math.max(1, room - foldWide)))]), ...(command === '' || fold.length === 0 ? [] : [p(' '.repeat(GAP))]), ...fold];
};

/** A criterion's tick, as the face draws it: one with no evidence is unmet, whatever it claims. */
const tickFor = (k: Criterion): Tick => tickOf({ met: k.met && k.evidence !== '', applies: k.applies });

/** **Proved**: the tick and the criterion, and beside it — or under it, where the criterion fills the row — the
 *  command and its folded output. */
const provedRows = (k: Criterion, room: number): readonly Row[] => {
  const t = TICK[tickFor(k)];
  const lead = [c(t.ink, t.glyph)];
  const under = BODY_AT + MARK_AT + MARK_AT;
  const proof = proofCells(k, room - under);
  const beside = proof.length === 0 ? [] : [p(' '.repeat(GAP)), ...proof];
  const line = k.criterion.replaceAll('\n', ' ');
  if (BODY_AT + MARK_AT + widthOf(line) + cellsWide(beside) <= room) return [row('base', [p(' '.repeat(BODY_AT)), ...lead, p(' '), c(t.text, line), ...beside])];
  return [...block(line, { room, at: MARK_AT, ink: t.text, lead }), ...(proof.length === 0 ? [] : [row('base', [p(' '.repeat(under)), ...proof])])];
};

/** The checks' line as the board says it, where any check was recorded (`verification.ts checksSaid`). */
const checkLines = (checks: readonly VerifiedCheck[], redMerge = ''): readonly string[] => [...(redMerge === '' ? [] : [redMerge]), ...(checks.length === 0 ? [] : [checksSaid(checks)])];

/** A line that opens on its own mark — a check's, a verdict's — wrapped in the body's column. */
const plainRows = (text: string, room: number): readonly Row[] => block(text, { room, at: 0, ink: 't2' });

/** A bulleted item, wrapped under its own words — a question you must answer, a risk, a follow-up. */
const itemRows = (text: string, room: number): readonly Row[] => block(text, { room, at: MARK_AT, ink: 't2', lead: [c('t3', BULLET)] });

/** A finding with its place: how bad, where, then the claim, as bright as it is bad. A settled one says what settled it,
 *  and one set aside why. */
const SEVERITY: Readonly<Record<string, 'fail' | 'warn' | 't3'>> = { blocker: 'fail', 'must-fix': 'warn', nit: 't3' };
const findingRows = (k: Finding, room: number): readonly Row[] => {
  const place = clipMiddle(`${k.path}${k.line > 0 ? `:${String(k.line)}` : ''}`, Math.floor(room * PATH_SHARE));
  const lead = [c('t3', BULLET), p(' '), c(SEVERITY[foundWord(k)] ?? 't3', foundWord(k)), p(' '), c('t4', place)];
  return block((k.superseded ?? '') === '' ? k.claim : `${k.claim} — ${k.superseded ?? ''}`, { room, at: cellsWide(lead) + GAP, ink: 't2', lead });
};

/** The row that names the task: `#7` in the accent, then the headline in bold — one line, whatever the worker sent
 *  (`headlineOf`): a story stored before the contract held is its first sentence here, cut at a word. */
const titleRow = (v: Report, room: number): Row => {
  const id = `#${v.id}`;
  const at = TITLE_AT + widthOf(id) + TITLE_AIR;
  const headline = v.summary === '' ? 'no summary' : headlineOf(v.summary);
  return row('raise', [p(' '.repeat(TITLE_AT)), c('accent', id), p(' '.repeat(TITLE_AIR)), bold(c('t1', clipWords(headline, Math.max(1, room - at))))]);
};

/** One field under the title: the label in its own column, the value beside it — and nothing at all when there
 *  is no value, because a labelled blank says only that the field exists. The value is a path on both of the
 *  rows that can be long, so it is cut in the middle rather than wrapped. */
const head = (label: string, value: string, ink: 't2' | 't4', room: number): readonly Row[] =>
  value === '' ? [] : [row('base', [p('   '), c('t3', padEnd(label, LABEL - TITLE_AIR)), c(ink, clipMiddle(value, Math.max(1, room - LABEL - 1)))])];

/** The column a field's label opens in, under the title (`head`'s own three spaces). */
const FIELD_AT = 3;

/** The task's usage under its cost, labelled once: each line wrapped in the value column rather than cut, because
 *  its middle is a token kind — a cut line would say three kinds and hide the fourth. Nothing when it has none. */
const usageRows = (lines: readonly string[], room: number): readonly Row[] => lines.flatMap((line, i) => block(line, { room, from: FIELD_AT, at: LABEL - TITLE_AIR, ink: 't4', lead: i === 0 ? [c('t3', 'usage')] : [] }));

/** A section: the blank row above it, its header riding a hairline (`groupRule`), its rows — and nothing at all
 *  when it has none. An empty heading is a heading for something the worker did not say. */
const section = (label: string, rows: readonly Row[], room: number): readonly Row[] => (rows.length === 0 ? [] : [row('base', [p(' ')]), groupRule(label, 't1', room), ...rows]);

/** **The usage goes last, in one row** (walk 3, 2026-11-28, the owner: "same for reports we dont need to show history
 *  noone wants to read a lot"): the card opened on six rows of token kinds, tool calls and cache hits before Changed.
 *  The face says `usageShort`'s row after the result; `full` — the reading tab — says every line, where they are read. */
const usageAtEnd = (v: Report, room: number, o: { readonly full?: boolean }): readonly Row[] => {
  const rows = usageRows(o.full === true || v.cost.short === '' ? v.cost.usage : [v.cost.short], room);
  return rows.length === 0 ? [] : [row('base', [p(' ')]), ...rows];
};

/** A summary of several lines, whole, since the title says the first alone: a line for each round of a build
 *  (`harness/readied.ts overRounds`), or whatever lines a review or a report written from git has. */
const summaryRows = (summary: string, room: number): readonly Row[] => {
  const lines = summary.split('\n').filter((line) => line.trim() !== '');
  return lines.length <= 1 ? [] : lines.flatMap((line) => itemRows(line, room));
};

/** What changed, and under it the lock file the list leaves out. */
const changedSection = (v: Report, room: number): readonly Row[] => {
  const lock = v.lock ?? '';
  return section('Changed', [...changedRows(v.changes, room), ...(lock === '' ? [] : block(lock, { room, at: MARK_AT, ink: 't3' }))], room);
};

/** The verdict, then what of the review is settled: only an open finding is still a risk. */
const reviewSection = (v: Report, room: number): readonly Row[] =>
  section('Review', [...((v.review ?? '') === '' ? [] : plainRows(v.review ?? '', room)), ...v.findings.filter((k) => settledWord(k) !== null).flatMap((k) => findingRows(k, room))], room);

/** The face, in the owner's order: the headline and where it is, what changed, what proved it, what needs you,
 *  and what is left at risk, then what it used. `width` is the pane's room; a page with none is drawn at the screens'
 *  margin. `full`: every usage line rather than the one row (the reading tab, `engine/command-flow.ts readView`). */
export const reportScreen = (v: Report, width?: number, o: { readonly full?: boolean } = {}): Screen => {
  const room = widthOr(width);
  return {
    id: 'S8',
    name: 'briefy — report',
    rows: [
      titleRow(v, room),
      ...head('worktree', v.worktree, 't4', room),
      ...head('branch', v.branch, 't2', room),
      ...head('cost', v.cost.total, 't2', room),
      // The split is a line, not a table: `builder $0.78 · fix $0.24` answers "where did it go" in one glance,
      // and a review of the task is its own line because it is its own task with its own row and its own money.
      ...head('', v.cost.split, 't4', room),
      ...v.cost.reviews.flatMap((line) => head('', line, 't4', room)),
      ...section('What it did', summaryRows(v.summary, room), room),
      ...section('What there is', (v.unreported ?? []).flatMap((line) => plainRows(line, room)), room),
      ...changedSection(v, room),
      // **A line that does not apply is not proved** (first-time walk, 2026-11-28): the worker lists only the lines it
      // did not meet or that do not apply, so "Proved" held the spec's template Omission lines — "WHEN the new path
      // fails…" — under a dash, for a request that never said them (decision 21 calls those nits). They stay in the
      // stored report, off the face; an unmet line keeps its ✕ here.
      ...section('Proved', v.doneWhen.filter((k) => tickFor(k) !== 'moot').flatMap((k) => provedRows(k, room)), room),
      // **What the verifier ran and what the reviewer said, from their own records** (walk 2, 2026-11-28: a clean
      // task's report showed usage and Changed alone while the board said `checks ✓ test 5 passed · ✓ 6 more in Checks`
      // and `no must-fix · 1 note`): the board's checks line, then the lists a proof run kept, then the verdict. A
      // note's own words are under Risks, with the rest of what the review left open.
      ...section('Checks', [...checkLines(v.checks ?? [], v.redMerge), ...executionLines(v.checks ?? [])].flatMap((line) => plainRows(line, room)), room),
      ...section('Kept', (v.made ?? []).flatMap((line) => plainRows(line, room)), room),
      ...reviewSection(v, room),
      ...section('Needs you', v.needsAnswer.flatMap((q) => itemRows(q, room)), room),
      ...section('Left open', v.openQuestions.flatMap((q) => itemRows(q, room)), room),
      ...section('Risks or follow-ups', [...v.risks.flatMap((r) => itemRows(r, room)), ...openIn(v.findings).flatMap((k) => findingRows(k, room))], room),
      ...usageAtEnd(v, room, o),
      ...keysFooter(v.keys),
    ],
  };
};
