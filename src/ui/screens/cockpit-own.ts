// A headless worker's pane as the cockpit builds it from the frame (P1, split from `cockpit-live.ts` at the
// 300-line cap, R6): what the pane draws — the stream, the status row, the hits — and the two words the pane's
// title and its last row say while the worker is holding on you (§6).
import { c, type Cell, type Ink, type Placement, type RowHit } from '../paint/model.js';
import type { FrameInput } from './frame.js';
import type { Rect } from './layout.js';
import { contentIndexAt, windowInto, type Pane } from './cockpit-panes.js';
import { turnLines, turnsOf } from './turn-fold.js';
import { paneKey } from '../../engine/motion.js';
import { lastWorkerOf } from '../tree.js';
import { tabOf, type Cockpit } from '../cockpit-tree.js';
import { CLOSED_ROW, PARKED_ROW, roomHead } from '../../core/words.js';
import { KEY } from '../keys.js';
import { streamPane } from './stream-pane.js';
import type { Seen } from './live-worker.js';

/** What the status row says stops the worker in front of you (T18 row 1; the owner, 2026-09-20). No key does
 *  it — a worker is interfered with through its own row's menu and nowhere else — so the row says where that
 *  menu is rather than naming a chord that would be a second way in. */
const PAUSE_HINT = 'its row\'s menu pauses it';

/** Briefy's rendering of a headless worker's stream, laid out to the pane's width, with its status row apart
 *  and one hit per row (slice #2). */
export const ownPane = (f: FrameInput, subject: string, o: { readonly to: number; readonly focused: boolean; readonly pane?: string; /** The worker's hue (row 8). */ readonly hue?: Ink; /** The rows the pane shows (`pictureRoom`). */ readonly room?: number | undefined }): { readonly own: readonly (readonly Cell[])[]; readonly living: readonly Cell[]; readonly next?: readonly Cell[]; readonly hits: readonly (RowHit | null)[]; readonly pictures: readonly (Placement | null)[] } => {
  const flashes = f.live.flashes;
  const hovered = hoveredCall(f, subject, o.pane);
  const pane = streamPane({ tree: f.live.tree, taskId: subject, names: f.conversation.screen.names, watched: f.watched, now: f.live.now, waiting: waitingOn(f, subject), still: stillOf(f), to: o.to, room: o.room, back: backOf(f, o.pane), folds: f.ui.callFolds, details: f.ui.details, hint: hintOf(f, subject, o), images: f.images, ...(flashes === undefined ? {} : { flashes }), ...(hovered === undefined ? {} : { hovered }) });
  return { own: pane.rows, living: pane.living, ...(pane.next === undefined ? {} : { next: pane.next }), hits: pane.hits, pictures: pane.pictures };
};

/** How far back the pane is scrolled; a source laid out for no pane stands at its live end. */
const backOf = (f: FrameInput, pane: string | undefined): number => (pane === undefined ? 0 : (tabOf(f.ui.cockpit).panes[pane]?.back ?? 0));

/** The call the pointer rests on in this pane (T18 row 4), off the hit the hover carries: a turn's fold line
 *  names no call, and a pointer on another pane names nothing here. */
const hoveredCall = (f: FrameInput, subject: string, pane: string | undefined): Seen | undefined => {
  const h = f.ui.hover;
  if (pane === undefined || h?.pane !== pane || h.hit?.kind !== 'call') return undefined;
  const id = h.hit.id;
  return f.watched.calls[subject]?.find((seen) => seen.id === id);
};

/** One animation in the whole room (P1): the pane's glyph turns only while the dock's own live edge is idle —
 *  and not at all when motion is off (`/motion`, T18 row 1). */
const stillOf = (f: FrameInput): boolean => f.glyphs.reader || f.glyphs.ascii || f.conversation.screen.busy || (f.conversation.sent ?? []).length > 0 || f.conversation.alive === false;

/** The chord that interrupts the worker, on the pane that has the keys and only while it runs (row 1). */
const hintOf = (f: FrameInput, subject: string, o: { readonly focused: boolean }): string =>
  o.focused && f.ui.attached === null && f.live.tree.tasks[subject]?.state === 'running' ? PAUSE_HINT : '';

/** The quiet word after a worker pane's title while it is holding on you (§6). A card put away with Esc is
 *  still pending and this is the only thing on the screen that says where it went — a card you hid with no way
 *  back is a worker stopped for no visible reason, which is the one failure this surface may not have. */
export const waitingNote = (f: FrameInput, subject: string | null): string | null => {
  if (closedRoom(f, subject)) return `${CLOSED_ROW} · ${KEY.attach} opens it again`;
  const q = f.question;
  if (q === null || subject === null || q.taskId !== subject) return null;
  const said = lastWorkerOf(f.live.tree, subject)?.held === 'parked' ? PARKED_ROW : 'waiting on you';
  return f.ui.cardHidden === q.questionId ? `${said} · ↵ reopens the card` : said;
};

/** A room whose CLI closed keeps its last screen — a crash's reason is only there — and its title says the rest
 *  (2026-10-01): the CLI's own "resume this session with …" is a line for a shell the room does not have. */
const closedRoom = (f: FrameInput, subject: string | null): boolean => {
  const t = subject === null ? undefined : f.live.tree.tasks[subject];
  return t?.room === true && roomHead(t.lastAction) === CLOSED_ROW;
};

/** What the worker is holding on, for the pane's own last row — the question itself, not the fact that there is
 *  one: the title says that already, and the row is where a reader finds out what it is (P1). */
const waitingOn = (f: FrameInput, subject: string): string | null => {
  const q = f.question;
  if (q?.taskId !== subject) return null;
  return f.ui.cardHidden === q.questionId ? `${q.text} · ↵ reopens the card` : q.text;
};

/** What the pane carries of its source beyond the lines: the vendor flag, or the living row, the hits and the
 *  pictures (row 9). */
export const sourceFields = (source: { readonly vendor: unknown; readonly pictures: readonly (Placement | null)[] } | { readonly living?: readonly Cell[]; readonly next?: readonly Cell[]; readonly hits?: readonly (RowHit | null)[]; readonly pictures?: readonly (Placement | null)[] }): Pick<Pane, 'vendor' | 'living' | 'next' | 'hits' | 'pictures'> =>
  'vendor' in source ? { vendor: true, ...(source.pictures.some((pic) => pic !== null) ? { pictures: source.pictures } : {}) } : { ...(source.living === undefined ? {} : { living: source.living }), ...(source.next === undefined ? {} : { next: source.next }), ...(source.hits === undefined ? {} : { hits: source.hits }), ...(source.pictures === undefined ? {} : { pictures: source.pictures }) };

/** The pane with the line the pointer rests on lifted (T18 row 4), through the very window the pane draws
 *  its lines through (`contentIndexAt`, R7) — so the lifted row is the row under the hand and not an
 *  arithmetic copy. The pane as it was, wherever the pointer is not — and over a picture, whose hand says it opens:
 *  a lifted ground is a stripe across the box, and the cells written again under it erase an iTerm2 or sixel picture. */
export const lifted = (f: FrameInput, pane: Pane, rect: Rect): Pane => {
  const h = f.ui.hover;
  if (h?.pane !== pane.id) return pane;
  const lift = contentIndexAt(pane, rect, h.column, h.row)?.index;
  return lift === undefined || pane.hits?.[lift]?.kind === 'picture' ? pane : { ...pane, lift };
};

/** The call a row stands for, by the id its timeline knows it by: a run of looking is keyed by its first call. */
const LOOK = 'look:';
const callOf = (hit: RowHit | null | undefined): string | null => (hit?.kind === 'call' ? (hit.id.startsWith(LOOK) ? hit.id.slice(LOOK.length) : hit.id) : null);

/** **Where you are** in a pane read back through (the owner, 2026-11-11): the turn its top row belongs to — the
 *  nearest call at or above it, else the first below — as `turn 3 of 7 · ✓ 6 calls · 2 files · 14s`. Nothing at
 *  the live end, on a worker's own terminal, or where the worker has made one turn or none: there is no "where". */
export const hereOf = (f: FrameInput, pane: Pane, rect: Rect, subject: string | null): Pick<Pane, 'here'> => {
  if (subject === null || pane.vendor === true || (pane.back ?? 0) <= 0) return {};
  const seen = f.watched.calls[subject] ?? [];
  const turns = turnsOf(seen);
  const id = turns.length > 1 ? callNear(pane.hits ?? [], windowInto(pane, rect).top) : null;
  const at = id === null ? -1 : seen.findIndex((s) => s.id === id);
  const turn = turns.findIndex((t) => at >= t.from && at < t.to);
  const line = turnLines(seen)[turn];
  return line === undefined ? {} : { here: { turn, cells: [c('t3', `turn ${String(turn + 1)} of ${String(turns.length)}`), c('t4', ` · ${line.summary}`)] } };
};
/** The call a row at or above `top` stands for, nearest first; else the first below it. */
const callNear = (hits: readonly (RowHit | null)[], top: number): string | null => {
  for (let i = Math.min(top, hits.length - 1); i >= 0; i -= 1) {
    const id = callOf(hits[i]);
    if (id !== null) return id;
  }
  return hits.slice(top + 1).map(callOf).find((id) => id !== null) ?? null;
};

/** What a pane wears for where it stands in its tab: the rows that arrived under it while it is read back through
 *  (`pane-new.ts`), and its `✕` (`pane-close.ts`) — a pane of a worker tab is yours to close; the Briefy tab's are
 *  the tab itself (`cockpit-tree.ts closePane`). */
export const placeOf = (cockpit: Cockpit, id: string): Pick<Pane, 'unseen' | 'closable'> => {
  const at = tabOf(cockpit).panes[id];
  if (at === undefined) return {};
  return { ...(at.unseen === undefined ? {} : { unseen: at.unseen }), ...(cockpit.front ? {} : { closable: true }) };
};

/** The pane's pulse (T18 row 5), off the same flash map the sidebar's mark and the ended row read (R7). */
export const pulseOf = (f: FrameInput, subject: string | null): Pick<Pane, 'pulse'> => {
  const flash = subject === null ? undefined : f.live.flashes?.[paneKey(subject)];
  return flash === undefined ? {} : { pulse: { ink: flash.ink, left: flash.left } };
};

/** The text selected in this pane (T18 row 7), where the selection is this pane's. */
export const selectionIn = (f: FrameInput, pane: string): Pick<Pane, 'selection'> => {
  const sel = f.ui.selection;
  return sel?.pane === pane ? { selection: { from: sel.from, to: sel.to } } : {};
};
