// S9 from the review the daemon sent (§4a): the files of the change with their deltas, the hunk you are on open
// with a real gutter, and the reviewer's finding tinted onto that hunk. The client parses nothing — the hunks
// arrive cut, the findings arrive placed (review-wire.ts); this only lays them out.
import { leftSaid, lockSaid } from '../../core/changes.js';
import type { Finding } from '../../core/hunks.js';
import type { RowReview } from '../../core/board-row.js';
import { blockingIn, foundWord, isBlocking, settledWord } from '../../harness/severity.js';
import type { Look } from '../caps.js';
import type { DiffView } from '../live.js';
import type { Screen } from '../paint/model.js';
import { activeFindings, findingsHere, type Review, type ReviewHunk } from '../review.js';
import { lengthWords } from '../usage.js';
import type { TaskNode, WorkerNode } from '../tree.js';
import { modelOf } from '../worker-model.js';
import type { Rect } from './layout.js';
import { findingReview, REVIEW_KEYS, type File, type Hunk, type Review as ReviewView } from './review.js';

/** A hunk's lines with their numbers: removed lines count on the old side, everything else on the new. */
const gutter = (h: ReviewHunk): readonly Hunk[] => {
  let old = h.at;
  let fresh = h.at;
  return h.lines.map((raw): Hunk => {
    const sign = raw.startsWith('+') ? '+' : raw.startsWith('-') ? '−' : ' ';
    const text = sign === ' ' ? raw.replace(/^ /u, '') : raw.slice(1);
    const line = sign === '−' ? old : fresh;
    if (sign !== '+') old += 1;
    if (sign !== '−') fresh += 1;
    return { line: String(line), sign, text };
  });
};

/** A file's delta is the sum of its hunks'. */
const deltaOf = (mine: readonly ReviewHunk[]): { readonly added: number; readonly removed: number } => ({ added: mine.reduce((n, h) => n + h.added, 0), removed: mine.reduce((n, h) => n + h.removed, 0) });

/** The file the cursor is in: open, its hunk in the gutter, the finding on that hunk tinted under it. */
const openFile = (path: string, mine: readonly ReviewHunk[], here: ReviewHunk, said: Finding | undefined): File => ({
  path,
  ...deltaOf(mine),
  open: true,
  hunks: gutter(here),
  ...(said === undefined ? {} : { finding: { level: foundWord(said), settled: settledWord(said), by: 'reviewer', text: said.claim } }),
});

const filesOf = (r: Review): readonly File[] => {
  const here = r.hunks[r.at];
  const said = findingsHere(r)[0];
  const order = [...new Set(r.hunks.map((h) => h.file))];
  return order.map((path): File => {
    const mine = r.hunks.filter((h) => h.file === path);
    if (here?.file === path) return openFile(path, mine, here, said);
    return { path, ...deltaOf(mine) };
  });
};

/** `worker`: the model the task's worker ran on, '' where it is not known. */
export type ReviewInput = { readonly review: Review; readonly brief: string; readonly worker?: string };

/** The model a task's newest worker ran on: a task handed on or resumed keeps its older, rotated workers first. */
export const workerModel = (tree: { readonly tasks: Readonly<Record<string, Pick<TaskNode, 'workers'>>>; readonly workers: Readonly<Record<string, Pick<WorkerNode, 'model' | 'unnamed'>>> }, taskId: string): string => { const w = tree.workers[tree.tasks[taskId]?.workers.at(-1) ?? '']; return w === undefined ? '' : modelOf(w); };

/** The header names the reviewer that ran — never the task's own worker, whose model it is not (T64 row 3). */
export const NOT_REVIEWED = 'not reviewed yet';

const hunkReview = ({ review, brief, worker = '' }: ReviewInput): ReviewView => {
  const blockers = blockingIn(review.findings).length;
  const locks = [lockSaid(review.quiet ?? []), leftSaid(review.uncommitted ?? [])].filter((said) => said !== '').join(' · ');
  return {
    ...(locks === '' ? {} : { locks }),
    of: `#${review.taskId} ${brief}`.trim(),
    hunks: `${String(review.hunks.length)} hunk${review.hunks.length === 1 ? '' : 's'}`,
    blockers: `${String(blockers)} must-fix`,
    model: `${review.reviewer === '' ? NOT_REVIEWED : review.reviewer}${worker === '' ? '' : ` · worker ${worker}`}`,
    files: filesOf(review),
    keys: REVIEW_KEYS,
    ...((review.armed ?? null) === null ? {} : { said: review.said }),
  };
};

/** A finding's new-side line, already in memory. Removed lines never consume a new-side number. */
const codeAt = (hunks: readonly ReviewHunk[], finding: Finding): string => {
  for (const hunk of hunks) {
    if (finding.path !== hunk.file && !finding.path.endsWith(`/${hunk.file}`)) continue;
    const found = gutter(hunk).find((line) => line.sign !== '−' && line.line === String(finding.line));
    if (found !== undefined) return found.text;
  }
  return '';
};

type PaneInput = {
  readonly review: Review;
  readonly row?: { readonly review?: RowReview };
  /** The held review event's stamp. A row's updatedAt also changes for unrelated work. */
  readonly reviewedAt?: number;
  readonly now: number;
  /** Index in the active findings, blocking first; owned by the tab, not a hunk cursor. */
  readonly selected?: number;
  readonly fileErrors?: DiffView['fileErrors'];
};

/** The board tab's renderer. `rect` is its interior; rows are local to it, ready for the caller's canvas.
 *  The row's verdict is authoritative, even while an older finding body is still held. No IO belongs here. */
const reviewPane = (input: PaneInput, rect: Rect): Screen => {
  const fact = input.row?.review;
  const age = input.reviewedAt === undefined || fact?.state !== 'reviewed' ? '' : `reviewed ${lengthWords(Math.max(0, input.now - input.reviewedAt))} ago`;
  const ordered = activeFindings(input.review.findings);
  const selected = Math.max(0, Math.min(ordered.length - 1, input.selected ?? 0));
  return findingReview({
    taskId: input.review.taskId,
    age,
    fact,
    selected,
    findings: ordered.map((f, at) => {
      const split = /\n|\.(?:\s+|$)/u.exec(f.claim);
      const end = split === null ? f.claim.length : split.index + (split[0].startsWith('.') ? 1 : 0);
      return { path: f.path, line: f.line, claim: f.claim.slice(0, end).trim(), sentence: (f.claim.slice(end).trim() || f.claim).replaceAll(/\s+/gu, ' '), blocking: isBlocking(f.severity), ...(f.fixed === undefined ? {} : { settled: foundWord(f) }), code: at === selected ? input.fileErrors?.[f.path] ?? codeAt(input.review.hunks, f) : '' };
    }),
  }, rect);
};

/** One live-review entry point: the current hunk model, or interior rows when a caller supplies a rect. */
export function liveReview(input: ReviewInput): ReviewView;
export function liveReview(input: PaneInput, rect: Rect, look: Look): Screen;
export function liveReview(input: ReviewInput | PaneInput, rect?: Rect, look?: Look): ReviewView | Screen {
  if ('now' in input && rect !== undefined && look !== undefined) return reviewPane(input, rect);
  return hunkReview('brief' in input ? input : { review: input.review, brief: '' });
}
