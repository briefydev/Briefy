// The lit row owns the facts; switching only changes the selected label and its existing underline.
import { BOARD_TABS, type BoardTab } from '../cockpit-tree.js';
import { bold, c, p, widthOf, type Cell } from '../paint/model.js';
import type { BoardRow } from './board-model.js';
import { paneSubject, type Board } from './board-types.js';
import type { Pane } from './cockpit-panes.js';
import { markOf } from './cockpit-sidebar.js';
import type { Rect } from './layout.js';
import { retainedTabs } from '../../engine/attached-reads.js';
import type { HeldTab } from '../../engine/attach.js';
import { sameFields } from '../../core/json.js';
import { CHECK_MARK } from '../verification.js';
import { clockDue, withDue } from '../paint/living.js';

type Title = Exclude<NonNullable<Pane['title']>, string>;
const NARROW = 50;
const BORDERS = 2;
const FULL_LABELS = 34;
const WIDE_GAP = '   ';
const NARROW_GAP = '  ';
const CYCLE = '[ ]';
const labels = new WeakMap<BoardRow, Map<string, Title>>();
const emptyLabels = new Map<string, Title>();
const number = new Intl.NumberFormat('en-US');
const CHECKS: Readonly<Record<NonNullable<BoardRow['check']>, string>> = { passed: CHECK_MARK.ok, running: markOf('working').text, failed: CHECK_MARK.fail, 'not run': CHECK_MARK['not run'] };

const changeCount = (change: BoardRow['change']): string => {
  const { added = 0, removed = 0 } = change ?? {};
  return [added > 0 ? `+${number.format(added)}` : '', removed > 0 ? `−${number.format(removed)}` : ''].filter(Boolean).join(' ');
};
const reviewCount = (review: BoardRow['review']): string => {
  const findings = review?.state === 'reviewed' ? review.blocking + review.other : 0;
  return findings === 0 ? '' : number.format(findings);
};
const countsOf = (row: BoardRow | undefined): readonly (readonly [string, string])[] => [
  ['Board', ''],
  ['Changes', changeCount(row?.change)],
  ['Review', reviewCount(row?.review)],
  ['Checks', row?.check === undefined ? '' : CHECKS[row.check]],
];

const tabCells = (name: string, count: string, i: number, o: { readonly narrow: boolean; readonly selected: boolean }): readonly Cell[] => [
  ...(i > 0 ? [p(o.narrow ? NARROW_GAP : WIDE_GAP)] : []),
  o.selected ? bold(c('t1', name)) : c('t3', name),
  ...(count !== '' && !o.narrow ? [c(o.selected ? 't2' : 't4', ` ${count}`)] : []),
];

const compactTitle = (facts: ReturnType<typeof countsOf>, active: BoardTab): Title => {
  const [name = '', count = ''] = facts[BOARD_TABS.indexOf(active)] ?? [];
  const next = BOARD_TABS[(BOARD_TABS.indexOf(active) + 1) % BOARD_TABS.length] ?? 'board';
  const from = widthOf(name + NARROW_GAP);
  return {
    cells: [...tabCells(name, count, 0, { narrow: true, selected: true }), c('t4', `${NARROW_GAP}${CYCLE}`)],
    under: [c('accent', '─'.repeat(widthOf(name)))],
    tabs: [{ id: active, from: 0, to: widthOf(name) }, { id: next, from, to: from + widthOf(CYCLE) }],
  };
};
/** **A row of tabs, as the pane's own tabs are drawn**: the chosen one bold in the content ink with the accent's rule
 *  under it, the rest quiet, a gap between each; each tab's columns, for a click. The one drawing for a row of tabs: the
 *  Changes pane's scopes take it when more than one of them is served (`diff-chrome.ts SCOPE_SAID`). */
const tabStrip = (facts: readonly (readonly [string, string])[], chosen: number, { narrow }: { readonly narrow: boolean }): { readonly cells: readonly Cell[]; readonly spans: readonly { readonly from: number; readonly to: number }[]; readonly under: readonly Cell[] } => {
  const cells = facts.flatMap(([name, count], i) => tabCells(name, count, i, { narrow, selected: i === chosen }));
  const spans = facts.map(([name], at) => {
    const prefix = facts.flatMap(([word, count], i) => i < at ? tabCells(word, count, i, { narrow, selected: false }) : []);
    const from = prefix.reduce((n, cell) => n + widthOf(cell.text), 0) + (at === 0 ? 0 : widthOf(narrow ? NARROW_GAP : WIDE_GAP));
    return { from, to: from + widthOf(name) };
  });
  const lit = spans[chosen] ?? { from: 0, to: 0 };
  return { cells, spans, under: [p(' '.repeat(lit.from)), c('accent', '─'.repeat(lit.to - lit.from))] };
};
const fullTitle = (facts: ReturnType<typeof countsOf>, active: BoardTab, { narrow }: { readonly narrow: boolean }): Title => {
  const strip = tabStrip(facts, BOARD_TABS.indexOf(active), { narrow });
  return { cells: strip.cells, tabs: strip.spans.map((span, at) => ({ id: BOARD_TABS[at] ?? 'board', ...span })), under: strip.under };
};
export const boardTabs = (b: Board, width: number, active: BoardTab = 'board'): Title => {
  if (!Number.isSafeInteger(width) || width < 0) throw new RangeError('board tab width must be a nonnegative safe integer');
  const row = paneSubject(b);
  const narrow = width - BORDERS < NARROW;
  const compact = width < FULL_LABELS;
  const cache = row === undefined ? emptyLabels : labels.get(row) ?? new Map<string, Title>();
  const key = `${String(narrow)}:${String(compact)}:${active}`;
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const value = compact ? compactTitle(countsOf(row), active) : fullTitle(countsOf(row), active, { narrow });
  cache.set(key, value);
  if (row !== undefined) labels.set(row, cache);
  return value;
};

type HeldBoard = HeldTab<Pane, Board, { readonly key: object; readonly due: number }>;
const frames = new WeakMap<Board['rows'], { readonly input: { board: Board; rect: Rect }; readonly tabs: ReturnType<typeof retainedTabs<HeldBoard>> }>();
/** A board's rows identify its data revision; the attachment machinery holds each subject's pane. */
const framesOf = (board: Board, rect: Rect): ReturnType<typeof retainedTabs<HeldBoard>> => {
  let held = frames.get(board.rows);
  if (held === undefined) {
    const input = { board, rect };
    const tabs = retainedTabs<HeldBoard>({
      seq: () => 0,
      key: (subject) => ({ subject: JSON.stringify([input.board.subject?.opens, input.board.at]), revision: subject, cols: input.rect.w, rows: input.rect.h, theme: input.board.look?.theme ?? 'clay' }),
      visible: () => `${input.board.tab ?? 'board'}:${input.board.view?.peek ?? 'board'}`,
      initial: () => ({ frame: null, data: input.board, local: { key: {}, due: 0 } }),
      draw: () => undefined,
      failed: (_, message) => { throw new Error(message); },
    });
    held = { input, tabs };
    frames.set(board.rows, held);
  }
  held.input.board = board;
  held.input.rect = rect;
  return held.tabs;
};
const reusableFrame = (held: HeldBoard | undefined, key: object, now: number): held is HeldBoard & { readonly frame: Pane } =>
  held !== undefined && held.frame !== null && Object.keys(held.local.key).length === Object.keys(key).length
  && sameFields(held.local.key, key) && now >= (held.data.now ?? 0) && now < held.local.due;

/** Local windows and pointer hits travel with the retained frame, including its next motion deadline. */
export const retainedBoardPane = (b: Board, rect: Rect, draw: () => Pane): Pane => {
  const tabs = framesOf(b, rect);
  tabs.sync();
  const tab = `${b.tab ?? 'board'}:${b.view?.peek ?? 'board'}`;
  const held = tabs.held(tab);
  const { now = 0, look, ...state } = b;
  const key = { ...state, ...rect, depth: look?.depth };
  if (reusableFrame(held, key, now)) {
    clockDue(held.local.due);
    return held.frame;
  }
  const drawn = withDue(draw);
  tabs.keep(tab, { frame: drawn.value, data: b, local: { key, due: drawn.asked } });
  return drawn.value;
};
