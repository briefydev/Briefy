// **What the corner says** (`dock-above.ts` stacks it): the client's own lines for as long as each stands, and what a room
// did while you were away.
import { UI } from '../../core/budgets.js';
import { trayUp } from '../modal-stack.js';
import { clockDue } from '../paint/living.js';
import type { Canvas } from './canvas.js';
import type { View } from './cockpit.js';
import { keptCols } from './cockpit-bar.js';
import { choiceRect, composerFit, composerRect, dockField, dockPane, trayLift, type Dock } from './cockpit-dock.js';
import { paneRects, paneRoom } from './cockpit-panes.js';
import { composerShape } from './cockpit-strip.js';
import { barOf } from './cockpit-talk.js';
import type { Toast } from './dialog.js';
import { aboveOf, counted, drawToasts, quietShare, unsaid } from './dock-above.js';
import type { FrameInput } from './frame.js';
import type { Rect, Rects } from './layout.js';

/** What just happened, over content in its corner (§0's toast, `dock-above.ts`).
 *  `extra.outcomes` has carried this since the floor — it was the dock's chip — and the cockpit drew nothing at
 *  all for it: every `say` went into the transcript and scrolled away, so an action taken from a dialog or the
 *  pointer had no acknowledgement. It was herdr's card in the corner until row 10 (the owner, 2026-09-16).
 *
 *  The dot's colour is the news, and so is the word in the message: a refusal wears `✕` whatever your
 *  terminal can show (`dialog.ts toastRows`). **Each toast keeps its own clock** (§B7): two things a second apart are two rows, the
 *  first goes when its own `UI.toastMs` is up and the second stays, and the stack never grows past three —
 *  a wall of them is a log, not feedback. */
const TOAST_MAX = 3;
const BORDER = 1;
const BORDERS = BORDER + BORDER;

const toastOf = (out: { readonly text: string; readonly undo: string; readonly note?: Toast['note']; readonly fault?: Toast['fault'] }): Toast => {
  const note: Toast['note'] = out.note ?? (out.text.startsWith('rejected:') ? 'fail' : out.undo === '' ? 'info' : 'ok');
  // A failure keeps every line: its card reads why out of all of them (a vendor's reason is on its last, row 117).
  if (note === 'fail') return { text: out.text, note, ...(out.fault === undefined ? {} : { fault: out.fault }) };
  const [head = '', ...rest] = out.text.split('\n');
  const body = out.undo === '' ? rest.join(' ') : `${rest.join(' ')}${rest.length === 0 ? '' : ' · '}^Z undoes ${out.undo}`;
  return { text: head, note, ...(body === '' ? {} : { body }) };
};

/** What a notice carries beside its words. */
const besideOf = (out: Pick<Toast, 'short' | 'card' | 'times'>): Pick<Toast, 'short' | 'card' | 'times'> => ({
  ...(out.short === undefined ? {} : { short: out.short }), ...(out.card === undefined ? {} : { card: out.card }), ...(out.times === undefined ? {} : { times: out.times }),
});

// The same words said again while they stand are one toast, counted (`dock-above.ts counted`).
export const toastsOf = (f: FrameInput): readonly Toast[] => {
  // A card on the screen says it itself.
  const up = trayUp(f) ? f.question?.questionId : undefined;
  const standing = f.extra.outcomes.filter((out) => f.live.now - out.at < UI.toastMs && (out.card === undefined || out.card !== up));
  // Each one standing says when it goes (`living.ts clockDue`): an idle frame is kept only until then (S167).
  for (const out of standing) clockDue(out.at + UI.toastMs);
  return [...awayOf(f), ...counted(standing).slice(-TOAST_MAX).map((out) => ({ ...toastOf(out), ...besideOf(out) }))];
};

/** What the room whose keys you hold did while you were away (rooms task row 6): its three lines, above the composer
 *  and never over its screen, until your first key there. */
const awayOf = (f: FrameInput): readonly Toast[] => {
  const away = f.ui.away ?? null;
  return away === null || f.ui.focus !== 'pty' || away.taskId !== f.ui.attached ? [] : away.lines.map((text) => ({ text, note: 'info' }));
};

/** Notices stay on the existing status bar while a terminal is displayed. */
export const drawNotices = (canvas: Canvas, v: View, rects: Rects, blocked: readonly Rect[]): void => {
  const offer = v.dock === undefined || v.dock.collapsed === true ? null : choiceRect(v.dock, rects.dock, aboveOf(v));
  drawToasts(canvas, unsaidToasts(v, rects.dock), noticeRect(v, rects), offer === null ? blocked : [...blocked, offer]);
};

const unsaidToasts = (v: View, rect: Rect): readonly Toast[] => {
  const d = v.dock;
  if (d === undefined || d.collapsed === true || d.held === true) return v.toasts ?? [];
  const room = paneRoom(dockPane(d, rect, aboveOf(v)), rect);
  const end = Math.max(0, d.lines.length - (d.back ?? 0));
  const shown = room === 0 ? [] : d.lines.slice(Math.max(0, end - room), end);
  return unsaid(v.toasts ?? [], shown, { atEnd: (d.back ?? 0) === 0 });
};

/** Whether a notice is one quiet line on the status bar: a terminal is displayed, and nothing is drawn over its rows. */
const onBar = (v: View): boolean => v.dock?.held === true || v.panes.some((p) => p.vendor === true);

const noticeRect = (v: View, rects: Rects): Rect & { readonly quiet?: boolean } => {
  if (onBar(v)) return statusNoticeRect(v.dock, rects.dock);
  const d = v.dock;
  const work = paneRects(v.tree, rects.work).at(-1)?.rect ?? rects.work;
  const at = work.h > BORDERS ? work : rects.dock;
  const bottom = at === work || d === undefined ? at.y + at.h - BORDER : composerRect(d, at).y - trayLift(d, at);
  return { x: at.x + BORDER, y: at.y + BORDER, w: Math.max(0, at.w - BORDERS), h: Math.max(0, bottom - at.y - BORDER) };
};

/** Read the bar's actual row, including a folded or risen composer, without changing any geometry. */
const statusNoticeRect = (d: Dock | undefined, rect: Rect): Rect & { readonly quiet: true } => {
  if (d === undefined) return { ...rect, h: 0, quiet: true };
  const at = composerRect(d, rect);
  const { draft, bar } = composerShape(d.strip, at, composerFit(d, rect));
  const w = d.strip.notice ?? draft.w;
  return { x: draft.x + draft.w - w, y: bar, w, h: Math.min(1, at.h), quiet: true };
};

/** The status bar laid out in what a notice on its row leaves, so it drops whole items instead of having one cut, for
 *  the frame and the pointer alike (R7). A card the bar names itself is not said a second time beside it. */
export const clearOfNotice = (f: FrameInput, r: Rects, given: View): View => {
  if (given.dock === undefined || !onBar(given)) return given;
  const named = f.status.hint.card;
  const v = { ...given, dock: given.dock, toasts: (given.toasts ?? []).filter((t) => t.card === undefined || t.card !== named) };
  const field = dockField(r.dock);
  const { room, takes } = quietShare(unsaidToasts(v, r.dock), field, keptCols(f.status));
  return { ...v, dock: { ...v.dock, strip: { ...v.dock.strip, notice: room, ...(takes === 0 ? {} : { bar: barOf(f, field - takes) }) } } };
};
