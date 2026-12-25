// The board, drawn through its viewport and caches: five fixed lanes, adjacent rows and one selection band.
import { describe, expect, it, vi } from 'vitest';
import { c } from '../paint/model.js';
import { heldDue } from '../paint/living.js';
import { inkOf } from '../theme.js';
import { markOf } from './cockpit-sidebar.js';
import { boardPane, boardRoom } from './cockpit-board.js';
import { drawPane, paneInner, paneRoom, titleTabAt, type Pane } from './cockpit-panes.js';
import { canvasOf } from './canvas.js';
import type { Board, BoardRow } from './board-model.js';
import type { Cell } from '../paint/model.js';
import { BOARD_FACTS, boardRow } from '../../evals/board-fixture.js';
import { reduceTree, restoreTree } from '../tree.js';
import { reviewerHarness } from '../../harness/review-fixture.js';
import { reviewInOneCall } from '../../harness/review-call.js';
import { filedTask } from '../../harness/fixture.js';
import { boardRowOf } from '../../harness/board-list.js';
import { taskIn } from '../../memory/store.js';
import { ok } from '../../core/result.js';
import { cockpitFrom, paneRoomsOf } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { layout } from './layout.js';
import { paintRow, surfaceBackground } from '../paint/paint.js';
import type { Look } from '../theme.js';
import * as boardDrawing from './cockpit-board.js';
import { compose, renderGrid } from '../../engine/grid.js';
import { runsOfRow, type Cell as GridCell } from '../../core/cell.js';
import { between } from '../paint/lay.js';
import { inspectorLines, inspectorRows } from './board-inspector.js';
import { row as paintModelRow } from '../paint/model.js';
import { createHash } from 'node:crypto';
import { planFrame, type FrameInput } from './frame.js';
import { BOARD_MODES, BOARD_STATES, boardMenuFrame, boardModeFrame, crowdedBoardFrame, inspectorFrame, realBoard } from '../../evals/board-frame-fixture.js';
import { movedCell } from '../paint/moving.js';
import { BOARD_PANE, DIFF_PANE, boardLocalTo, boardTabOf, focusPane, scrolledIn, selectBoardTab, selectedIn, tabOf, type BoardTab } from '../cockpit-tree.js';
import { keyContext } from '../../evals/kit.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import type { Verified } from '../verification.js';
import { boardTabs } from './board-tabs.js';
import { DIFF_HUNKS } from './diff-fixture.js';
import { targetAt } from './cockpit-hit.js';
import { patchedUi } from '../ui-patch.js';
import { BOARD_MENU, rowMenuLayout } from './row-menu.js';
import { ADAPTER } from './adapter.js';
import { cliFace } from '../../providers/index.js';

const row = (o: Partial<BoardRow> & Pick<BoardRow, 'key' | 'section'>): BoardRow => ({
  kind: 'working',
  mark: markOf('working'),
  id: o.key,
  title: `task ${o.key}`,
  word: c(inkOf('overlay0'), '4m02s'),
  time: c('t4', '4m02s'),
  agent: 'codex',
  head: [c(inkOf('text'), `#${o.key}`)],
  body: `what #${o.key} is doing`,
  chips: [],
  opens: o.key,
  loud: false,
  ...o,
});

const ROWS: readonly BoardRow[] = [
  row({ key: '81', section: 'needs you', kind: 'answer', mark: markOf('blocked'), title: 'build a next.js app', word: c(markOf('blocked').ink, 'answer'), loud: true, body: 'Open http://localhost:3000 in your Chrome and drive the flow?', chips: [{ key: 'd', label: 'Diff', line: '/diff 81' }] }),
  row({ key: '83', section: 'needs you', kind: 'merge', mark: markOf('done'), word: c(markOf('done').ink, 'merge'), loud: true }),
  row({ key: '84', section: 'running' }),
  row({ key: '#2', section: 'pull requests', kind: 'pr', id: '#2', mark: markOf('idle'), word: c(inkOf('overlay0'), 'open'), opens: '84' }),
];

const RECT = { x: 0, y: 0, w: 52, h: 32 };
const FRAME_SIZES = [[200, 50], [120, 40]] as const;
const board = (o: Partial<Board> = {}): Board => ({ rows: ROWS, look: { theme: 'clay', depth: 'truecolor' }, at: null, focused: false, ...o });
const text = (line: readonly Cell[]): string => line.map((cell) => cell.text).join('');
/** A pane's lines, all of them, through the window API every pane is drawn through. */
const all = (p: Pane): readonly (readonly Cell[])[] => p.lines.slice(0, p.lines.length);
const lines = (b: Board, rect = RECT): readonly string[] => all(boardPane(b, rect)).map(text);
const titleText = (p: Pane): string => typeof p.title === 'string' ? p.title : text(p.title?.cells ?? []);
const drawnRow = (p: Pane, key: string): readonly Cell[] => all(p)[p.hits?.findIndex((h) => h?.kind === 'board' && h.key === key) ?? -1] ?? [];
const inspection = (p: Pane): readonly (readonly Cell[])[] => all(p).filter((l) => l.some((cell) => cell.surface === 'inspect'));
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const HEAD_WORDS = /^\s*(?:[▼▶]\s+)?(Needs you|Working|Landing|Pull requests|Done today)\b/u;
const holdTierFrames = (frames: readonly unknown[], columns: number, rows: number, depth: Look['depth']): void => {
  expect(frames).toMatchSnapshot(`${String(columns)}x${String(rows)} ${depth}`);
};
const drawnFrame = (input: FrameInput) => {
  const { columns, rows } = input.size;
  const view = cockpitFrom(input);
  return {
    view, rect: layout(columns, rows, view.geometry).diff, screen: cockpitScreen(view),
    painted: compose(planFrame(input), { cols: columns, rows, ground: '' }).cells,
  };
};
// Board scenarios own this rectangle. Full-screen integration snapshots below own the
// surrounding chrome; interaction checks still compare every painted cell outside the board.
const boardFrame = ({ screen, rect }: Pick<ReturnType<typeof drawnFrame>, 'screen' | 'rect'>): readonly string[] =>
  screen.rows.slice(rect.y, rect.y + rect.h).map((row) => text(between(row.cells, rect.x, rect.x + rect.w)));
const paneOfFrame = (input: FrameInput): Pane => {
  const drawn = drawnFrame(input);
  if (drawn.view.board === undefined) throw new Error('missing board');
  return boardPane(drawn.view.board, drawn.rect);
};
const insideBoard = ({ painted, rect }: ReturnType<typeof drawnFrame>, columns: number) =>
  painted.filter((_, i) => Math.floor(i / columns) > rect.y && Math.floor(i / columns) < rect.y + rect.h - 1 && i % columns > rect.x && i % columns < rect.x + rect.w - 1);
const outsideBoard = ({ painted, rect }: ReturnType<typeof drawnFrame>, columns: number) =>
  painted.filter((_, i) => Math.floor(i / columns) < rect.y || Math.floor(i / columns) >= rect.y + rect.h || i % columns < rect.x || i % columns >= rect.x + rect.w);
const boardKeys = (pane: Pane): readonly string[] => (pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []);
const laneHeads = (pane: Pane): readonly number[] => all(pane).flatMap((line, i) => HEAD_WORDS.test(text(line)) ? [i] : []);
/** One list scrolled anywhere: the pane holds exactly its room, and every heading under the first line has the blank
 *  between lanes above it; the first line may be the heading of the lane scrolled into. */
const holdListScroll = (b: Board, rect: typeof RECT): void => {
  for (const top of [0, 5, 999_999]) {
    const scrolled = boardPane({ ...b, top }, rect);
    const words = all(scrolled).map(text);
    for (const head of laneHeads(scrolled)) if (head > 0) expect(words[head - 1]?.trim()).toBe('');
    expect(all(scrolled)).toHaveLength(paneRoom(scrolled, rect));
  }
};
const holdLaneLayout = (b: Board, rect: typeof RECT): void => {
  for (const at of ['1', '2', '3', '20', '49']) {
    const selected = { ...b, at };
    expect(boardKeys(boardPane(selected, rect))).toContain(at);
    holdListScroll(selected, rect);
  }
};
const holdTabRoundTrips = (base: FrameInput, { front }: { readonly front: boolean }): void => {
  const { columns, rows } = base.size;
  const cockpit = focusPane(front ? base.ui.cockpit : selectedIn(base.ui.cockpit, '1'), front ? BOARD_PANE : DIFF_PANE);
  const reading = { taskId: '1', hunks: DIFF_HUNKS, review: { checkout: '', reviewer: 'reviewer', findings: [
    { path: 'src/http/upload.ts', line: 118, severity: 'must-fix', claim: 'Keep the retry budget.' },
  ] } };
  const verdict: Verified = { type: 'task.verified', taskId: '1', passed: false, checks: [
    { name: 'types', ok: true, evidence: 'types clean', rule: '' },
    { name: 'tests', ok: false, evidence: 'retry budget failed', rule: '' },
  ], seq: 1, at: 1 };
  let input: FrameInput = {
    ...base, ui: { ...base.ui, selected: front ? null : '1', cockpit },
    extra: { ...base.extra, diff: reading, boardReads: { [tabOf(cockpit).id]: reading } },
    watched: { ...base.watched, verification: { '1': { verdict, seqs: [1], loaded: true } } },
  };
  const first = drawnFrame(input);
  const board = first.view.board;
  if (board === undefined) throw new Error('board frame missing');
  const held = new Map<BoardTab, typeof first.painted>();
  const inspect = (expected: BoardTab): void => {
    const frame = drawnFrame(input);
    expect(boardTabOf(input.ui.cockpit)).toBe(expected);
    expect(frame.rect).toEqual(first.rect);
    expect(outsideBoard(frame, columns)).toEqual(outsideBoard(first, columns));
    const region = boardFrame(frame).join('\n');
    expect(region).toContain({ board: 'Needs you', changes: 'limiter', review: 'Keep the retry budget.', checks: 'retry budget failed' }[expected]);
    const before = held.get(expected);
    if (before === undefined) {
      expect({ region, paint: digest(insideBoard(frame, columns)) }).toMatchSnapshot(`${String(columns)}x${String(rows)} ${front ? 'project' : 'worker'} ${expected}`);
      held.set(expected, frame.painted);
    } else expect(frame.painted).toEqual(before);
    if (expected === 'checks') {
      const pane = frame.view.board;
      if (pane === undefined) throw new Error('Checks pane missing');
      expect(all(boardPane(pane, frame.rect)).filter((cells) => cells.some((c) => c.surface === 'pick')).map(text).join('\n')).toContain('tests');
    }
  };
  inspect(front ? 'board' : 'changes');
  const forward = front ? ['changes', 'review', 'checks', 'board'] as const : ['review', 'checks', 'board', 'changes'] as const;
  const backward = front ? ['checks', 'review', 'changes', 'board'] as const : ['board', 'checks', 'review', 'changes'] as const;
  const switchTo = (key: string, expected: BoardTab): void => {
    const commands = routeKey(keyContext({ ui: input.ui, input: key, board: board.rows, columns, screenRows: rows }));
    expect(commands).toHaveLength(1);
    const command = commands[0];
    if (command?.type !== 'patch') throw new Error('tab key did not patch the UI');
    input = { ...input, ui: patchedUi(input.ui, command.patch) };
    inspect(expected);
  };
  for (const [key, order] of [[']', forward], ['[', backward]] as const) {
    for (const expected of [...order, ...order]) switchTo(key, expected);
  }
};
// Full-screen integration baseline: outside paint is checked here once per theme and size,
// rather than frozen again in every board scenario. Re-taken on 2026-11-28 for two changes outside the board made on
// purpose: the chat tab reads `briefy` alone, and the focused repo's row has half a cell of its ground above and below.
// Re-taken on 2026-12-11 for one more: the composer paints no ground of its own. Old against new, the only cells that
// moved were its three rows' grounds, `raise` to the room's (315 at 200 columns, 168 at 120, in both themes).
const MAIN_OUTSIDE = {
  clay: { 200: 'ffb5997c6cc043cb74d1cb62e25018ebcdba3b085258c9a1cfceb3abc9fc4ed5', 120: '91ecfcf462dd1b9a0f6548df04a95462727f6e83c2d5c66622d1816ec75345dc' },
  paper: { 200: '2b0c58977b25a2dd7d307accd158f98f26eea9c9ee5ed57c42021ddb0c9ce0ca', 120: '0113614b606cf42b45fa3488c82f1b6603a8756b06fadfc88521100855456247' },
};
/** One list followed down to row 1000: its lane's heading stays on top, and one line says what is below. */
const checkLongLanes = (pane: Pane, words: readonly string[]): void => {
  expect(text(drawnRow(pane, '1000'))).toContain('Investigate');
  expect(words[0]?.trim()).toMatch(/^▼ /u);
  expect(words.filter((line) => /^\s*↓ [\d,]+ more\s*$/u.test(line))).toHaveLength(1);
};
const checkMode = (mode: (typeof BOARD_MODES)[number], pane: Pane, words: readonly string[]): void => {
  const band = inspection(pane).map(text).map((line) => line.trim());
  switch (mode) {
    case 'batch':
      expect(band.some((line) => /2 marked, both ready\s+#1 · #2/u.test(line))).toBe(true);
      expect(band.join(' ')).toContain('m merge both');
      expect(text(drawnRow(pane, '1')).slice(0, 3)).toBe(' ■ ');
      expect(text(drawnRow(pane, '2')).slice(0, 3)).toBe(' ■ ');
      break;
    case 'mixed batch':
      expect(band.some((line) => /2 marked, 1 ready\s+#1 · #3/u.test(line))).toBe(true);
      expect(band.join(' ')).toContain('m merge 1');
      break;
    case 'peek':
      expect(words.some((line) => line.trim() === '#1 · codex · live')).toBe(true);
      expect(words.some((line) => line.trimEnd() === '     keep this indentation')).toBe(true);
      expect(words.some((line) => line.includes('✓ retry test passes'))).toBe(true);
      expect(words.at(-1)).toContain('esc close');
      expect(pane.hits?.every((hit) => hit === null)).toBe(true);
      break;
    case 'filter':
      expect(words[1]?.trim()).toMatch(/^\/ timeout▏\s+1 of 3$/u);
      expect(boardKeys(pane)).toEqual(['3']);
      expect(words.at(-1)).toContain('esc clear');
      break;
    case 'no matches':
      expect(words[1]?.trim()).toMatch(/^\/ unmatched▏\s+0 of 3$/u);
      expect(band).toContain('No matching tasks');
      expect(boardKeys(pane)).toEqual([]);
      break;
    case 'long lanes':
      checkLongLanes(pane, words);
      break;
  }
};

it('board snapshots isolate sidebar changes but retain board changes', () => {
  const input = inspectorFrame('ready', { theme: 'clay', depth: 'truecolor' }, { columns: 120, rows: 40 });
  const before = drawnFrame(input);
  const sidebarChanged = drawnFrame({ ...input, ui: { ...input.ui, crewFilter: 'idle' } });
  expect(boardFrame(sidebarChanged)).toEqual(boardFrame(before));
  expect(outsideBoard(sidebarChanged, 120)).not.toEqual(outsideBoard(before, 120));
  const boardChanged = drawnFrame({ ...input, ui: { ...input.ui, cockpit: { ...input.ui.cockpit, boardView: { query: 'no matching task' } } } });
  expect(boardFrame(boardChanged)).not.toEqual(boardFrame(before));
});

describe('the board, drawn', () => {
  // An empty lane is not drawn (the owner, 2026-11-26): `Landing 0` and `Done today 0` were rows that said nothing. Needs
  // you and Working keep their heading at nought — they say how the project stands now.
  it('stands its lanes in order, an empty one not drawn but for Needs you and Working, and default folds counted', () => {
    const drawn = lines(board({ rows: ROWS.filter((r) => r.section !== 'running') }));
    const heads = drawn.filter((l) => HEAD_WORDS.test(l));
    expect(heads.map((l) => l.replace(/\s+/gu, ' ').trim())).toEqual(['▼ Needs you 2', 'Working 0', '▶ Pull requests 1']);
    expect(drawn[0]).toBe('');
    expect(drawn.findIndex((l) => l.includes('Pull requests')) - drawn.indexOf('   Working  0')).toBe(2);
    expect(lines(board({ rows: [] })).filter((l) => HEAD_WORDS.test(l)).map((l) => l.replace(/\s+/gu, ' ').trim())).toEqual(['Needs you 0', 'Working 0']);
  });

  it('counts in the Working heading what the line below counts, and says the rows at rest beside it', () => {
    const running = (kind: BoardRow['kind'], n: number): BoardRow[] => Array.from({ length: n }, (_, i) => row({ key: `${kind}${String(i)}`, section: 'running', kind }));
    const said = (rows: readonly BoardRow[], w: number): string => lines(board({ rows }), { ...RECT, w }).find((l) => l.includes('Working'))?.trim() ?? '';
    const mixed = [...running('working', 2), ...running('queued', 3)];
    for (const w of [60, 40]) expect(said(mixed, w)).toBe('▼ Working  2 · 3 queued');
    expect(said(mixed, 21)).toBe('▼ Working  2 · 3 ○');
    expect(said([...mixed, ...running('closed', 1)], 60)).toBe('▼ Working  2 · 3 queued · 1 closed');
    expect(said(running('queued', 3), 60)).toBe('▼ Working  0 · 3 queued');
    // The pane of an 80-column window, 19 columns inside its border: every row is still counted where neither the words nor the marks fit.
    expect(said(running('queued', 6), 21)).toBe('▼ Working  0 · 6 ○');
    expect(said(running('queued', 12), 21)).toBe('▼ Working  0 +12');
    expect(said([...running('queued', 6), ...running('closed', 2)], 21)).toBe('▼ Working  0 +8');
    expect(said([...running('working', 11), ...running('queued', 120)], 21)).toBe('▼ Working  11 +120');
    expect(said([...running('working', 1), ...running('starting', 1), ...running('stopping', 1), ...running('planning', 1)], 60)).toBe('▼ Working  4');
  });

  it.each([52, 20])('says how a calm board stands with every lane folded, then where its rows are, at %i columns', (w) => {
    const now = new Date(2026, 11, 24, 13).getTime();
    const landed = row({ key: '90', section: 'done today', kind: 'landing', mergedAt: now - 60_000 });
    const calm = board({ rows: [landed], hasTasks: true, now, view: { folded: { 'done today': true } } });
    const said = inspection(boardPane(calm, { ...RECT, w })).map((line) => text(line).trim()).filter(Boolean).join(' ');
    expect(said).toMatch(/^✓ Nothing needs/u);
    expect(said).toContain('0 working · 1 landed today, the last one 1 min ago Open a lane heading to see its tasks.');
  });

  it('resolves no folded rows and reveals just the lane an explicit selection enters', () => {
    const pr = row({ key: '#9', section: 'pull requests', kind: 'pr' });
    const landed = row({ key: '90', section: 'done today', kind: 'merge' });
    const prRead = vi.fn(() => pr), landedRead = vi.fn(() => landed);
    const b = board({ rows: [ROWS[0] ?? row({ key: '81', section: 'needs you' }), { ...pr, read: prRead }, { ...landed, read: landedRead }] });
    // One list: its room is every line of it, headings and blanks included, read without resolving a row.
    expect(boardRoom(b, RECT).total).toBe(9);
    const closed = boardPane(b, RECT);
    expect(closed.hits?.flatMap((h) => h?.kind === 'board' ? [h.key] : [])).toEqual(['81']);
    expect(prRead).not.toHaveBeenCalled();
    expect(landedRead).not.toHaveBeenCalled();
    const opened = boardPane({ ...b, at: '#9' }, RECT);
    expect(opened.hits?.flatMap((h) => h?.kind === 'board' ? [h.key] : [])).toEqual(['81', '#9']);
    expect(prRead).toHaveBeenCalled();
    expect(landedRead).not.toHaveBeenCalled();
    const done = boardPane({ ...b, at: '90' }, RECT);
    expect(done.hits?.flatMap((h) => h?.kind === 'board' ? [h.key] : [])).toEqual(['81', '90']);
    expect(landedRead).toHaveBeenCalled();
    const folded = { ...b, view: { folded: { 'needs you': true, 'pull requests': true, 'done today': true } } };
    const hidden = boardPane(folded, RECT);
    expect(boardKeys(hidden)).toEqual([]);
    expect(inspection(hidden).map(text).join('\n')).toContain('Open a lane heading');
    const heads = all(hidden).map(text).filter((line) => HEAD_WORDS.test(line));
    expect(heads.map((line) => line.trim())).toEqual(['▶ Needs you  1', 'Working  0', '▶ Pull requests  1', '▶ Done today  1']);
    const narrow = boardPane(folded, { ...RECT, w: 20, h: 24 });
    expect(inspection(narrow).map((line) => text(line).trim()).filter(Boolean).join(' ')).toBe('Open a lane heading to see its tasks.');
    prRead.mockClear();
    landedRead.mockClear();
    boardPane({ ...b, at: null, view: { folded: { 'needs you': true } } }, RECT);
    expect(prRead.mock.calls).toEqual([]);
    expect(landedRead.mock.calls).toEqual([]);
  });

  it.each(['clay', 'paper'] as const)('holds real %s fold frames and ASCII disclosures at both sizes', (theme) => {
    for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
      const base = inspectorFrame('ready', { theme, depth: 'truecolor' }, { columns, rows });
      const input = { ...base, ui: { ...base.ui, boardAt: '2' } };
      const before = drawnFrame(input);
      for (const closed of [false, true]) {
        const folded = { ...input, ui: { ...input.ui, cockpit: { ...input.ui.cockpit, boardView: { folded: { 'needs you': closed } } } } };
        const drawn = drawnFrame(folded);
        const keys = boardKeys(paneOfFrame(folded));
        expect(keys.includes('1')).toBe(!closed);
        expect(keys).toContain('2');
        expect(outsideBoard(drawn, columns)).toEqual(outsideBoard(before, columns));
        const frame = boardFrame(drawn);
        expect(frame).toMatchSnapshot(`${String(columns)}x${String(rows)} lane ${closed ? 'closed' : 'open'}`);
        if (closed && columns === 120) {
          const ascii = planFrame({ ...folded, glyphs: { ...folded.glyphs, ascii: true } });
          const words = renderGrid(compose(ascii, { cols: columns, rows, ground: '' })).join('\n');
          expect(words).toContain('> Needs you');
          expect(words).toContain('v Working');
        }
      }
    }
    // A narrow, full-height pane keeps its disclosures; the 80×24 frame above keeps the selected row instead.
    const narrow = boardPane(board({ at: '84', view: { folded: { 'needs you': true } } }), { ...RECT, w: 36, h: 40 });
    const ascii = all(narrow).map((cells) => paintRow(paintModelRow('none', cells), { theme, depth: 'truecolor' }, { ascii: true }).map((span) => span.text).join('')).join('\n');
    expect(ascii).toContain('> Needs you');
    expect(ascii).toContain('v Working');
  });

  it('aligns glyph, title, status, agent and time at the specified wide columns', () => {
    const pane = boardPane(board({ at: '#2' }), RECT);
    const rows = ['81', '83', '84', '#2'].map((key) => text(drawnRow(pane, key)));
    for (const line of rows) {
      expect(line.slice(0, 3)).toMatch(/^ . /u);
      expect(line.indexOf('codex')).toBe(37);
      expect(line.endsWith('4m02s')).toBe(true);
      expect(line.length).toBe(50);
    }
    expect(rows[0]?.slice(3)).toMatch(/^build/u);
    expect(rows[1]?.slice(3)).toMatch(/^task 83/u);
  });

  it('keeps long ages clear of the agent at every row width while the inspector retains the full age', () => {
    const base = inspectorFrame('working', { theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 });
    for (const [hours, compact] of [[1, '1h59m'], [12, '12h'], [10_000, '416d']] as const) {
      const input = { ...base, live: { ...base.live, now: 1_000 + (hours * 60 + 59) * 60_000 } };
      const b = cockpitFrom(input).board;
      if (b === undefined) throw new Error('missing board');
      for (const width of [24, 34, 49, 50, 51, 65, 100]) {
        const pane = boardPane(b, { ...RECT, w: width + 2 });
        const line = text(drawnRow(pane, '1'));
        expect(line).toHaveLength(width);
        expect(line.slice(-compact.length)).toBe(compact);
        if (width < 50) continue;
        expect(line.indexOf('codex')).toBe(width - 13);
        expect(line.slice(width - 7, width - compact.length)).toMatch(/^ {2,}$/u);
        expect(inspection(pane).map(text).join('\n')).toContain(`${String(hours)}h 59m`);
      }
    }
  });

  it('lights one full-width row on pick with a cached sheen and bold title, leaving other rows ungrounded', () => {
    const pane = boardPane(board({ at: '83' }), RECT);
    const lit = drawnRow(pane, '83'), dark = drawnRow(pane, '84');
    expect(lit.every((cell) => cell.surface === 'pick')).toBe(true);
    expect(dark.some((cell) => cell.surface !== undefined)).toBe(false);
    expect(lit.filter((cell) => cell.ink === 't1').every((cell) => cell.paint?.bold === true)).toBe(true);
    expect(dark.find((cell) => cell.ink === 't1')?.paint?.bold).toBe(false);
    expect(lit[0]?.paint?.bg).toBe('#262631');
    expect(lit.at(-1)?.paint?.bg).toBe('#1f1f2b');
    expect(text(lit)).toHaveLength(50);
  });

  it('draws adjacent rows with a single selection band and no lips, vertical edges or shadows', () => {
    const drawn = all(boardPane(board({ at: '83' }), RECT));
    const at = drawn.findIndex((l) => text(l).includes('task 83'));
    expect(text(drawn[at - 1] ?? [])).toContain('build a next');
    expect(drawn[at + 1]).toEqual([]);
    expect(drawn.map(text).join('\n')).not.toMatch(/[▁▔│┃]/u);
    expect(drawn.filter((l) => l.some((cell) => cell.surface === 'pick'))).toHaveLength(1);
  });

  it('keeps the selected row in view on a pane too short for the list', () => {
    const many = Array.from({ length: 30 }, (_, i) => row({ key: String(100 + i), section: 'running' }));
    const pane = boardPane({ rows: many, at: '129', focused: true }, { ...RECT, h: 20 });
    expect(pane.hits?.filter((h) => h?.kind === 'board' && h.lit)).toEqual([{ kind: 'board', key: '129', opens: '129', lit: true, loud: false }]);
    expect(text(drawnRow(pane, '129'))).toContain('task 129');
  });

  it('lights the first row when none was chosen, so the detail always speaks for a row', () => {
    const pane = boardPane(board(), RECT);
    expect(drawnRow(pane, '81')[0]?.surface).toBe('pick');
  });

  it('places the inspector directly after the final lane and keeps the foot last', () => {
    const selected = row({ key: '81', section: 'needs you', kind: 'answer', title: 'Build a next.js app', body: 'May the fixture run?', answers: ['allow', 'deny'], numbers: [c('t3', '+212 −40 in 6 files')] });
    const pane = boardPane(board({ rows: [selected], at: '81' }), RECT);
    const drawn = all(pane).map(text);
    const band = inspection(pane).map(text).map((l) => l.trim());
    expect(drawn.length).toBe(paneRoom(pane, RECT));
    expect(band[1]).toMatch(/Build a next\.js app\s+#81$/u);
    expect(band.slice(2)).toEqual(['May the fixture run?', '', '1  allow    2  deny    t  your own words', '', '+212 −40 in 6 files', '', '␣ peek    d changes', '']);
    expect(text(inspection(pane)[2] ?? []).indexOf('May')).toBe(3);
    const lastLane = drawn.findIndex((line) => line.includes('Working'));
    expect(all(pane)[lastLane + 1]).toEqual([]);
    expect(all(pane)[lastLane + 2]?.every((cell) => cell.surface === 'inspect')).toBe(true);
    expect(drawn[lastLane + 3]?.trim()).toMatch(/^. Build a next\.js app\s+#81$/u);
    expect(drawn.at(-1)).toContain('tab moves the keys here');
  });

  // The first-time walk, 2026-11-28: the start card's brief puts `Done when:`, `Limits:` and each item on its own line, and
  // the details ran it together as one block ("…existing tests still green Limits: · Run only…").
  it('keeps the lines a card wrote apart in the details', () => {
    const body = ['Make tags match without case.', 'Done when:', '· list(tag) ignores case', 'Limits:', '· Add no dependencies', 'Start it?'].join('\n');
    const selected = row({ key: '81', section: 'needs you', kind: 'card', title: 'Make tags match', body, answers: ['start', 'not yet'] });
    const pane = boardPane(board({ rows: [selected], at: '81', focused: true }), { ...RECT, w: 60, h: 50 });
    const band = inspection(pane).map(text).map((l) => l.trim());
    const from = band.indexOf('Make tags match without case.');
    expect(band.slice(from, from + 6)).toEqual(['Make tags match without case.', 'Done when:', '· list(tag) ignores case', 'Limits:', '· Add no dependencies', 'Start it?']);
  });

  it('uses spare inspector space for wrapped activity and opens aligned details within the board', () => {
    const selected = row({
      key: '81', section: 'running', title: 'Keep the retry budget visible while requests are waiting',
      body: 'Read the existing retry policy, preserve its limits, and explain the final retry decision to the caller.',
      head: [c('t3', '#81 · codex opus · 12h 59m')], word: c('t3', 'writing'),
      numbers: [c('t3', '+212 −40 in 6 files')],
    });
    const plain = board({ rows: [selected], at: '81', focused: true });
    const rect = { ...RECT, w: 67, h: 50 };
    const closed = boardPane(plain, rect);
    expect(inspection(closed).map(text).join('\n')).toContain('decision to the caller.');
    const opened = boardPane({ ...plain, view: { details: '81' } }, rect);
    const words = inspection(opened).map(text).join('\n');
    expect(words.replace(/\s+/gu, ' ')).toContain(selected.title);
    expect(words).toContain('codex opus · 12h 59m');
    expect(words).toMatch(/State\s+writing/u);
    expect(words).toContain('decision to the caller.');
    expect(boardKeys(opened)).toEqual(boardKeys(closed));
    expect(all(opened)).toHaveLength(paneRoom(opened, rect));
    expect(text(all(opened).at(-1) ?? [])).toContain('↑↓ move');
    expect(opened.hits?.filter((hit) => hit?.kind === 'board-details')).toEqual([
      { kind: 'board-details', key: '81', span: { from: 61, to: 65 } },
    ]);
  });

  it.each([34, 65])('omits absent inspector parts with their blank at %i inside columns', (w) => {
    const selected = row({ key: '31', section: 'needs you', kind: 'merge', mark: c('ok', '✓'), head: [c('t3', '#31 · code agent opus · 18m')] });
    const band = inspectorLines(selected, w, { air: true, full: true }, board()).map(text).map((line) => line.trim());
    expect(band.map((line) => line.replace(/\s+/gu, ' '))).toEqual([
      'details', `✓ task 31 ${w < 50 ? '#31' : '#31 · code agent opus · 18m'}`,
      'what #31 is doing', '', '␣ peek', '',
    ]);
    expect(band).toHaveLength(inspectorRows(selected, w, { air: true, full: true }));
    expect(band).toMatchSnapshot();
  });

  it.each(['clay', 'paper'] as const)('sizes %s inspectors exactly and keeps chip grounds through each colour tier', (theme) => {
    const selected = row({ key: '1', section: 'needs you', kind: 'answer', answers: ['yes', 'no'] });
    for (const w of [34, 65]) {
      for (const depth of ['truecolor', '256', '16'] as const) {
        const look = { theme, depth };
        [{ air: true, full: true }, { air: false, full: true }, { air: false, full: false }].forEach((shape) => {
          const band = inspectorLines(selected, w, shape, board({ look }));
          expect(band).toHaveLength(inspectorRows(selected, w, shape));
          expect(band.every((line) => text(line).length === w)).toBe(true);
          const painted = compose(band.map((line) => ({ line: paintRow(paintModelRow('none', line), look), hit: null, bleed: true })), { cols: w, rows: band.length, ground: '' });
          if (depth === '16') expect(painted.cells.every((cell) => cell.bg === '')).toBe(true);
          const chip = band.flat().filter((cell) => cell.surface === 'chip');
          if (w < 50) {
            expect(chip).toEqual([]);
            expect(band.map(text).filter((line) => /your own words|yes|no/u.test(line)).map((line) => line.trim())).toEqual(['1 yes', '2 no', 't your own words']);
          } else {
            expect(chip.map((cell) => cell.text).join('')).toBe(' 1  2  t ');
            const cells = compose([{ line: paintRow(paintModelRow('none', chip), look), hit: null, bleed: true }], { cols: 9, rows: 1, ground: '' }).cells;
            expect(cells.every((cell) => cell.bg === (surfaceBackground('chip', look) ?? ''))).toBe(true);
          }
          const empty = inspectorLines(undefined, w, shape, board({ look }));
          expect(empty).toHaveLength(inspectorRows(undefined, w, shape));
        });
      }
    }
  });

  it.each(['adapter', 'provider'] as const)('draws the shared %s identity with the model display in the real inspector', (source) => {
    const base = inspectorFrame('working', { theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 });
    const input: FrameInput = {
      ...base,
      live: { ...base.live, alive: true, tree: restoreTree([{ ...boardRow(0, 'running'), at: 1_000, adapter: ADAPTER, model: 'reported-model' }]) },
      fronts: {
        chosen: true, roles: [],
        fronts: [{ id: 'fixture', model: 'reported-model', short: 'Opus', mark: '', quota: 'plan', priced: true, selected: false }],
        workers: source === 'provider' ? [{ id: ADAPTER, ...cliFace(ADAPTER), paid: '' }] : [],
      },
    };
    const pane = paneOfFrame(input);
    const agent = ADAPTER.split('-')[0] ?? '';
    const identity = `#1 · ${agent} opus · 0m`;
    expect(text(drawnRow(pane, '1')).slice(52, 58).trim()).toBe(agent);
    expect(inspection(pane).map(text).join('\n')).toContain(identity);
    const frame = renderGrid(compose(planFrame(input), { cols: 200, rows: 50, ground: '' })).join('\n');
    expect(frame).toContain(identity);
    expect(frame).not.toContain(`#1 · ${ADAPTER} opus`);
  });

  it('keeps every narrow plan step, number group and key pair inside the reserved inspector', () => {
    const input = inspectorFrame('working', { theme: 'clay', depth: 'truecolor' }, { columns: 120, rows: 40 });
    const pane = paneOfFrame(input);
    const band = inspection(pane).map(text).map((line) => line.trim());
    expect(band).toEqual([
      'details', '◔ Tighten retry handling       #1', 'writing src/index.ts', '',
      '✓ Read   ● Change   ○ Test', '○ Review', '',
      '+212 −40 in 6 files', 'context 41%  $1.24', '',
      't tell  ␣ peek  d changes', 'p pause', '',
    ]);
    expect(all(pane)).toHaveLength(paneRoom(pane, drawnFrame(input).rect));
    expect(all(pane).at(-1)?.map((cell) => cell.text).join('')).toContain('esc back');
  });

  it.each([70, 74, 75])('completes a %ix80 frame and offers details only when they fit', (columns) => {
    const base = realBoard({ theme: 'clay', depth: 'truecolor' }, { columns, rows: 80 }, restoreTree([boardRow(0, 'done')]));
    const input = { ...base, ui: { ...base.ui, boardAt: '1', motion: true, cockpitAt: { ...base.ui.cockpitAt, width: 36, diff: 20 } } };
    const drawn = drawnFrame(input);
    const pane = paneOfFrame(input);
    expect(drawn.rect.w).toBe(columns - 66);
    expect(drawn.painted).toHaveLength(columns * 80);
    expect(drawn.screen.rows).toHaveLength(80);
    expect(boardKeys(pane)).toContain('1');
    const actions = pane.hits?.flatMap((hit) => hit?.kind === 'board-details' ? [hit] : []);
    expect(actions).toHaveLength(columns === 75 ? 1 : 0);
    if (columns === 75) expect(inspection(pane).map(text)[0]).toBe('details');
  });

  // #496: every row's head is built, only the lit one's drawn, so only its running span asks for the next plan. The
  // same for a running row's word (the owner's client, 2026-10-18: up 2 h 25 min it idled at 24-30% CPU): a row cut
  // off below the fold asked for a plan of the whole board every wall second.
  it('asks the clock for the lit row’s head and the words of the rows in view alone', () => {
    const T = 1_000_000;
    const timed = board({ rows: ROWS.map((r) => (r.key === '81' ? { ...r, headDue: T + 2_000 } : r.key === '84' ? { ...r, headDue: T + 5_000 } : r)) });
    const heads = Array.from({ length: 2 }, () => heldDue(() => boardPane({ ...timed, at: '84' }, RECT)).asked);
    expect(heads).toEqual([T + 5_000, T + 5_000]);
    expect(heldDue(() => boardPane({ ...timed, at: '83' }, RECT)).asked).toBe(Infinity);
    const ticking = row({ key: '84', section: 'running', wordDue: T + 3_000 });
    expect(heldDue(() => boardPane(board({ rows: [ticking] }), RECT)).asked).toBe(T + 3_000);
    const waiting = Array.from({ length: 40 }, (_, i) => row({ key: String(100 + i), section: 'needs you' }));
    const hidden = board({ rows: [...waiting, { ...ticking, section: 'needs you' }] });
    const below = boardPane(hidden, RECT);
    expect(text(drawnRow(below, '84'))).toBe('');
    expect(heldDue(() => boardPane(hidden, RECT)).asked).toBe(Infinity);
  });

  it('says how to walk it once it has the keys, and how to give it them while it does not', () => {
    expect(lines(board({ focused: true }), { ...RECT, w: 67 }).at(-1)).toBe(' ↑↓ move    ⏎ open    . menu    / filter    x mark    esc back');
    expect(lines(board({ focused: true }), { ...RECT, w: 36 }).at(-1)).toBe(' ↑↓ move  ⏎ open  . menu  esc back');
    expect(boardPane(board({ focused: true }), RECT).focused).toBe(true);
  });

  it('draws quiet labels without inventing counts or passing checks for rows without facts', () => {
    expect(titleText(boardPane(board(), RECT))).toBe('Board   Changes   Review   Checks');
    expect(titleText(boardPane(board({ rows: [] }), RECT))).toBe('Board   Changes   Review   Checks');
    // A goal being planned and a card no task carries are said as what they are (the owner, 2026-10-23).
    const goal = row({ key: 'g7', section: 'running', kind: 'planning' });
    const card = row({ key: 'qp', section: 'needs you', kind: 'card' });
    for (const selected of [card, goal]) {
      expect(titleText(boardPane(board({ rows: [selected, ...ROWS] }), RECT))).toBe('Board   Changes   Review   Checks');
    }
    expect(titleText(boardPane(board(), { ...RECT, w: 36 }))).toBe('Board  Changes  Review  Checks');
    expect(text(boardTabs(board(), RECT.w).under ?? [])).toBe('─────');
    expect(boardPane(board(), RECT).counter).toBeUndefined();
  });

  it('says where tasks come from in an empty project, wrapping at a word', () => {
    const drawn = lines(board({ rows: [] }), { ...RECT, w: 40 });
    expect(drawn.some((l) => l.includes('No tasks yet'))).toBe(true);
    expect(drawn.filter((l) => /Tell Briefy|each task/u.test(l)).map((l) => l.trim()).join(' ')).toBe('Tell Briefy in the chat what to build; each task shows here.');
  });

  // The owner's screenshot, 2026-10-28 22:14: 15 queued review rows all read "You are reviewing a change, not…".
  it('names each queued review row for the task it reviews, restored and live, never the reviewer prompt', async () => {
    const r = reviewerHarness({ answer: '{"findings":[]}' });
    const queued: string[] = [];
    const job = { ...r.job, session: { ...r.job.session, start: (id: string) => { queued.push(id); } } };
    const of = [
      filedTask(r.h, 'fix the flaky clock test'), filedTask(r.h, 'retry uploads that stall', { name: 'upload retries' }),
      filedTask(r.h, 'keep every open pane and its scroll position when the session restores after a restart'),
    ];
    const reviews = of.map((id) => {
      const reviewed = taskIn(r.h.store, id);
      if (reviewed === undefined) throw new Error('missing task');
      return reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli:model-a', job: { ...job, of: reviewed } });
    });
    await vi.waitFor(() => { expect(queued).toHaveLength(of.length); });
    const rows = r.h.store.tasks();
    if (!rows.ok) throw rows.error;
    const said = queued.flatMap((id) => { const e = r.h.store.events(id, 10); if (!e.ok) throw e.error; return e.value; }).sort((a, b) => a.seq - b.seq);
    const restored = restoreTree(rows.value.map((t) => ({ ...boardRowOf(t, undefined), report: null })));
    const live = said.reduce(reduceTree, restoreTree(rows.value.filter((t) => !queued.includes(t.id)).map((t) => ({ ...boardRowOf(t, undefined), report: null }))));
    // Before the change a review was filed with no name, so its row drew the reviewer prompt.
    const unnamed = restoreTree(rows.value.map((t) => ({ ...boardRowOf(queued.includes(t.id) ? { ...t, name: '' } : t, undefined), report: null })));
    // Wide enough that a prompt after the name would be drawn, not cut. The name Briefy wrote by an id is said in words
    // (`work-title.ts`, 2026-10-29).
    for (const tree of [restored, live]) {
      const pane = paneOfFrame(realBoard({ theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 }, tree));
      expect(queued.map((id) => text(drawnRow(pane, id)).trim().split(/\s{2,}/u)[0])).toEqual([
        '○ Review · fix the flaky clock test', '○ Review · upload retries', '○ Review · keep every open pane and its…',
      ]);
    }
    // Both sizes and themes: the board rectangle and every painted run inside it, before and after.
    const golden = (tree: typeof restored, look: Look, columns: number, height: number) => {
      const drawn = drawnFrame(realBoard(look, { columns, rows: height }, tree));
      const { x, y, w, h } = drawn.rect;
      const paint = Array.from({ length: h - 2 }, (_, i) => runsOfRow(drawn.painted.slice((y + 1 + i) * columns + x + 1, (y + 1 + i) * columns + x + w - 1)))
        .filter((runs) => runs.length > 0).map((runs) => runs.map((s) => `[${s.fg},${s.bg},${s.bold ? 'bold' : 'regular'}]${s.text}`).join(''));
      return { frame: boardFrame(drawn), paint };
    };
    for (const theme of ['clay', 'paper'] as const) {
      for (const [columns, height] of [[120, 40], [80, 24]] as const) {
        const look = { theme, depth: 'truecolor' } as const;
        const after = golden(restored, look, columns, height);
        expect(golden(live, look, columns, height)).toEqual(after);
        expect(after.frame.join('\n')).toContain('○ Review ·');
        expect({ before: golden(unnamed, look, columns, height), after }).toMatchSnapshot(`${theme} ${String(columns)}x${String(height)} queued reviews`);
      }
    }
    for (const id of queued) r.job.session.start(id, '', 'review');
    expect(await Promise.all(reviews)).toEqual(of.map(() => ok({ findings: [], by: 'review-cli:model-b' })));
  });

  it('says on a waiting row what holds it, at every width, until the limit no longer applies', () => {
    const waiting = (line: string) => restoreTree([{ ...boardRow(0, 'running'), id: '7', state: 'queued', workerId: null, name: '', brief: 'Write a JSON parser library in TypeScript', lastAction: line }]);
    const drawn = (columns: number, tree: ReturnType<typeof waiting>) => text(drawnRow(paneOfFrame(realBoard({ theme: 'clay', depth: 'truecolor' }, { columns, rows: 40 }, tree)), '7')).trim().replace(/\s{2,}/gu, '  ');
    const slowed = waiting('queued · build · next for a slot · slowed: plan 85% used');
    expect([200, 120, 80].map((columns) => drawn(columns, slowed))).toEqual([
      '○ Write a JSON parser library in…  plan 85% used  0m', '○ Write a JSON…  plan 85% used', '○ Write a…  plan…',
    ]);
    expect(drawn(120, waiting('after #15'))).toBe('○ Write a JSON parser…  after 15');
    // Its details say the line whole wherever the row had to cut it.
    const picked = (columns: number) => {
      const f = realBoard({ theme: 'clay', depth: 'truecolor' }, { columns, rows: 40 }, slowed);
      return inspection(paneOfFrame({ ...f, ui: { ...f.ui, boardAt: '7' } })).map((line) => text(line).trim()).join(' ').replace(/\s+/gu, ' ');
    };
    for (const columns of [120, 80]) expect(picked(columns)).toContain('queued · build · next for a slot · slowed: plan 85% used');
    const eased = reduceTree(slowed, { type: 'task.alert', taskId: '7', kind: 'no-start', detail: 'starting', at: 1, seq: 1 });
    expect(drawn(120, eased)).toMatch(/^● Write a JSON parser.*0m$/u);
  });

  // Review of #3059: a PR review, its claim proof and a thread reply (`review-name.ts namedJob`) have no `of`, so their
  // rows drew `Review PR #7 · divide things · <the reviewer prompt>`. A name of yours still draws your words after it.
  it('draws a PR review row by its name alone, never the reviewer prompt', () => {
    const named = (i: number, name: string, brief: string) => ({ ...boardRow(i, 'running'), name, brief, report: null });
    const tree = restoreTree([
      named(0, 'Review PR #7 · divide things', 'You check the findings of a pull request'), named(1, 'Prove PR #7 · divide things', 'You check the findings of a pull request'),
      named(2, 'Reply on PR #7 · src/math.ts', 'PR #7 by someone: divide things'), named(3, 'upload retries', 'retry stalls'),
    ]);
    const pane = paneOfFrame(realBoard({ theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 }, tree));
    expect(['1', '2', '3', '4'].map((id) => text(drawnRow(pane, id)).trim().split(/\s{2,}/u)[0])).toEqual([
      '● Review PR #7 · divide things', '● Prove PR #7 · divide things', '● Reply on PR #7 · src/math.ts', '● upload retries · retry stalls',
    ]);
  });

  it('gives up padding, then numbers and blanks on a short pane while keeping the selected row in view', () => {
    const many = Array.from({ length: 30 }, (_, i) => row({ key: String(100 + i), section: 'running' }));
    const roomy = boardPane({ rows: many, at: '125', focused: true }, { ...RECT, h: 18 });
    // With three rows of list left over, the band keeps its air and uses it for disclosure…
    expect(inspection(roomy).map(text)[0]?.trim()).toBe('details');
    const short = boardPane({ rows: many, at: '125', focused: true }, { ...RECT, h: 12 });
    const drawn = all(short).map(text);
    expect(drawn.length).toBe(paneRoom(short, { ...RECT, h: 12 }));
    // …and without them it gives the air up: the head sits straight under the list.
    expect(inspection(short).map(text)[0]?.trim()).toMatch(/task 125\s+#125$/u);
    expect(inspection(short)).toHaveLength(4);
    expect(text(drawnRow(short, '125'))).toContain('task 125');
    expect(drawn.at(-1)).toContain('↑↓ move');
  });

  // The owner, 2026-10-17: "board is not scrollable" — a cut list gave no sign there was more of it.
  describe('a list cut short', () => {
    const MANY = Array.from({ length: 30 }, (_, i) => row({ key: String(100 + i), section: 'running' }));
    const SHORT = { ...RECT, h: 20 };
    const idsIn = (pane: Pane): readonly number[] => (pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [Number(hit.key)] : []);
    const bandOf = (p: Pane): readonly string[] => inspection(p).map(text);

    it('says how many rows it hides below, directly after the last row it drew', () => {
      const pane = boardPane({ rows: MANY, at: null, focused: false }, SHORT);
      const drawn = all(pane).map(text);
      const ids = idsIn(pane);
      const at = drawn.findIndex((l) => /^\s+↓ \d+ more\s*$/u.test(l));
      expect(drawn[at]?.trim()).toBe(`↓ ${String(MANY.length - ids.length)} more`);
      expect(pane.hits?.[at - 1]).toMatchObject({ kind: 'board', key: String(ids.at(-1)) });
      expect(drawn[at]?.indexOf('↓')).toBe(3);
      expect(drawn.some((l) => l.includes('↑ '))).toBe(false);
    });

    it('drawn from where the wheel left it, keeps the lane’s heading on top, says what is below, and keeps the lit row’s detail', () => {
      const followed = boardPane({ rows: MANY, at: '101', focused: true }, SHORT);
      const wheeled = boardPane({ rows: MANY, at: '101', focused: true, top: 20 }, SHORT);
      const drawn = all(wheeled).map(text);
      const ids = idsIn(wheeled);
      const first = ids[0] ?? 0;
      const last = ids.at(-1) ?? 0;
      expect(first).toBeGreaterThan(101);
      // The lane scrolled into keeps its heading on the first line, a sticky header over the row it covers.
      expect(drawn[0]?.trim()).toMatch(/^▼ Working\s+30$/u);
      expect(drawn.find((l) => l.includes('↓ '))?.trim()).toBe(`↓ ${String(129 - last)} more`);
      // The light stays on its row while the wheel reads past it: the detail speaks for 101 still.
      expect(bandOf(wheeled)).toEqual(bandOf(followed));
      expect(bandOf(wheeled).map((l) => l.trim()).some((line) => /task 101\s+#101$/u.test(line))).toBe(true);
      // Removing the wheel offset follows the selected row again, including its pointer hits.
      const returned = boardPane({ rows: MANY, at: '101', focused: true }, SHORT);
      expect(boardKeys(returned)).toEqual(boardKeys(followed));
      expect(boardKeys(returned)).toContain('101');
    });

    it('stops at its end, past which the wheel cannot take it', () => {
      const pane = boardPane({ rows: MANY, at: '101', focused: true, top: 999 }, SHORT);
      const drawn = all(pane).map(text);
      expect(idsIn(pane).at(-1)).toBe(129);
      expect(drawn.some((l) => /^\s+↓ \d+ more/u.test(l))).toBe(false);
      expect(drawn[0]?.trim()).toMatch(/^▼ Working/u);
    });

    it.each([...FRAME_SIZES, [80, 24] as const])('wheels through the last real long-lane row at %ix%i', (columns, rows) => {
      const input = boardModeFrame('long lanes', { theme: 'clay', depth: 'truecolor' }, { columns, rows });
      const { board: b, geometry } = cockpitFrom(input);
      if (b === undefined) throw new Error('missing board');
      const rect = layout(columns, rows, geometry).diff;
      const room = boardRoom(b, rect);
      expect(boardKeys(boardPane({ ...b, top: room.from ?? 0 }, rect))).toEqual(boardKeys(boardPane(b, rect)));
      const cockpit = scrolledIn(input.ui.cockpit, BOARD_PANE, -999_999, room);
      const pane = boardPane({ ...b, top: tabOf(cockpit).panes[BOARD_PANE]?.back ?? 0 }, rect);
      expect(boardKeys(pane).at(-1)).toBe('2000');
      expect(all(pane).map(text).join('\n')).not.toMatch(/↓ [\d,]+ more/u);
      expect(boardPane({ ...b, top: 999_999 }, rect).lines).toEqual(pane.lines);
      // One notch back from the end moves the one list back up a line.
      const back = scrolledIn(cockpit, BOARD_PANE, 1, room);
      const previous = boardPane({ ...b, top: tabOf(back).panes[BOARD_PANE]?.back ?? 0 }, rect);
      expect(all(previous).map(text)).not.toEqual(all(pane).map(text));
      expect(Number(boardKeys(previous)[1])).toBeLessThanOrEqual(Number(boardKeys(pane)[1]));
    });
  });

  it('gives the task the word’s column on a narrow pane rather than cutting both', () => {
    const narrow = lines(board(), { ...RECT, w: 26 });
    expect(narrow.some((l) => l.includes('answer'))).toBe(false);
    expect(narrow.some((l) => l.includes(' build a'))).toBe(true);
    expect(narrow.some((l) => l.includes('codex'))).toBe(false);
    expect(text(drawnRow(boardPane(board(), { ...RECT, w: 26 }), '81')).endsWith('4m02s')).toBe(true);
  });

  it('answers the pointer on every row it drew, and on nothing else', () => {
    const pane = boardPane(board({ at: '83' }), RECT);
    const hits = (pane.hits ?? []).flatMap((h) => h?.kind === 'board' ? [h] : []);
    expect(hits).toEqual([
      // …and whether it waits on you, which a press that opens it lets go of (task row 80).
      { kind: 'board', key: '81', opens: '81', lit: false, loud: true },
      { kind: 'board', key: '83', opens: '83', lit: true, loud: true },
      { kind: 'board', key: '84', opens: '84', lit: false, loud: false },
    ]);
    expect(pane.hits?.length).toBe(pane.lines.length);
  });

  it('reads a selected body with test evidence once and retains the cached rendering', () => {
    let reads = 0;
    const selected: BoardRow = {
      ...row({ key: '81', section: 'running' }),
      get body() { reads += 1; return 'Recorded work\nchecks  ✓ test 3 passed'; },
    };
    const b = board({ rows: [selected], at: '81', focused: true });
    const first = boardPane(b, RECT);
    expect(reads).toBe(1);
    expect(all(first).map(text).join('')).toContain('Recorded work');
    expect(boardPane(b, RECT).lines).toEqual(first.lines);
    expect(reads).toBe(1);
  });

  it.each([2_000, 20_000])('lays out only visible rows and keeps unchanged lines at %i rows', (count) => {
    const reads: string[] = [];
    const bodies: string[] = [];
    const measured = (key: string): BoardRow => ({
      ...row({ key, section: 'running' }),
      get title() { reads.push(key); return `task ${key}`; },
      get body() { bodies.push(key); return `what #${key} is doing`; },
    });
    const rows = Array.from({ length: count }, (_, i) => measured(String(100 + i)));
    const b: Board = { rows, at: '100', focused: true };
    const rect = { ...RECT, h: 50 };
    const room = boardRoom(b, rect);
    // The one list's lines: every row, the two headings always drawn and the blank above each.
    expect(room.total).toBe(count + 4);
    expect(reads).toEqual([]);
    const first = boardPane(b, rect);
    const visible = first.hits?.filter((h) => h?.kind === 'board').length ?? 0;
    expect(visible).toBeGreaterThan(1);
    expect(reads).toHaveLength(visible + 1);
    expect(bodies).toEqual(['100']);
    reads.length = 0;
    const next = boardPane({ ...b, at: '101' }, rect);
    expect(reads).toEqual(['101', '100', '101']);
    expect(bodies).toEqual(['100', '101']);
    reads.length = 0;
    expect(boardPane({ ...b, at: '101' }, rect).lines).toEqual(next.lines);
    expect(reads).toEqual([]);
    expect(bodies).toEqual(['100', '101']);
    const changed = rows.map((r) => r.key === '102' ? measured(r.key) : r);
    boardPane({ ...b, rows: changed, at: '101' }, rect);
    expect(reads).toEqual(['102']);
    expect(bodies).toEqual(['100', '101']);
    reads.length = 0;
    const narrow = boardPane({ ...b, rows: changed, at: '101' }, { ...rect, w: 40 });
    expect(reads).toHaveLength((narrow.hits?.filter((h) => h?.kind === 'board').length ?? 0) + 1);
    expect(bodies).toEqual(['100', '101', '101']);
  });
});

describe('the drawn board tabs', () => {
  it('scrolls the worker Board from its drawn window with the wheel and page keys', () => {
    const base = boardModeFrame('long lanes', { theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 });
    const cockpit = focusPane(selectBoardTab({ ...base.ui.cockpit, front: false }, 'board'), DIFF_PANE);
    const input = { ...base, ui: { ...base.ui, cockpit, selected: '1000' } };
    const before = drawnFrame(input);
    const b = before.view.board;
    if (b === undefined) throw new Error('missing worker Board');
    const initial = boardKeys(boardPane(b, before.rect));
    const room = paneRoomsOf(input)[DIFF_PANE];
    if (room === undefined) throw new Error('missing worker Board room');
    const wheeled = { ...input, ui: { ...input.ui, cockpit: scrolledIn(cockpit, DIFF_PANE, -1, room) } };
    const wheel = drawnFrame(wheeled);
    const wheelKeys = boardKeys(boardPane(wheel.view.board ?? b, wheel.rect));
    expect(Number(wheelKeys.at(-1))).toBe(Number(initial.at(-1)) + 1);
    const cmds = routeKey(keyContext({ ui: wheeled.ui, key: { ...NO_KEYS, pageDown: true }, columns: 200, screenRows: 50, panes: paneRoomsOf(wheeled) }));
    const patch = cmds.find((c) => c.type === 'patch');
    if (patch?.type !== 'patch') throw new Error('page key did not scroll');
    const page = drawnFrame({ ...wheeled, ui: { ...wheeled.ui, ...patch.patch } });
    expect(Number(boardKeys(boardPane(page.view.board ?? b, page.rect)).at(-1))).toBeGreaterThan(Number(wheelKeys.at(-1)));
    expect(page.painted).not.toEqual(wheel.painted);
  });

  it.each(['data', 'dimensions'] as const)('clamps the retained Changes preview after %s changes', (changed) => {
    const task = row({ key: '31', section: 'running' });
    const hunk = { index: 0, file: 'a.ts', at: 1, added: 60, removed: 0, lines: Array.from({ length: 60 }, (_, i) => `+const line${String(i + 1)} = true;`) };
    const b = board({ rows: [task], subject: task, tab: 'changes', local: { selected: 'a.ts', top: 50 }, reading: { taskId: '31', hunks: [hunk] } });
    expect(lines(b, { ...RECT, h: 22 }).join('\n')).toContain('line51');
    const resized = changed === 'data'
      ? { b: { ...b, reading: { taskId: '31', hunks: [{ ...hunk, lines: ['+const first = 1;', '+const second = 2;', '+const third = 3;'] }] } }, rect: RECT, first: 'const first', last: 'const third' }
      : { b, rect: { ...RECT, h: 90 }, first: 'line1 =', last: 'line60 =' };
    const shown = lines(resized.b, resized.rect).join('\n');
    expect(shown).toContain(resized.first);
    expect(shown).toContain(resized.last);
    expect(shown).not.toMatch(/y keep|take back|e edit|tell about these lines/u);
    expect(shown).toContain('⏎ whole diff');
  });

  it('defaults mounted Checks to the first failure and advertises only supported pane controls', () => {
    const task = row({ key: '31', section: 'running' });
    const verdict: Verified = { type: 'task.verified', taskId: '31', passed: false, checks: [
      { name: 'types', ok: true, evidence: 'types clean', rule: '' },
      { name: 'tests', ok: false, evidence: 'failure details only in inspector', rule: '' },
    ], seq: 1, at: 1 };
    const b = board({ rows: [task], subject: task, verification: { verdict, seqs: [1] } });
    const checked = boardPane({ ...b, tab: 'checks' }, RECT);
    const selected = all(checked).filter((cells) => cells.some((c) => c.surface === 'pick')).map(text).join('\n');
    expect(selected).toContain('tests');
    expect(selected).not.toContain('types');
    const checkWords = all(checked).map(text).join('\n');
    expect(checkWords).toContain('failure details only in inspector');
    expect(checkWords).not.toMatch(/try again|t tell|d changes|⏎/u);
    const reviewWords = lines({ ...b, tab: 'review', reading: { taskId: '31', hunks: DIFF_HUNKS, review: { checkout: '', reviewer: '', findings: [{ path: 'src/http/upload.ts', line: 118, severity: 'must-fix', claim: 'Keep the retry budget.' }] } } }).join('\n');
    expect(reviewWords).not.toMatch(/fix all|fix with the worker|dismiss|⏎/u);
    for (const words of [checkWords, reviewWords]) expect(words.replace(/\s+/gu, ' ')).toContain('[ ] tabs');
  });

  it('mounts the existing task panes, keeps each hidden frame and cursor, and exposes unavailable data', () => {
    const task = row({ key: '31', section: 'running', ...BOARD_FACTS });
    const b = board({
      rows: [task], subject: task,
      reading: { taskId: '31', hunks: DIFF_HUNKS, review: { checkout: '', reviewer: 'reviewer', findings: [{ path: 'src/http/upload.ts', line: 118, severity: 'must-fix', claim: 'Keep the retry budget. Otherwise uploads stall.' }] } },
    });
    const changes = { ...b, tab: 'changes' as const, local: { selected: 'src/http/upload.ts', top: 1 } };
    const first = boardPane(changes, RECT);
    expect(all(first).map(text).join('\n')).toContain("import { take }");
    const reviewed = boardPane({ ...b, tab: 'review' }, RECT);
    expect(all(reviewed).map(text).join('\n')).toContain('Keep the retry budget.');
    const checked = boardPane({ ...b, tab: 'checks', reading: null }, RECT);
    expect(all(checked).map(text).join('\n')).toContain('no checks recorded');
    expect(lines({ ...b, tab: 'checks', verification: { verdict: null, seqs: [], loaded: true } }).join(' ')).toContain('no verification recorded');
    expect(boardPane(changes, RECT)).toBe(first);
    expect(first.hits?.some((hit) => hit?.kind === 'file' && hit.file === 'src/http/upload.ts')).toBe(true);
    expect(lines({ ...b, tab: 'changes', subject: { ...task, opens: '', kind: 'planning' } }).join(' ')).toContain('No task data for this row');
    expect(lines({ ...b, tab: 'changes', reading: { taskId: '31', hunks: [], unread: 'branch unavailable' } }).join(' ')).toContain('branch unavailable');
    expect(lines({ ...b, tab: 'checks', verification: { verdict: null, seqs: [], error: 'store unavailable' } }).join(' ')).toContain('store unavailable');
  });

  const heldVerdict: Verified = { type: 'task.verified', taskId: '31', passed: true, checks: [{ name: 'types', ok: true, evidence: 'types clean', rule: '' }], seq: 1, at: 1 };
  it.each([
    { name: 'queued Changes keeps its plan', tab: 'changes', due: false, held: null, empty: { planned: { files: ['src/planned.ts'], base: '' } }, expected: 'src/planned.ts' },
    { name: 'running Changes watches during a read', tab: 'changes', due: true, held: null, empty: {}, expected: 'no changes yet · watching' },
    { name: 'running Changes watches an empty answer', tab: 'changes', due: true, held: { taskId: '31', hunks: [] }, empty: {}, expected: 'no changes yet · watching' },
    { name: 'running Changes shows a held answer', tab: 'changes', due: true, held: { taskId: '31', hunks: DIFF_HUNKS }, empty: {}, expected: 'const bucket = new Map()' },
    { name: 'ended Changes waits for git', tab: 'changes', due: true, held: null, empty: { ended: 'reading' }, expected: 'reading the diff…' },
    { name: 'ended Changes shows an empty answer', tab: 'changes', due: true, held: { taskId: '31', hunks: [] }, empty: { ended: 'reading' }, expected: 'no changes' },
    { name: 'queued Review is idle', tab: 'review', due: false, held: null, empty: {}, expected: 'Not reviewed' },
    { name: 'due Review waits', tab: 'review', due: true, held: null, empty: {}, expected: 'reading the review…' },
    { name: 'held Review is empty', tab: 'review', due: true, held: { taskId: '31', hunks: [] }, empty: {}, expected: 'Not reviewed' },
    { name: 'held Review shows findings', tab: 'review', due: true, held: { taskId: '31', hunks: [], review: { checkout: '', reviewer: 'reviewer', findings: [{ path: 'src/planned.ts', line: 2, severity: 'must-fix', claim: 'Keep the retry budget.' }] } }, empty: {}, expected: 'Keep the retry budget.' },
    { name: 'queued Checks is idle', tab: 'checks', due: false, held: null, empty: {}, expected: 'no verification recorded' },
    { name: 'due Checks waits', tab: 'checks', due: true, held: null, empty: {}, expected: 'reading checks…' },
    { name: 'sent Checks waits', tab: 'checks', due: true, held: { verdict: null, seqs: [] }, empty: {}, expected: 'reading checks…' },
    { name: 'held Checks is empty', tab: 'checks', due: true, held: { verdict: null, seqs: [], loaded: true }, empty: {}, expected: 'no verification recorded' },
    { name: 'held Checks shows evidence', tab: 'checks', due: true, held: { verdict: heldVerdict, seqs: [1], loaded: true }, empty: {}, expected: 'types clean' },
  ] as const)('draws $name', ({ tab, due, held, empty, expected }) => {
    const task = row({ key: '31', section: 'running' });
    const b = board({
      rows: [task], subject: task, tab, empty,
      ...(tab === 'checks' ? { checksDue: due, ...(held === null ? {} : { verification: held }) } : { diffDue: due, reading: held }),
    });
    expect(lines(b).join('\n')).toContain(expected);
  });

  it('hits only drawn tab labels and keeps the selected tab readable in the compact shell', () => {
    const input = realBoard({ theme: 'clay', depth: 'truecolor' }, { columns: 200, rows: 50 }, restoreTree([boardRow(0, 'done')]));
    const view = cockpitFrom(input);
    const rect = layout(200, 50, view.geometry).diff;
    const screen = cockpitScreen(view);
    const title = text(screen.rows[rect.y]?.cells ?? []);
    for (const [word, tab] of [['Board', 'board'], ['Changes', 'changes'], ['Review', 'review'], ['Checks', 'checks']] as const) {
      const x = title.indexOf(word, rect.x);
      expect(x).toBeGreaterThan(rect.x);
      for (const y of [rect.y, rect.y + 1]) {
        for (const offset of [0, Math.floor(word.length / 2), word.length - 1]) {
          expect(targetAt(view, x + offset, y, { cols: 200, rows: 50 })).toEqual({ kind: 'boardTab', tab });
        }
        expect(targetAt(view, x + word.length, y, { cols: 200, rows: 50 })).not.toEqual({ kind: 'boardTab', tab });
      }
      expect(titleText(boardPane(board({ tab }), { ...RECT, w: 20 }))).toBe(`${word}  [ ]`);
    }
    for (const [w, title] of [[9, 'Chang…'], [10, 'Change…']] as const) {
      const narrow = { ...RECT, w };
      const clipped = boardPane(board({ tab: 'changes' }), narrow);
      const canvas = canvasOf(w, RECT.h, 'none');
      drawPane(canvas, clipped, narrow);
      expect(text(canvas.rowsOut()[0]?.cells ?? [])).toContain(title);
      for (let x = 0; x < w; x += 1) expect(titleTabAt(clipped, narrow, x)).toBeNull();
    }

  });

  it.each([80, 120])('keeps the whole Changes controls clickable at %i columns', (columns) => {
    const input = realBoard({ theme: 'clay', depth: 'truecolor' }, { columns, rows: 24 }, restoreTree([boardRow(0, 'done')]));
    const cockpit = boardLocalTo(selectBoardTab(input.ui.cockpit, 'changes'), { whole: true });
    const whole = drawnFrame({
      ...input, ui: { ...input.ui, cockpit },
      extra: { ...input.extra, boardReads: { [cockpit.briefy.id]: { taskId: '1', hunks: DIFF_HUNKS } } },
    });
    const label = text(whole.screen.rows[whole.rect.y]?.cells ?? []);
    expect(label.slice(whole.rect.x)).toContain('Changes  [ ]');
    expect(targetAt(whole.view, label.indexOf('[ ]', whole.rect.x), whole.rect.y, { cols: columns, rows: 24 })).toEqual({ kind: 'boardTab', tab: 'review' });
  });

  it('reuses a hidden subject’s pane and pointer hits, with invalidation for data, local state, dimensions and theme', () => {
    const b = board({ rows: [...ROWS], at: '81', top: 1, now: 1_000 });
    const first = boardPane(b, RECT);
    boardPane({ ...b, view: { peek: '81' } }, RECT);
    const back = boardPane({ ...b }, RECT);
    expect(back).toBe(first);
    expect(back.hits).toBe(first.hits);
    expect(all(back).map(text).join('\n')).toContain('build a next.js app');
    for (const changed of [{ ...b, at: '83' }, { ...b, top: 4 }, { ...b, rows: [...b.rows] }, { ...b, look: { theme: 'paper' as const, depth: 'truecolor' as const } }]) {
      expect(boardPane(changed, RECT)).not.toBe(first);
    }
    expect(boardPane(b, { ...RECT, w: 34, h: 24 })).not.toBe(first);
    expect(boardPane(b, RECT)).not.toBe(first);
  });

  it('holds real grouped menu frames, walking and scrolling without changing any cell outside the board', () => {
    // The landing row's arrow moves under the sheet; the ready row's frames are the ones held.
    for (const [columns, rows, state] of [[200, 50, 'ready'], [120, 40, 'ready'], [80, 24, 'ready'], [120, 12, 'ready'], [200, 50, 'landing'], [80, 24, 'landing']] as const) {
      const base = inspectorFrame(state, { theme: 'clay', depth: 'truecolor' }, { columns, rows });
      const input = { ...base, live: { ...base.live, alive: true } };
      const before = drawnFrame(input);
      expect(state === 'ready' || before.painted.some((cell) => cell.live?.moving.kind === 'breath')).toBe(true);
      const { rect } = before;
      const outside = (_: unknown, i: number): boolean => Math.floor(i / columns) <= rect.y || Math.floor(i / columns) >= rect.y + rect.h - 1 || i % columns <= rect.x || i % columns >= rect.x + rect.w - 1;
      const frames = [...BOARD_MENU[state === 'ready' ? 'merge' : state].keys()].map((at) => {
        const open = boardMenuFrame(input, at);
        const drawn = drawnFrame(open);
        expect(drawn.view.menu).toBeUndefined();
        const menu = drawn.view.boardMenu;
        if (menu === undefined) throw new Error('board sheet not mounted');
        const drawing = rowMenuLayout(paneInner(rect, { bleed: true }), menu.sheet);
        expect(drawing.picks).toContain(at);
        expect(drawn.painted.filter(outside)).toEqual(before.painted.filter(outside));
        const { x, y, w, h } = drawing.rect;
        const sheet = drawn.painted.filter((_, i) => Math.floor(i / columns) >= y && Math.floor(i / columns) < y + h && i % columns >= x && i % columns < x + w);
        expect(sheet.some((cell) => cell.live !== undefined)).toBe(false);
        expect(sheet.some((cell) => cell.bold)).toBe(true);
        const moved = drawn.painted.map((cell) => movedCell(cell, input.live.now + 1_000));
        expect(moved.filter(outside)).toEqual(before.painted.map((cell) => movedCell(cell, input.live.now + 1_000)).filter(outside));
        expect(drawnFrame({ ...open, ui: { ...open.ui, rowMenu: null } }).painted).toEqual(before.painted);
        return { at, frame: boardFrame(drawn).join('\n'), paint: digest(sheet) };
      });
      if (state === 'landing') continue;
      expect(frames).toMatchSnapshot(`${String(columns)}x${String(rows)} row menu`);
      const open = boardMenuFrame(input);
      const folded = { ...open, ui: { ...open.ui, diffPin: 'off' as const } };
      const drawn = drawnFrame(folded);
      expect(drawn.painted).toEqual(drawnFrame({ ...folded, ui: { ...folded.ui, rowMenu: null } }).painted);
      expect(drawn.screen.rows.map((r) => text(r.cells)).join('\n')).toMatchSnapshot(`${String(columns)}x${String(rows)} folded menu`);
    }
  });

  it('mounts the same sheet for each real row state and preserves full-auto words', () => {
    for (const theme of ['clay', 'paper'] as const) {
      const frames = BOARD_STATES.filter((state) => state !== 'empty').map((state) => {
        const input = boardMenuFrame(inspectorFrame(state, { theme, depth: 'truecolor' }, { columns: 120, rows: 40 }));
        const drawn = drawnFrame(input);
        expect(drawn.view.menu).toBeUndefined();
        expect(drawn.view.boardMenu?.sheet.menu).toEqual(input.ui.rowMenu);
        return { state, frame: boardFrame(drawn).join('\n'), paint: digest(insideBoard(drawn, 120)) };
      });
      expect(frames).toMatchSnapshot(`${theme} row states`);
    }
    const input = boardMenuFrame(inspectorFrame('ready', { theme: 'clay', depth: 'truecolor' }, { columns: 120, rows: 40 }));
    const auto = drawnFrame({ ...input, ui: { ...input.ui, profile: 'full-auto' } });
    expect(auto.screen.rows.map((r) => text(r.cells)).join('\n')).toContain('merge anyway');
  });

  // The owner, 2026-10-28: "very less column assigned to working, landing, done today", then "when i open other pull
  // requests … other sections gets compacted … let the sections grow vertically with scrolling allowed". One list: an
  // open lane is drawn whole, and the list scrolls as one under a fixed details band.
  it('draws open lanes whole as one list that scrolls, never a share per lane, the selected row in view', () => {
    const rows = Array.from({ length: 200 }, (_, i) => row({ key: String(i + 1), section: i < 176 ? 'needs you' : i < 190 ? 'running' : 'landing' }));
    const top = boardPane(board({ rows, at: '1', focused: true }), { ...RECT, h: 60 });
    const keys = (pane: Pane) => (pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []);
    // From the top, Needs you runs on past fifteen rows: no lane is cut to a share of the room.
    expect(keys(top).length).toBeGreaterThan(15);
    expect(keys(top)).toEqual(Array.from({ length: keys(top).length }, (_, i) => String(i + 1)));
    expect(all(top).map(text).find((line) => line.includes('↓ '))?.trim()).toBe(`↓ ${String(200 - keys(top).length)} more`);
    // Following a Working row, Working is drawn whole and Landing after it: lanes stay in order, each one whole.
    const working = boardPane(board({ rows, at: '185', focused: true }), { ...RECT, h: 60 });
    // Lanes run on into each other as one list: Needs you's last row, then Working's first, around the lit row.
    expect(keys(working)).toEqual(expect.arrayContaining(['176', '177', '185']));
    expect(inspection(working).map(text).some((line) => /task 185\s+#185$/u.test(line))).toBe(true);
    // The lane the list is scrolled into keeps its heading on the first line.
    expect(text(all(working)[0] ?? []).trim()).toMatch(/^▼ Needs you\s+176$/u);

    const balanced = Array.from({ length: 53 }, (_, i) => row({
      key: String(i + 1), section: i < 19 ? 'needs you' : i < 48 ? 'running' : 'landing',
      kind: i === 0 ? 'answer' : i === 1 ? 'merge' : i === 2 ? 'failed' : 'working',
      ...(i === 0 ? { answers: ['use fixture', 'cancel'] } : {}),
      ...(i >= 19 && i < 48 ? { steps: [{ text: 'Read', state: 'done' }, { text: 'Change', state: 'doing' }, { text: 'Test', state: 'todo' }] } : {}),
    }));
    for (const [w, h] of [[65, 50], [34, 40]] as const) {
      holdLaneLayout(board({ rows: balanced, at: '1', focused: true }), { ...RECT, w: w + 2, h });
    }
  });

  it.each(['clay', 'paper'] as const)('keeps crowded %s lanes, the selection and details inside the pane at both sizes', (theme) => {
    for (const [columns, rows] of FRAME_SIZES) {
      const input = crowdedBoardFrame({ theme, depth: 'truecolor' }, { columns, rows });
      const drawn = drawnFrame(input);
      const { board: b } = drawn.view;
      if (b === undefined) throw new Error('missing board');
      const pane = boardPane(b, drawn.rect);
      const words = all(pane).map(text);
      // One list followed to the lit Working row: the lane scrolled into keeps its heading, Working's own follows.
      expect(words.filter((line) => HEAD_WORDS.test(line)).map((line) => line.trim().split(/\s{2,}/u)[0])).toEqual(['▼ Needs you', '▼ Working']);
      const keys = boardKeys(pane);
      expect(keys).toEqual(expect.arrayContaining(['176', '177']));
      expect(inspection(pane).map(text).join('\n')).toContain('#177');
      expect(all(pane)).toHaveLength(paneRoom(pane, drawn.rect));
      // Wheeled to its end, the list shows its last lanes whole, and the details stay on the lit row.
      const last = boardPane({ ...b, top: 999_999 }, drawn.rect);
      expect(boardKeys(last).at(-1)).toBe(b.rows.at(-1)?.key);
      expect(inspection(last)).toEqual(inspection(pane));
      expect({ frame: boardFrame(drawn).join('\n'), paint: digest(insideBoard(drawn, columns)) }).toMatchSnapshot(`${String(columns)}x${String(rows)} crowded lanes`);
    }
  });

  it('keeps the selected row and its inspector on a crowded 80x24 board', () => {
    const input = crowdedBoardFrame({ theme: 'clay', depth: 'truecolor' }, { columns: 80, rows: 24 });
    const drawn = drawnFrame(input);
    const pane = paneOfFrame(input);
    expect(boardKeys(pane)).toContain('177');
    expect(inspection(pane).map(text).join('\n')).toContain('#177');
    expect(all(pane).at(-1)?.map((cell) => cell.text).join('')).toContain('↑↓ move');
    expect(all(pane)).toHaveLength(paneRoom(pane, drawn.rect));
    expect(drawn.painted).toHaveLength(80 * 24);
  });

  it('gives up inspector padding before folded headings when a narrow card has many answers', () => {
    const rows = Array.from({ length: 90 }, (_, i) => row({
      key: String(i + 1), section: i < 30 ? 'needs you' : i < 60 ? 'running' : 'landing',
      kind: i < 30 ? 'answer' : 'working',
      answers: i === 0 ? Array.from({ length: 9 }, (_, n) => `answer ${String(n + 1)}`) : [],
    }));
    const pane = boardPane(board({ rows, at: '1', focused: true }), { ...RECT, w: 36, h: 40 });
    const drawn = all(pane).map(text);
    // One list from its top: the lit row's lane and its first rows, the tall card whole beneath them.
    expect(drawn.filter((line) => HEAD_WORDS.test(line)).map((line) => line.trim())[0]).toBe('▼ Needs you  30');
    expect(text(drawnRow(pane, '1'))).toContain('task 1');
    expect(inspection(pane).map(text).some((line) => line.includes('9 answer 9'))).toBe(true);
    expect(drawn.at(-1)).toContain('esc back');
  });

  it.each(['clay', 'paper'] as const)('holds real %s batch, peek, filter and lane frames without changing surrounding cells', (theme) => {
    for (const [columns, rows] of FRAME_SIZES) {
      for (const depth of ['truecolor', '256', '16'] as const) {
        const frames = BOARD_MODES.map((mode) => {
          const input = boardModeFrame(mode, { theme, depth }, { columns, rows });
          const drawn = drawnFrame(input);
          const { view, rect, painted } = drawn;
          if (view.board === undefined) throw new Error('missing board');
          const pane = boardPane(view.board, rect);
          const words = all(pane).map(text);
          checkMode(mode, pane, words);
          const before = drawnFrame({ ...input, ui: { ...input.ui, cockpit: { ...input.ui.cockpit, boardView: {} } } });
          const outside = (_: unknown, i: number): boolean => Math.floor(i / columns) < rect.y || Math.floor(i / columns) >= rect.y + rect.h - 1 || i % columns <= rect.x || i % columns >= rect.x + rect.w - 1;
          expect(painted.filter(outside)).toEqual(before.painted.filter(outside));
          const inside = insideBoard(drawn, columns);
          expect(inside.map((cell) => cell.ch).join('')).not.toMatch(/[│┃]/u);
          if (depth === '16') expect(inside.every((cell) => cell.bg === '')).toBe(true);
          expect(all(pane)).toHaveLength(paneRoom(pane, rect));
          return { mode, frame: boardFrame(drawn).join('\n'), paint: digest(inside) };
        });
        expect(frames).toMatchSnapshot(`${String(columns)}x${String(rows)} ${depth} modes`);
      }
    }
  });

  it.each(['passed', 'running', 'failed'] as const)('follows the lit row’s %s check and facts without aggregating other rows', (check) => {
    const task = row({ key: '1', section: 'running', check, ...BOARD_FACTS });
    const other = row({
      key: '2', section: 'running', check: 'failed',
      change: { added: 0, removed: 7, files: 1 },
      review: { ...BOARD_FACTS.review, blocking: 0, other: 0 },
    });
    const pr = { ...task, key: '#1', opens: '1', kind: 'pr' as const, section: 'pull requests' as const };
    const shared = board({ rows: [task, other, pr] });
    const pane = boardPane(shared, RECT);
    const glyph = { passed: '✓', running: '●', failed: '✗' }[check];
    expect(titleText(pane)).toBe(`Board   Changes +212 −40   Review 3   Checks ${glyph}`);
    expect(pane.title).toBe(boardPane({ ...shared, focused: true, at: '1' }, RECT).title);
    expect(titleText(boardPane({ ...shared, at: '2' }, RECT))).toBe('Board   Changes −7   Review   Checks ✗');
    expect(titleText(boardPane({ ...shared, at: '#1' }, RECT))).toBe(titleText(pane));
    expect(titleText(boardPane({ ...shared, at: 'gone' }, RECT))).toBe(titleText(pane));
    expect(titleText(boardPane({ ...shared, rows: [other], all: shared.rows, at: '1' }, RECT))).toBe('Board   Changes −7   Review   Checks ✗');
    expect(titleText(boardPane(shared, { ...RECT, w: 36 }))).toBe('Board  Changes  Review  Checks');
    const noMatches = { ...shared, rows: [], all: shared.rows, view: { query: 'missing' } };
    expect(titleText(boardPane(noMatches, RECT))).toBe('Board   Changes   Review   Checks');
    expect(lines(noMatches).some((line) => line.includes('No matching tasks'))).toBe(true);
    expect(boardPane(shared, RECT).title).toBe(pane.title);
  });

  it('suppresses zero changes and unavailable reviews, and rejects unusable tab widths', () => {
    const quiet = row({
      key: '1', section: 'running', change: { added: 0, removed: 0, files: 0 },
      review: { ...BOARD_FACTS.review, state: 'none' },
    });
    const shared = board({ rows: [quiet] });
    expect(titleText(boardPane(shared, RECT))).toBe('Board   Changes   Review   Checks');
    const additions = { ...quiet, change: { added: 1_234, removed: 0, files: 1 }, review: { ...BOARD_FACTS.review, state: 'failed' as const } };
    expect(titleText(boardPane(board({ rows: [additions] }), RECT))).toBe('Board   Changes +1,234   Review   Checks');
    for (const width of [-1, 1.5, Infinity, NaN]) {
      expect(() => boardTabs(shared, width)).toThrow('board tab width');
    }
  });

  it.each(['clay', 'paper'] as const)('holds real %s client frames at both widths, with the surrounding cells unchanged', (theme) => {
    const inputs: FrameInput[] = [];
    for (const [columns, rows] of [[200, 50], [120, 40]] as const) {
      const look: Look = { theme, depth: 'truecolor' };
      const tree = restoreTree([{ ...boardRow(0, 'done'), ...BOARD_FACTS }, boardRow(1, 'running')]);
      const input = realBoard(look, { columns, rows }, tree);
      inputs.push(input);
      const { view, rect, screen, painted } = drawnFrame(input);
      expect(rect.w - 2).toBe(columns === 200 ? 65 : 34);
      expect(view.board?.rows.map((r) => r.key)).toEqual(['1', '2']);
      const frame = screen.rows.map((r) => text(r.cells)).join('\n');
      const top = screen.rows[rect.y], under = screen.rows[rect.y + 1];
      if (top === undefined || under === undefined || view.board === undefined) throw new Error('board frame missing');
      expect({ frame, top: paintRow(top, look), under: paintRow(under, look) }).toMatchSnapshot(`${String(columns)}x${String(rows)}`);
      expect(digest(outsideBoard({ painted, rect, view, screen }, columns))).toBe(MAIN_OUTSIDE[theme][columns]);

      // Replace only the new labels with the previous border title on the same real client frame.
      const pane = boardPane(view.board, rect);
      const legacy = vi.spyOn(boardDrawing, 'boardPane').mockReturnValue({ ...pane, title: 'board', counter: '2 tasks' });
      try {
        const before = cockpitScreen(view);
        const cells = (s: typeof screen) => compose(s.rows.map((r) => ({ line: paintRow(r, look), hit: null })), { cols: columns, rows, ground: '' }).cells;
        const outsideLabels = (_: unknown, i: number): boolean => Math.floor(i / columns) < rect.y || Math.floor(i / columns) > rect.y + 1 || i % columns < rect.x || i % columns >= rect.x + rect.w;
        expect(cells(screen).filter(outsideLabels)).toEqual(cells(before).filter(outsideLabels));
        expect(text(between(under.cells, rect.x + 1, rect.x + rect.w - 1)).trim()).toBe('─────');
      } finally { legacy.mockRestore(); }
    }
    for (const input of inputs) for (const front of [true, false]) holdTabRoundTrips(input, { front });
  });

  it.each(['clay', 'paper'] as const)('holds real %s inspector states at both widths without interior walls or shadows', (theme) => {
    for (const [columns, rows] of [[200, 50], [120, 40]] as const) {
      for (const state of BOARD_STATES) {
        const input = inspectorFrame(state, { theme, depth: 'truecolor' }, { columns, rows });
        const { view, rect, screen, painted } = drawnFrame(input);
        const inside = painted.filter((_, i) => Math.floor(i / columns) > rect.y && Math.floor(i / columns) < rect.y + rect.h - 1 && i % columns > rect.x && i % columns < rect.x + rect.w - 1);
        expect(inside.map((cell) => cell.ch).join('')).not.toMatch(/[│┃║┆┊┋┇▁▂▃▄▅▆▇█]/u);
        if (view.board === undefined) throw new Error('board missing');
        const pane = boardPane(view.board, rect);
        expect(all(pane).flat().every((cell) => cell.surface === undefined || ['pick', 'inspect', 'chip'].includes(cell.surface))).toBe(true);
        expect(all(pane)).toHaveLength(paneRoom(pane, rect));
        if (state === 'pr') {
          const title = inspection(pane).flat().filter((cell) => cell.ink === 't1' && cell.paint?.bold === true);
          expect(text(title)).toContain('Tighten');
        }
        if (state === 'landed') expect(text(inspection(pane)[1] ?? [])).toContain({ 120: '#3', 200: '4m' }[columns]);
        if (state === 'calm') {
          const words = inspection(pane).map(text).map((line) => line.trim()).filter(Boolean);
          expect(words[0]).toBe('✓ Nothing needs you');
          expect(words.slice(1).join(' ')).toBe('2 working · 14 landed today, the last one 3 min ago');
          expect(all(pane).map(text).find((line) => line.includes('Done today'))).toMatch(/Done today  14   2 new/u);
          expect(text(between(screen.rows[rect.y]?.cells ?? [], rect.x, rect.x + rect.w))).toContain('Checks');
        }
        const frame = boardFrame({ screen, rect }).join('\n');
        expect({ frame, paint: digest(inside) }).toMatchSnapshot(`${String(columns)}x${String(rows)} ${state}`);
      }
    }
  });

  it.each(['clay', 'paper'] as const)('holds grown %s details without changing surrounding cells', (theme) => {
    for (const [columns, rows] of FRAME_SIZES) {
      for (const state of ['working', 'answer', 'pr'] as const) {
        const base = inspectorFrame(state, { theme, depth: 'truecolor' }, { columns, rows });
        const selected = cockpitFrom(base).board?.at;
        if (selected === null || selected === undefined) throw new Error('details fixture needs a selection');
        const expanded = { ...base, ui: { ...base.ui, cockpit: { ...base.ui.cockpit, boardView: { details: selected } } } };
        const before = drawnFrame(base), after = drawnFrame(expanded);
        expect(outsideBoard(after, columns)).toEqual(outsideBoard(before, columns));
        expect(boardFrame(after).join('\n')).toMatchSnapshot(`${String(columns)}x${String(rows)} ${state} details`);
        expect(all(paneOfFrame(expanded))).toHaveLength(paneRoom(paneOfFrame(expanded), after.rect));
      }
    }
  });

  it.each(['clay', 'paper'] as const)('holds every real %s state at 256 and 16 colours', (theme) => {
    for (const [columns, rows] of [[200, 50], [120, 40]] as const) {
      for (const depth of ['256', '16'] as const) {
        const frames = BOARD_STATES.map((state) => {
          const input = inspectorFrame(state, { theme, depth }, { columns, rows });
          const drawn = drawnFrame(input);
          const cells = insideBoard(drawn, columns);
          if (depth === '16') expect(cells.every((cell) => cell.bg === '')).toBe(true);
          if (depth === '256') expect(cells.some((cell) => cell.bg === surfaceBackground('inspect', input.look))).toBe(true);
          const frame = drawn.screen.rows.slice(drawn.rect.y, drawn.rect.y + drawn.rect.h).map((r) => text(between(r.cells, drawn.rect.x, drawn.rect.x + drawn.rect.w))).join('\n');
          return { state, frame, paint: digest(cells) };
        });
        holdTierFrames(frames, columns, rows, depth);
      }
    }
  });

  it.each(['clay', 'paper'] as const)('breathes cached real %s glyphs with still minute labels at both widths and all colour tiers', (theme) => {
    for (const [columns, rows] of [[200, 50], [120, 40]] as const) {
      for (const depth of ['truecolor', '256', '16'] as const) {
        const frames = ['working', 'landing'].map((state) => {
          if (state !== 'working' && state !== 'landing') throw new Error('invalid moving state');
          const input = inspectorFrame(state, { theme, depth }, { columns, rows });
          const cells = insideBoard(drawnFrame({ ...input, live: { ...input.live, alive: true } }), columns);
          const after = cells.map((cell) => movedCell(cell, input.live.now + 1_000));
          const breaths = (of: readonly GridCell[]): readonly GridCell[] => of.filter((cell) => cell.live?.moving.kind === 'breath');
          expect([...new Set(breaths(cells).map((cell) => cell.ch))]).toEqual(state === 'landing' ? ['↑'] : []);
          expect(breaths(after).map((cell) => cell.dim)).toEqual(breaths(cells).map((cell) => !cell.dim));
          expect(cells.filter((cell) => cell.live?.moving.kind === 'clock')).toEqual([]);
          expect(after.map((cell) => cell.ch)).toEqual(cells.map((cell) => cell.ch));
          expect(after.map((cell) => cell.bg)).toEqual(cells.map((cell) => cell.bg));
          const still = insideBoard(drawnFrame({ ...input, live: { ...input.live, alive: false } }), columns);
          expect(still.filter((cell) => cell.live !== undefined)).toEqual([]);
          return { state, moving: digest(cells), after: digest(after), still: digest(still) };
        });
        holdTierFrames(frames, columns, rows, depth);
      }
    }
  });
});
