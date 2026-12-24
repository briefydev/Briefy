// Scalar addresses and column widths for the board's fixed-height rows. Stable task speech shares this
// index with the next immutable row array; the pane resolves only the rows its window actually shows.
import { widthOf } from '../paint/model.js';
import { redMergeOf, type Verified } from '../verification.js';
import type { BoardKind, BoardRow, BoardSection } from './board-model.js';
import type { FrameInput } from './frame.js';
import type { TaskNode } from '../tree.js';
import { factsOf, nothingToMerge } from '../../core/board-row.js';

type RowIndex = {
  readonly positions: ReadonlyMap<string, { readonly pos: number; readonly offset: number }>;
  readonly sections: Readonly<Record<BoardSection, readonly number[]>>;
  readonly kinds: ReadonlyMap<BoardKind, number>;
  readonly idW: number;
  readonly wordW: number;
  readonly loud: number;
  readonly landed: readonly number[];
  /** Of `landed`, those on their goal's branch and not yet where the goal lands. */
  readonly onGoal: number;
};
const indexes = new WeakMap<readonly BoardRow[], RowIndex>();
type Day = { readonly start: number; readonly end: number };
let day: Day | undefined;
const HALVES = 2;
/** Local calendar boundaries, retained until midnight; advancing the date handles 23- and 25-hour days. */
export const boardDay = (now: number): Day => {
  if (day !== undefined && now >= day.start && now < day.end) return day;
  const at = new Date(now);
  const start = at.setHours(0, 0, 0, 0);
  const end = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime();
  day = { start, end };
  return day;
};
/** When a task's work landed: where it was going, or on its goal's branch while the goal is not merged. Never for work
 *  with nothing to land: a review, or a plan without files, which its goal's merge marks merged with it. */
export const landedAt = (t: TaskNode | undefined): number | undefined =>
  t === undefined || nothingToMerge(t) ? undefined : t.state === 'merged' ? t.mergedAt : t.state === 'done' ? t.goalLandedAt : undefined;
/** Work that is in: merged, or on its goal's branch with nothing of its own asked of you. */
export const hasLanded = (t: TaskNode, kind: BoardKind): boolean => t.state === 'merged' || kind === 'merge' && landedAt(t) !== undefined;
export const landedToday = (t: TaskNode, now: number): boolean => {
  const at = landedAt(t);
  return at !== undefined && at >= boardDay(now).start && at <= now;
};

/** A merge omitted by the frame's rounded clock still has a deadline, even without a cached row. */
export const nextMerge = (t: TaskNode | undefined, now: number): number => {
  const at = landedAt(t);
  return at !== undefined && at > now ? at : Infinity;
};

/** The lane's new note reads sorted merge scalars, never full rows, on a key or clock frame. */
export const landedAfter = (rows: readonly BoardRow[], seen: number | undefined): number => {
  if (seen === undefined) return 0;
  const times = boardIndex(rows).landed;
  let from = 0, to = times.length;
  while (from < to) {
    const mid = Math.floor((from + to) / HALVES);
    if ((times[mid] ?? Infinity) <= seen) from = mid + 1;
    else to = mid;
  }
  return times.length - from;
};

/** A verdict's own mark: one with no check in it passes too, and that is no pass to draw. */
const verdictSaid = (verdict: Verified | null | undefined): BoardRow['check'] =>
  verdict === null || verdict === undefined ? undefined : !verdict.passed ? 'failed' : verdict.ungated === true || verdict.checks.length === 0 ? 'not run' : 'passed';
/** Finished work whose last merge the project's checks held back. */
const redMergeFor = (watched: FrameInput['watched'], t: TaskNode): boolean => t.state === 'done' && redMergeOf(watched.verification?.[t.taskId]) !== null;
/** What the quick checks last said, unless a verdict came after them. */
const quickCheck = ({ checked, checkedSeq }: FrameInput['watched'], taskId: string, verdictSeq: number): boolean | undefined =>
  (checkedSeq?.[taskId] ?? Infinity) < verdictSeq ? undefined : checked?.[taskId];
/** The latest check reading already held by the client: a new gate run supersedes its previous result, and a verdict the
 *  quick checks read before it. */
const boardCheck = ({ watched }: Pick<FrameInput, 'watched'>, t: TaskNode): BoardRow['check'] => {
  if (t.stage === 'verify') return 'running';
  if (redMergeFor(watched, t)) return 'failed';
  const verdict = watched.verification?.[t.taskId]?.verdict;
  const run = quickCheck(watched, t.taskId, verdict?.seq ?? 0);
  return run === undefined ? verdictSaid(verdict) : run ? 'passed' : 'failed';
};

/** What a row carries only where its task has it. */
export const whereSaid = (t: TaskNode): Partial<Pick<TaskNode, 'review' | 'change'>> => ({ ...(t.review === undefined ? {} : { review: t.review }), ...(t.change === undefined ? {} : { change: t.change }) });
/** A task and a PR that opens it share facts. No task or no check evidence stays unavailable. A red merge marks only a row
 *  whose next move is that merge: one in review, or landing again, says what it is doing now. */
export const boardFacts = (f: Pick<FrameInput, 'watched'>, t: TaskNode | undefined, kind?: BoardKind): Pick<BoardRow, 'change' | 'review' | 'plan' | 'mergedAt' | 'goalLandedAt' | 'tokensSpent' | 'check' | 'redOnMerge'> => {
  if (t === undefined) return {};
  const check = boardCheck(f, t);
  return { ...factsOf(t), ...(check === undefined ? {} : { check }), ...(kind === 'merge' && redMergeFor(f.watched, t) ? { redOnMerge: true as const } : {}) };
};

export const boardIndex = (rows: readonly BoardRow[]): RowIndex => {
  const kept = indexes.get(rows);
  if (kept !== undefined) return kept;
  const sections: Record<BoardSection, number[]> = { 'needs you': [], running: [], landing: [], 'pull requests': [], 'done today': [] };
  const positions = new Map<string, { readonly pos: number; readonly offset: number }>();
  const kinds = new Map<BoardKind, number>();
  const landed: number[] = [];
  let idW = 1, wordW = 0, loud = 0, onGoal = 0;
  rows.forEach((row, pos) => {
    const group = sections[row.section];
    // A hand-built board may repeat a key: selection has always resolved its first occurrence.
    if (!positions.has(row.key)) positions.set(row.key, { pos, offset: group.length });
    group.push(pos);
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1);
    idW = Math.max(idW, row.measure?.id ?? widthOf(row.id));
    wordW = Math.max(wordW, row.measure?.word ?? widthOf(row.word.text));
    loud += Number(row.loud);
    const at = row.goalLandedAt ?? row.mergedAt;
    if (row.section !== 'done today' || at === undefined) return;
    landed.push(at);
    onGoal += Number(row.goalLandedAt !== undefined);
  });
  landed.sort((a, b) => a - b);
  const value = { positions, sections, kinds, idW, wordW, loud, landed, onGoal };
  indexes.set(rows, value);
  return value;
};

/** The kinds that stand in the Working lane with nothing running: one waits for its start, one for a press. */
const AT_REST = ['queued', 'closed'] as const;
export type Resting = { readonly kind: (typeof AT_REST)[number]; readonly count: number };
export const restingIn = ({ kinds }: RowIndex): readonly Resting[] =>
  AT_REST.flatMap((kind) => { const count = kinds.get(kind) ?? 0; return count === 0 ? [] : [{ kind, count }]; });
/** How many rows of the Working lane are at work: what its heading and the calm line both say. */
export const workingIn = (index: RowIndex): number => index.sections.running.length - restingIn(index).reduce((n, r) => n + r.count, 0);

/** Work on its goal's branch is said apart: it is in, and not yet where the goal lands. */
export const landedWords = ({ sections, onGoal }: RowIndex): string => {
  const merged = sections['done today'].length - onGoal;
  if (onGoal === 0) return `${String(merged)} landed today`;
  const there = `on ${onGoal === 1 ? 'its' : 'their'} goal’s branch`;
  return merged === 0 ? `${String(onGoal)} landed today ${there}` : `${String(merged)} landed today · ${String(onGoal)} ${there}`;
};

const sameRank = (a: BoardRow, b: BoardRow): boolean =>
  a.key === b.key && a.kind === b.kind && a.section === b.section && a.loud === b.loud && a.mergedAt === b.mergedAt && a.goalLandedAt === b.goalLandedAt;
const sameSlot = (a: BoardRow | undefined, b: BoardRow | undefined): boolean => {
  if (a === undefined || b === undefined || a.measure === undefined || b.measure === undefined) return false;
  return sameRank(a, b) && a.measure.id === b.measure.id && a.measure.word === b.measure.word;
};

/** Only known replacements may share an index. Membership, rank or width changes take the full reading. */
export const keepBoardIndex = (before: readonly BoardRow[], after: readonly BoardRow[], positions: readonly number[]): void => {
  const kept = indexes.get(before);
  if (kept === undefined || before.length !== after.length || !positions.every((pos) => sameSlot(before[pos], after[pos]))) return;
  indexes.set(after, kept);
};
