// Mount the existing task renderers inside the board shell; no IO or alternate rendering lives here.
import { c, p, row, widthOf, type Row } from '../paint/model.js';
import { startReview } from '../review.js';
import type { DiffView } from '../live.js';
import { canvasOf } from './canvas.js';
import { checksPane } from './checks.js';
import type { Verification } from '../verification.js';
import { changesRoom, drawChanges, emptyChange, filesOf } from './diff.js';
import type { ChangesView } from './diff-chrome.js';
import { liveReview } from './live-review.js';
import type { BoardRow } from './board-model.js';
import { paneSubject, type Board } from './board-types.js';
import type { Rect } from './layout.js';
import { diffPane, emptyRows, type Diff } from './cockpit.js';
import { changeOf } from './diff-held.js';
import { boardTabs } from './board-tabs.js';
import type { Pane } from './cockpit-panes.js';
import type { Room } from './scroll.js';

const taskInfo = (subject: BoardRow): ChangesView['task'] => {
  const { opens: id, title, agent: model = '', body: summary, change, kind } = subject;
  return { id, title, model, summary, glyph: kind === 'merge' ? '✓' : kind === 'failed' ? '✕' : '●', ...(change === undefined ? {} : { change }) };
};
/** One read state for all three task tabs. Running Changes keeps its planned watching state. */
const readState = (o: { readonly tab: 'changes' | 'review' | 'checks'; readonly due: boolean | undefined; readonly held: boolean; readonly ended?: Diff['ended'] }): 'idle' | 'reading' | 'held' => {
  if (o.held) return 'held';
  if (o.tab === 'changes' && o.ended === undefined) return 'idle';
  return o.due === true ? 'reading' : 'idle';
};
const checksHeld = (v: Verification | undefined): boolean =>
  v?.loaded === true || (v?.verdict !== null && v?.verdict !== undefined) || v?.error !== undefined;
const ending = (b: Board, held: DiffView | null): Pick<Diff, 'ended'> => {
  if (b.empty?.ended === 'reading') return { ended: readState({ tab: 'changes', due: b.diffDue, held: held !== null, ended: b.empty.ended }) === 'reading' ? 'reading' : 'empty' };
  return b.empty?.ended === undefined ? {} : { ended: b.empty.ended };
};
const heldDiff = (held: DiffView | null, task: string, b: Board): Pick<Diff, 'task' | 'hunks' | 'files' | 'loaded' | 'fileErrors' | 'ended' | 'unread'> => ({
  task, ...changeOf(held, task), fileErrors: held?.fileErrors, ...ending(b, held),
  ...(held?.unread === undefined ? {} : { ended: 'unread', unread: held.unread }),
});
const wholeAt = (b: Board): Pick<Diff, 'back' | 'left' | 'focused' | 'folds' | 'ended' | 'merged' | 'unread' | 'planned'> => ({
  ...(b.folds === undefined ? {} : { folds: b.folds }),
  ...b.empty, back: b.local?.top ?? 0, left: b.left ?? 0, focused: b.focused,
});

/** What the held change carries beside its hunks, each only where it has it. */
const heldParts = (held: DiffView): Pick<ChangesView, 'loaded' | 'fileErrors' | 'quiet' | 'uncommitted'> => ({
  ...(held.loaded === undefined ? {} : { loaded: held.loaded }),
  ...(held.fileErrors === undefined ? {} : { fileErrors: held.fileErrors }),
  ...(held.quiet === undefined ? {} : { quiet: held.quiet }),
  ...(held.uncommitted === undefined ? {} : { uncommitted: held.uncommitted }),
});

const changesOf = (b: Board, subject: BoardRow, held: DiffView): ChangesView => {
  const files = held.files ?? filesOf(held.hunks);
  const { selected, top = 0 } = b.local ?? {};
  return {
    task: taskInfo(subject), scope: 'branch', upTo: '', hunks: held.hunks, files,
    ...heldParts(held),
    selected: files.find((file) => file.file === selected)?.file ?? files[0]?.file ?? null,
    viewed: [], hunkTop: top, left: b.left,
  };
};
const lookOf = (b: Board) => b.look ?? { theme: 'clay' as const, depth: 'truecolor' as const };
const selectedOf = (b: Board): number => Number(b.local?.selected ?? 0);
const message = (text: string): readonly Row[] => [row('none', [c('t3', ` ${text}`)])];
const NO_CHECKS: Verification = { verdict: null, seqs: [], loaded: true };

const emptyTaskRows = (b: Board, task: string, held: DiffView | null, rect: Rect): readonly Row[] => {
  const diff: Diff = {
    task, ...changeOf(held, task), ...b.empty, ...ending(b, held),
    ...(held?.unread === undefined ? {} : { ended: 'unread', unread: held.unread }),
  };
  return emptyRows(diff, Math.max(1, rect.w - 1), 't3').map((cells) => row('none', [p(' '), ...cells]));
};

const reviewRows = (b: Board, subject: BoardRow, held: DiffView | null, rect: Rect): readonly Row[] => {
  const review = startReview(subject.opens, { checkout: '', hunks: held?.hunks ?? [], findings: [], ...held?.review });
  const fact = subject.review === undefined ? {} : { review: subject.review };
  return liveReview({ review, row: fact, now: b.now ?? 0, selected: selectedOf(b), fileErrors: held?.fileErrors }, rect, lookOf(b)).rows;
};
const checkRows = (b: Board, taskId: string, rect: Rect): readonly Row[] => {
  const canvas = canvasOf(rect.w, rect.h, 'none');
  checksPane(canvas, rect, { taskId, verification: b.verification ?? NO_CHECKS, ...(b.local?.selected === undefined ? {} : { selected: selectedOf(b) }) }, lookOf(b));
  return canvas.rowsOut();
};
const pendingRows = (b: Board, held: DiffView | null): readonly Row[] | null => {
  if (b.tab === 'review' && readState({ tab: 'review', due: b.diffDue, held: held !== null }) === 'reading') return message('reading the review…');
  return b.tab === 'checks' && readState({ tab: 'checks', due: b.checksDue, held: checksHeld(b.verification) }) === 'reading' ? message('reading checks…') : null;
};

const taskRows = (b: Board, subject: BoardRow, rect: Rect): readonly Row[] => {
  const held = b.reading?.taskId === subject.opens ? b.reading : null;
  const inside = { ...rect, x: 0, y: 0 };
  const waiting = pendingRows(b, held);
  if (waiting !== null) return waiting;
  if (b.tab === 'checks') return checkRows(b, subject.opens, inside);
  if (b.tab === 'review') return held?.unread === undefined ? reviewRows(b, subject, held, inside) : message(held.unread);
  const canvas = canvasOf(rect.w, rect.h, 'none');
  const view = changesOf(b, subject, held ?? { taskId: subject.opens, hunks: [] });
  drawChanges(canvas, inside, emptyChange(view) ? { ...view, empty: emptyTaskRows(b, subject.opens, held, inside) } : view, lookOf(b));
  return canvas.rowsOut();
};

export const boardTaskRows = (b: Board, rect: Rect): readonly Row[] => {
  const subject = paneSubject(b);
  if (subject === undefined) return message('Select a task on Board');
  return subject.opens === '' ? message('No task data for this row') : taskRows(b, subject, rect);
};

/** Expand the existing whole-change document inside the same retained Changes tab. */
export const wholeChanges = (b: Board | undefined): Diff | null => {
  if (b?.tab !== 'changes' || b.local?.whole !== true) return null;
  const task = b.task ?? paneSubject(b)?.opens;
  if (!task) return null;
  const held = b.reading?.taskId === task ? b.reading : null;
  return { ...wholeAt(b), ...heldDiff(held, task, b) };
};

/** Reserve the whole diff's counter before choosing the shell's compact tab controls. */
export const wholeChangesPane = (b: Board, rect: Rect): Pane | null => {
  const whole = wholeChanges(b);
  if (whole === null) return null;
  const pane = diffPane(whole, rect);
  const counter = pane.counter === undefined ? '' : ` ${pane.counter} `;
  const title = boardTabs(b, Math.max(0, rect.w - widthOf(counter)), b.tab);
  // Keep the document's identity in the existing underline row, beside the retained tab controls.
  const label = typeof pane.title === 'string' ? pane.title : '';
  return { ...pane, title: { ...title, under: [...(title.under ?? []), c('t4', ` ${label}`)] } };
};

/** The Changes preview scrolls its own held lines, rather than scrolling the pinned file list and footer. */
export const boardTaskRoom = (b: Board, rect: Rect): Room => {
  const subject = paneSubject(b);
  if (b.tab !== 'changes' || subject === undefined || b.reading === undefined || b.reading === null) return { total: 0, shown: 0 };
  return changesRoom(rect, changesOf(b, subject, b.reading), lookOf(b));
};
