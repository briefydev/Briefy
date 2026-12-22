// PR facts for the existing row and details model. The inspector owns wrapping and placement.
import type { PrFacts, PrWire } from '../../core/rpc.js';
import { lifecycleState, type LifecycleState } from '../../core/lifecycle.js';
import { bold, c, p, widthOf, type Cell, type Ink } from '../paint/model.js';
import { cellsWide, clipWords, padEnd } from '../paint/lay.js';
import { markOf, type State } from './cockpit-sidebar.js';
import { inkOf } from '../theme.js';
import { boardFacts } from './board-index.js';
import type { BoardRow } from './board-model.js';
import type { FrameInput } from './frame.js';
import { forWord, isUnknown, wordOf } from '../../core/schema.js';

const REVIEWS: Readonly<Record<PrFacts['reviewDecision'], string>> = {
  '': 'no review decision', APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required',
};
const CHECK_SAID: Readonly<Record<string, string>> = { pending: 'running', pass: 'passed', fail: 'failed' };
const MERGE: Readonly<Record<PrFacts['mergeability'], string>> = {
  MERGEABLE: 'mergeable', CONFLICTING: 'conflicts', UNKNOWN: 'mergeability pending',
};
const COMMENT_PREVIEWS = 2;
const COMMENT_PREVIEW_COLS = 96;
const ID_WIDTH = 5;
const STATUS_GAP = 2;
const JOIN = ' · ';
const TITLE_FLOOR = 8;
/** Past the first status a row says the next only while its title keeps this many columns. */
const TITLE_ROOM = 24;
const checksOf = (facts: PrFacts): { readonly pass: number; readonly fail: number; readonly pending: number; readonly full: string } => {
  const counts = { pass: 0, fail: 0, pending: 0 };
  // A state this build does not know has not passed: it is counted with the ones still running.
  for (const check of facts.checks) counts[isUnknown(check.state) ? 'pending' : check.state]++;
  const more = facts.checksTruncated ? '+' : '';
  return { ...counts, full: `Checks: ${String(counts.pass)} passed, ${String(counts.fail)} failed, ${String(counts.pending)} running${more}` };
};

const boardPrFacts = (pr: PrWire): readonly Cell[] => {
  const facts = pr.facts;
  if (facts === undefined) return [c('t3', pr.readError ? `GitHub unavailable: ${pr.readError}` : 'GitHub status has not been read yet')];
  const checks = checksOf(facts);
  const review = forWord(REVIEWS, facts.reviewDecision, wordOf(facts.reviewDecision));
  const count = facts.unresolvedComments.length;
  const comments = `${String(count)}${facts.commentsTruncated ? '+' : ''} unresolved comment${count === 1 ? '' : 's'}`;
  const merge = forWord(MERGE, facts.mergeability, wordOf(facts.mergeability));
  const words = [
    checks.full,
    `Review: ${review}`,
    comments,
    `${merge}${facts.mergeStateStatus === '' ? '' : ` (${facts.mergeStateStatus.toLowerCase()})`}`,
    ...facts.checks.map((check) => `${check.name}: ${forWord(CHECK_SAID, check.state, wordOf(check.state))}`),
    ...facts.unresolvedComments.slice(0, COMMENT_PREVIEWS).map((comment) => clipWords(
      `${comment.author || 'reviewer'}${comment.path === '' ? '' : ` on ${comment.path}`}: ${comment.body}`.replace(/\s+/gu, ' '),
      COMMENT_PREVIEW_COLS,
    )),
    ...(pr.readError ? [`GitHub unavailable: ${pr.readError} · showing last known status`] : []),
  ];
  return words.map((word) => c('t3', word));
};

const prPrefix = (pr: PrWire): string => pr.readError
  ? `#${String(pr.number)} unavailable · ` : pr.facts === undefined ? '' : `#${String(pr.number)} · `;

type Status = { readonly text: string; readonly state: State };
const some = (count: string, word: string, state: State): readonly Status[] => (count === '0' ? [] : [{ text: `${count} ${word}`, state }]);
const IDLE = (text: string): Status => ({ text, state: 'idle' });
const REVIEW_BLOCKS: Readonly<Record<PrFacts['reviewDecision'], readonly Status[]>> = {
  '': [], APPROVED: [], CHANGES_REQUESTED: [{ text: 'changes asked', state: 'failed' }], REVIEW_REQUIRED: [IDLE('needs review')],
};
/** GitHub's reasons a pull request with no conflict may still not be merged. */
const HELD: Readonly<Record<string, Status>> = { DRAFT: IDLE('draft'), BLOCKED: IDLE('blocked'), BEHIND: IDLE('behind base'), UNKNOWN: IDLE('merge unknown'), DIRTY: { text: 'conflicts', state: 'failed' } };
const MERGES: Readonly<Record<PrFacts['mergeability'], Status>> = {
  MERGEABLE: { text: 'mergeable', state: 'done' }, CONFLICTING: { text: 'conflicts', state: 'failed' }, UNKNOWN: IDLE('merge unknown'),
};
/** What stands between a pull request and its merge, the one that blocks it first. A list GitHub cut says so (`+`). */
const blocksOf = (facts: PrFacts): readonly Status[] => {
  const checks = checksOf(facts);
  const count = facts.unresolvedComments.length;
  const counted = (n: number, o: { readonly cut: boolean }): string => `${String(n)}${o.cut && n > 0 ? '+' : ''}`;
  const cutChecks = { cut: facts.checksTruncated };
  const conflicts = facts.mergeability === 'CONFLICTING';
  // A review asked for is why GitHub holds it, and a conflict is said once.
  const held = conflicts || facts.reviewDecision === 'REVIEW_REQUIRED' ? undefined : HELD[facts.mergeStateStatus];
  return [
    ...(conflicts ? [MERGES.CONFLICTING] : []),
    ...some(counted(checks.fail, cutChecks), 'failed', 'failed'), ...forWord(REVIEW_BLOCKS, facts.reviewDecision, []),
    ...some(counted(checks.pending, cutChecks), 'running', 'working'),
    ...some(counted(count, { cut: facts.commentsTruncated }), count === 1 && !facts.commentsTruncated ? 'comment' : 'comments', 'idle'),
    ...(held === undefined ? [] : [held]),
  ];
};
/** With nothing in its way, GitHub's own word; never mergeable over a list that was cut. */
const clearOf = (facts: PrFacts): Status =>
  facts.mergeability === 'MERGEABLE' && (facts.checksTruncated || facts.commentsTruncated) ? IDLE('more to read') : forWord(MERGES, facts.mergeability, MERGES.UNKNOWN);
/** What a row says: an unread one first, then Briefy's own work on it, then what GitHub says blocks it. */
const saidOf = (pr: PrWire, own: Status): readonly Status[] => {
  if (pr.readError) return [{ text: 'unavailable', state: own.state }];
  if (pr.fixing !== '' || pr.facts === undefined || !['open', 'waiting'].includes(pr.state)) return [own];
  const blocks = blocksOf(pr.facts);
  return blocks.length > 0 ? blocks : [pr.state === 'waiting' ? own : clearOf(pr.facts)];
};
/** The statuses that fit: the first while the title keeps a few columns, each next one while it keeps plenty. */
const fitting = (said: readonly Status[], room: number, least: number): readonly Status[] => {
  let used = STATUS_GAP - JOIN.length;
  const kept = said.findIndex((status, i) => {
    used += JOIN.length + widthOf(status.text);
    return room - used < (i === 0 ? least : TITLE_ROOM);
  });
  return kept < 0 ? said : said.slice(0, kept);
};
const inkFor = (status: Status, loud: Ink): Ink => (status.state === 'failed' ? markOf('failed').ink : loud);

/** A pull request's row between its mark and its age: the number, its title, and what blocks it at the right. */
export const prRowCells = (r: BoardRow, pr: PrWire, width: number): readonly Cell[] => {
  const title = r.title.slice(prPrefix(pr).length);
  const id = clipWords(width < TITLE_ROOM ? r.id : padEnd(r.id, ID_WIDTH), width);
  const room = Math.max(0, width - widthOf(id) - 1);
  if (room === 0) return [c('t3', id)];
  const said = fitting(saidOf(pr, { text: r.word.text, state: r.loud ? 'failed' : 'idle' }), room, Math.min(TITLE_FLOOR, widthOf(title)));
  const tail = said.flatMap((status, i) => [i === 0 ? p(' '.repeat(STATUS_GAP)) : c('t4', JOIN), c(inkFor(status, inkOf('overlay0')), status.text)]);
  const wide = Math.max(0, room - cellsWide(tail));
  return [c('t3', id), p(' '), c('t1', padEnd(clipWords(title, wide), wide)), ...tail];
};

/** The board's existing PR row, kept apart from task indexing; the details band reads `pr` and `numbers`. */
const PR_LOOK: Readonly<Record<LifecycleState<'pr'>, { readonly state: State; readonly word: string; readonly loud: boolean } | null>> = {
  open: { state: 'idle', word: 'open', loud: false },
  waiting: { state: 'idle', word: 'approval', loud: false },
  stopped: { state: 'failed', word: 'stopped', loud: true },
  merged: null,
  closed: null,
};
const prBody = (pr: PrWire): string => pr.readError
  ? `GitHub unavailable: ${pr.readError} · ${pr.url}`
  : pr.fixing === '' ? pr.url : `a fix is on it (#${pr.fixing}) · ${pr.url}`;
export const prRow = (f: FrameInput, pr: PrWire): BoardRow | null => {
  const look = !lifecycleState('pr', pr.state) ? { state: 'failed' as const, word: `unknown (${pr.state})`, loud: true }
    : pr.fixing === '' ? PR_LOOK[pr.state] : { state: 'working' as const, word: 'fixing', loud: false };
  if (look === null) return null;
  const [shown = { text: look.word, state: look.state }] = saidOf(pr, { text: look.word, state: look.state });
  const ink: Ink = look.loud ? markOf(look.state).ink : inkOf('overlay0');
  const task = f.live.tree.tasks[pr.workId];
  const title = task?.brief ?? pr.branch;
  return {
    ...boardFacts(f, task), pr,
    key: `#${String(pr.number)}`, section: 'pull requests', kind: 'pr',
    // A shape of its own for each state: on a pane too narrow for its word, the mark alone says it.
    mark: markOf(shown.state, 'symbols'), id: `#${String(pr.number)}`,
    title: `${prPrefix(pr)}${title}`,
    word: c(ink, pr.readError ? 'unavailable' : look.word),
    head: [bold(c(inkOf('text'), `#${String(pr.number)}`)), c(inkOf('overlay1'), ` · ${look.word} · ${pr.branch} → ${pr.base} · from #${pr.workId}`)],
    body: prBody(pr),
    numbers: boardPrFacts(pr), chips: [], opens: pr.workId, loud: look.loud,
  };
};
