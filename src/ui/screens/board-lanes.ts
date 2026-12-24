// Lane addresses and disclosures stay cheap: a folded lane never asks its tasks for a presentation.
import { bold, c, p, widthOf, type Cell, type RowHit } from '../paint/model.js';
import { takeCells } from '../paint/lay.js';
import { BOARD_SECTIONS, type Board, type BoardSection } from './board-types.js';
import { boardIndex, restingIn, workingIn, type Resting } from './board-index.js';
import { markOf } from './cockpit-sidebar.js';

export const HEAD = 1;
export const GAP = 1;
const SIDES = 3;
const TITLES: Readonly<Record<BoardSection, string>> = { 'needs you': 'Needs you', running: 'Working', landing: 'Landing', 'pull requests': 'Pull requests', 'done today': 'Done today' };
const DEFAULT_CLOSED: ReadonlySet<BoardSection> = new Set(['pull requests', 'done today']);
/** **An empty lane is not drawn** (the owner, 2026-11-26): `Landing 0`, `Pull requests 0` and `Done today 0` were six
 *  rows of a narrow pane that said nothing. The two lanes that say how the project stands now keep their heading at
 *  nought — nothing needs you, nothing is working — so a calm board still reads as a board. */
const ALWAYS: ReadonlySet<BoardSection> = new Set(['needs you', 'running']);
const counts = new Intl.NumberFormat('en-US');
export type Section = { readonly section: BoardSection; readonly positions: readonly number[]; readonly from: number; readonly end: number; readonly folded: boolean; /** What the heading counts. */ readonly count: number; /** The rows it does not count, said beside it. */ readonly resting: readonly Resting[] };
/** A list's fewest rows beside its headings before the details band gives way: a marker at each end and a row. */
export const MARKED_FLOOR = 3;
export const selectedLane = (rows: Board['rows'], at: string | null): BoardSection | undefined => {
  const pos = boardIndex(rows).positions.get(at ?? '')?.pos;
  return pos === undefined ? undefined : rows[pos]?.section;
};
export const laneClosed = (view: Board['view'], section: BoardSection, selected?: BoardSection): boolean =>
  view?.folded?.[section] ?? (DEFAULT_CLOSED.has(section) && section !== selected);

const grouped = new WeakMap<ReturnType<typeof boardIndex>, Map<string, readonly Section[]>>();
export const sectionsOf = (b: Board): readonly Section[] => {
  const index = boardIndex(b.rows);
  const selected = selectedLane(b.rows, b.at);
  const closed = BOARD_SECTIONS.map((s) => laneClosed(b.view, s, selected));
  const key = closed.map(Number).join('');
  const cache = grouped.get(index) ?? new Map<string, readonly Section[]>();
  let sections = cache.get(key);
  if (sections === undefined) {
    let from = GAP;
    sections = BOARD_SECTIONS.flatMap((section, i) => {
      const positions = index.sections[section];
      if (positions.length === 0 && !ALWAYS.has(section)) return [];
      const folded = closed[i] === true;
      const end = from + HEAD + (folded ? 0 : positions.length) + GAP;
      const running = section === 'running';
      const group = { section, positions, from, end, folded, count: running ? workingIn(index) : positions.length, resting: running ? restingIn(index) : [] };
      from = end;
      return [group];
    });
    cache.set(key, sections);
    grouped.set(index, cache);
  }
  return sections;
};
export const headHit = (s: Section): RowHit | null =>
  s.positions.length === 0 ? null : { kind: 'board-lane', section: s.section };
/** The rows at rest by their word, by the mark they wear where the pane has no room for it, or as one number. */
const restingSaid = (resting: readonly Resting[], room: number): string => {
  const said = (name: (r: Resting) => string): string => resting.map((r) => ` · ${counts.format(r.count)} ${name(r)}`).join('');
  const words = said((r) => r.kind);
  const marks = said((r) => markOf(r.kind === 'queued' ? 'idle' : 'closed').text);
  const all = resting.length === 0 ? '' : ` +${counts.format(resting.reduce((n, r) => n + r.count, 0))}`;
  return [words, marks].find((s) => widthOf(s) <= room) ?? all;
};
export const headLine = (s: Section, w: number, fresh: number): readonly Cell[] => {
  const count = `  ${counts.format(s.count)}`;
  const resting = restingSaid(s.resting, w - widthOf(TITLES[s.section]) - widthOf(count) - SIDES);
  const note = s.section === 'done today' && fresh > 0 ? `   ${counts.format(fresh)} new` : '';
  const title = takeCells(TITLES[s.section], Math.max(0, w - widthOf(count) - widthOf(resting) - widthOf(note) - SIDES));
  const empty = s.positions.length === 0;
  const mark = empty ? p(' ') : c('t4', s.folded ? '▶' : '▼');
  return [p(' '), mark, p(' '), empty ? c('t3', title) : bold(c('t2', title)), c('t4', `${count}${resting}`), ...(note === '' ? [] : [c('accent', note)])];
};
