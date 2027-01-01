// The menu takes rows above the composer. Notices float over content in their corner, without taking rows.
// Both reuse the dialog grammar; the existing outcomes clock owns when notices disappear.
import { c, widthOf, type Cell } from '../paint/model.js';
import { clipWhole, clipWords } from '../paint/lay.js';
import { toastRows, type Toast } from './dialog.js';
import type { Modal, View } from './cockpit.js';
import { cardWords, faultCard } from './fault-card.js';
import { wipe, type Canvas } from './canvas.js';
import { groundOf } from '../theme.js';
import type { Rect } from './layout.js';

/** The two things that stand above the composer: the menu on top of the stack, and the toasts. A card is not one of
 *  them: every card grows out of the composer in its tray, the one home for all of them, and the toasts stand over it
 *  (`glass-box.ts`). */
export type Above = { readonly menu: Modal | null; readonly toasts: readonly Toast[] };

export const NOTHING_ABOVE: Above = { menu: null, toasts: [] };

/** Read off the frame's own model: the menu is drawn here only while it is the dialog on top — a card over it
 *  takes the keys, and a menu nobody can type at is not drawn (`modal-stack.ts`). */
export const aboveOf = (v: Pick<View, 'modals' | 'toasts'>): Above => {
  const top = v.modals?.at(-1);
  return { menu: top?.kind === 'menu' ? top : null, toasts: v.toasts ?? [] };
};

/** Only the menu participates in layout. Notice rows are drawn by `drawToasts`, after the surface. */
export const aboveRows = (a: Above): readonly (readonly Cell[])[] => a.menu?.cells ?? [];

type Stacked = { readonly toast: Toast; readonly rows: readonly (readonly Cell[])[] };
/** Each toast's rows in the order the corner stacks them, quiet ones over failures, in the existing notice grammar without
 *  a separator: a rule made a fleeting line look like another pane. */
const stacked = (toasts: readonly Toast[], room: number): readonly Stacked[] => [
  ...toasts.filter((t) => t.note !== 'fail').map((toast) => ({ toast, rows: toastRows(toast, room) })),
  ...toasts.filter((t) => t.note === 'fail').map((toast) => ({ toast, rows: faultCard(toast.text, room, { corner: true, fault: toast.fault, ...(toast.times === undefined ? {} : { times: toast.times }) }) })),
];

/** **Never more than three**: a wall of toasts is a log, not feedback. */
const TOAST_MAX = 3;
const tall = (kept: readonly Stacked[]): number => kept.reduce((n, s) => n + s.rows.length, 0);

/** What waits, counted, naming the chat where each of them is also said there (`engine/say.ts`: all but a key's hint). */
const moreOf = (waiting: readonly Stacked[]): string =>
  waiting.length === 0 ? '' : `+${String(waiting.length)} more${waiting.every((s) => s.toast.note !== 'hint') ? ' · in the chat' : ''}`;

/** Cut where it must be, and never to nothing: not even the first word fitting, it is cut inside it, with its `…`. */
const clipped = (text: string, room: number): string => clipWhole(text, room) || clipWords(text, room);

/** A notice on one line: a failure's words after its ✕ in the failure's ink (`fault-card.ts cardWords`); any other as the
 *  status bar says it, all of it or its maker's fewer words. */
const lineOf = (t: Toast, room: number): readonly Cell[] => {
  if (t.note === 'fail') return [c('fail', clipped(cardWords(t.text, t.fault), room))];
  const forms = quietForms(t);
  return [c('t3', forms.find((said) => widthOf(said) <= room) ?? clipped(forms.at(-1) ?? '', room))];
};

/** **Whole toasts**, kept from the foot of the stack up (failures stand under the quiet ones), at most `TOAST_MAX` and no
 *  taller than the corner, those that wait counted on a row above. **The foot always stands**, the newest failure or
 *  else the newest notice: too tall for the corner whole, it is said on its one line, the count above it or, in a
 *  corner of one row, beside it where it fits. */
export const fittedStack = (toasts: readonly Toast[], room: number, rows: number): readonly (readonly Cell[])[] => {
  const all = stacked(toasts, room);
  const foot = all.at(-1);
  if (foot === undefined || rows <= 0) return [];
  const from = all.findIndex((_, i) => i >= all.length - TOAST_MAX && tall(all.slice(i)) + (i > 0 ? 1 : 0) <= rows);
  const more = moreOf(all.slice(0, from < 0 ? -1 : from));
  if (from >= 0) return [...(more === '' ? [] : [[c('t4', more)]]), ...all.slice(from).flatMap((s) => s.rows)];
  const line = lineOf(foot.toast, room);
  if (more === '') return [line];
  if (rows > 1) return [[c('t4', more)], line];
  const beside = ` · ${more}`;
  return widthOf(line.map((cell) => cell.text).join('')) + widthOf(beside) <= room ? [[...line, c('t4', beside)]] : [line];
};

const CORNER_COLS = 64;

/** Keep the content corner above overlapping dialogs; never leave a fragment beside their glass. */
const clearCorner = (corner: Rect, blocked: readonly Rect[]): Rect => blocked.reduce((room, box) => {
  const overlaps = box.x < room.x + room.w && box.x + box.w > room.x && box.y < room.y + room.h && box.y + box.h > room.y;
  return overlaps ? { ...room, h: Math.max(0, box.y - room.y) } : room;
}, corner);

/** Paint only the notice's own cells, held clear of borders, composer and opened dialogs. */
export const drawToasts = (canvas: Canvas, toasts: readonly Toast[], given: Rect & { readonly quiet?: boolean }, blocked: readonly Rect[] = []): void => {
  const corner = clearCorner(given, blocked);
  if (corner.w <= 0 || corner.h <= 0 || toasts.length === 0) return;
  const rows = given.quiet === true ? quietToasts(toasts, corner.w).slice(-corner.h) : fittedStack(toasts, Math.min(CORNER_COLS, corner.w), corner.h);
  const w = Math.max(0, ...rows.map((r) => r.reduce((n, cell) => n + widthOf(cell.text), 0)));
  const at = { x: corner.x + corner.w - w, y: corner.y + corner.h - rows.length, w, h: rows.length };
  wipe(canvas, at, groundOf(given.quiet === true || toasts.every((t) => t.note === 'hint') ? 'sidebarBg' : 'panelBg'));
  for (const [i, row] of rows.entries()) canvas.put(at.x, at.y + i, row, w);
};

/** The status bar keeps notices to one quiet line each. The old room-entry key lesson belongs in help;
 *  repeating it here would replace the room's state and model with key prose. */
const quietToasts = (toasts: readonly Toast[], room: number): readonly (readonly Cell[])[] =>
  onOneLine(toasts).map((t) => [c('t3', quietForms(t).find((said) => widthOf(said) <= room) ?? clipWhole(quietForms(t).at(-1) ?? '', room))]);

const onOneLine = (toasts: readonly Toast[]): readonly Toast[] => toasts.filter((t) => !t.text.endsWith(' talks to Briefy, it keeps running · /done checks it'));

/** A notice on one line: all of it, then its maker's fewer words where it has them. */
const quietForms = (t: Toast): readonly string[] => [[t.text, t.body], ...(t.short === undefined ? [] : [[t.short]])]
  .map((said) => [...said, (t.times ?? 1) > 1 ? `×${String(t.times)}` : ''].filter(Boolean).join(' ').replace(/\s+/gu, ' '));

/** The status bar's row shared with the newest notice: the columns the notice may use, and those it takes with the gap
 *  before it — none where nothing is said. A hint the bar never gives up (`keeps`, its widths, whole first) holds its
 *  place: a card that waits is when the key to it matters. It is whole where any form of the notice fits beside it. */
export const quietShare = (toasts: readonly Toast[], field: number, keeps: readonly number[]): { readonly room: number; readonly takes: number } => {
  const rooms = keeps.length === 0 ? [field] : keeps.map((cols) => Math.max(0, field - cols - BAR_GAP));
  const newest = onOneLine(toasts).at(-1);
  if (newest === undefined) return { room: field, takes: 0 };
  const least = Math.min(...quietForms(newest).map(widthOf));
  const room = rooms.find((cols) => least <= cols) ?? rooms.at(-1) ?? field;
  const cols = (quietToasts([newest], room)[0] ?? []).reduce((n, cell) => n + widthOf(cell.text), 0);
  return { room, takes: cols === 0 ? 0 : cols + BAR_GAP };
};
const BAR_GAP = 2;

/** A row's words with its runs of space folded to one: wrapped and indented rows compare as the line they came from. */
const words = (text: string): string => text.split(' ').filter((w) => w !== '').join(' ');

/** Whether the conversation rows the dock shows already say a toast's words: they **end** a row there, alone or
 *  after whatever the row opens with (`7/7  `, `⏺ `), and the line may have wrapped across rows. Ending a row is
 *  the test because a said line is a line of its own: `copied` inside `the file was copied to x` is not it. */
const shows = (rows: readonly (readonly Cell[])[], toast: Toast): boolean => {
  const said = words(toast.body === undefined ? toast.text : `${toast.text} ${toast.body}`);
  let run = '';
  for (const r of rows) {
    run = words(`${run} ${r.map((cell) => cell.text).join('')}`);
    if (said !== '' && (run === said || run.endsWith(` ${said}`))) return true;
  }
  return false;
};

/** The toasts the dock draws, given the conversation rows it shows (task row 62, 2026-10-04): every one but those
 *  whose words those rows already say. `say.ts` writes each line to the conversation and to the corner, and the
 *  corner is right where the chat cannot show it — a folded dock has no rows here, so it keeps them all — and noise
 *  where it can: the Briefy tab drew `● repo: repo` under the conversation's own `repo: repo`. */
export const unsaid = (toasts: readonly Toast[], rows: readonly (readonly Cell[])[], o: { readonly atEnd: boolean } = { atEnd: true }): readonly Toast[] => {
  if (rows.length === 0) return toasts;
  const read = words(rows.map((r) => r.map((cell) => cell.text).join('').replace(GLASS, ' ')).join(' '));
  return toasts.filter((t) => !(t.note === 'fail' ? o.atEnd && read.includes(words(cardWords(t.text, t.fault))) : shows(rows, t)));
};

/** The glass a failure's card is drawn on, which is not words. A failure's card is read whole — its mark, what failed
 *  and why, across the rows it wrapped to — never by a title alone, which many failures share (task row 117); and only
 *  while the conversation is at its end: scrolled back, an older card in the same words is not this one. */
const GLASS = /[▗▄▖▝▀▘▐▌╭─╮│╰╯]/gu;

/** The same words said again while they stand, as one: the newest of them, in its place, counted (2026-10-05) — three
 *  presses of one refused item stacked three identical rows. */
export const counted = <T extends { readonly text: string }>(standing: readonly T[]): readonly (T & { readonly times?: number })[] =>
  standing.flatMap((out, i) => {
    if (standing.findLastIndex((o) => o.text === out.text) !== i) return [];
    const times = standing.filter((o) => o.text === out.text).length;
    return [times > 1 ? { ...out, times } : out];
  });

/** How many rows of the dock the two take: what the conversation gives up. */
export const aboveHeight = (a: Above): number => aboveRows(a).length;
