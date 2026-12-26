// R1 — every repo at once (§0e 13.8): one daemon serves every repo you have opened, and this is the one screen
// that shows all of their crews — a row per repo, its six columns counted with the glyph each state carries,
// the attached ones first. What used to take a terminal per repo.
import { BOARD_COLUMNS, type BoardColumn } from '../../core/board.js';
import { GLYPH } from '../../core/glyphs.js';
import type { RepoSummaryWire } from '../../core/rpc.js';
import { build } from '../paint/lay.js';
import { c, owned, p, type Cell, type Ink, type Row, type Screen } from '../paint/model.js';
import { keysFooter, rightAt, type Hint } from './parts.js';

/** The board's six columns in herdr's state hues (T17): running yellow, needs-you red, ready and done teal. */
const INK: Readonly<Record<BoardColumn, Ink>> = { inbox: 't4', running: 'busy', 'needs you': 'fail', ready: 'teal', done: 'teal', failed: 'fail' };
const MARK: Readonly<Record<BoardColumn, string>> = { inbox: GLYPH.queued, running: GLYPH.working, 'needs you': GLYPH.needsYou, ready: GLYPH.take, done: GLYPH.done, failed: GLYPH.failed };
const NAME_AT = 4;
const COUNTS_AT = 30;
const COUNT_WIDTH = 5;
/** The glyph and its space, before the number. */
const COUNT_LEAD = 2;

const REPOS_KEYS: readonly Hint[] = [
  { key: '↑↓', label: 'move' },
  { key: '⏎', label: 'switch' },
  { key: 'g', label: 'graph' },
  { key: 'esc', label: 'back' },
];

const countCells = (r: RepoSummaryWire): readonly Cell[] =>
  BOARD_COLUMNS.flatMap((col, i): Cell[] => {
    const n = r.counts[col] ?? 0;
    return [...(i === 0 ? [] : [p(' ')]), c(n === 0 ? 't4' : INK[col], MARK[col]), p(' '), c(n === 0 ? 't4' : 't2', String(n).padEnd(COUNT_WIDTH - COUNT_LEAD))];
  });

const repoRow = (r: RepoSummaryWire, { focused, width, mine }: { readonly focused: boolean; readonly width: number; readonly mine: boolean }): Row => {
  const b = build(focused ? 'focus' : 'base').put('plain', ' ');
  if (focused) b.put('bar', '▌');
  else b.put(mine ? 'accent' : r.attached ? 't3' : 't4', r.attached ? GLYPH.tool : '·');
  b.at(NAME_AT).put(mine ? 't1' : 't2', r.name).at(COUNTS_AT);
  for (const cell of countCells(r)) b.put(cell.ink, cell.text);
  return owned(rightAt(b, [c('t3', `${String(r.tasks)} task${r.tasks === 1 ? '' : 's'}`)], focused ? 'focus' : 'base', width), { kind: 'task', id: `repo:${r.repo}` });
};

/** `mine` is the repo this session is attached to, by path — the one row that is not a switch (17.1). */
export type Repos = { readonly repos: readonly RepoSummaryWire[]; readonly index: number; readonly width: number; readonly mine?: string };

export const reposScreen = (v: Repos): Screen => {
  const attached = v.repos.filter((r) => r.attached).length;
  const legend = build('base').pad(NAME_AT).put('t4', 'repo').at(COUNTS_AT);
  for (const [i, col] of BOARD_COLUMNS.entries()) legend.put('plain', i === 0 ? '' : ' ').put('t4', col.padEnd(COUNT_WIDTH));
  return {
    id: 'R1',
    name: 'briefy — repos',
    rows: [
      rightAt(build('raise').put('plain', ' ').put('t1', 'repos').put('plain', '  ').put('t3', 'every repo the background service serves'), [c('t3', `${String(attached)} attached · ${String(v.repos.length)} known`)], 'raise', v.width),
      legend.row(),
      ...v.repos.map((r, i) => repoRow(r, { focused: i === v.index, width: v.width, mine: r.repo === v.mine })),
      ...(v.repos.length === 0 ? [build('base').pad(NAME_AT).put('t4', 'no repo has run a task yet').row()] : []),
      ...keysFooter(REPOS_KEYS),
    ],
  };
};
