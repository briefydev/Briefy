// The one dialog component (row 10, the owner, 2026-09-16: "ONE reusable component is supposed to be used for
// everything like plan mode, asking anything, any / command — all should appear in the same reusable modal, only
// the content inside changes"), in its one box (2026-09-25: "the border should be from all 4 sides", "the modal
// should be always centered of the briefy PTY screen", "when a text is too long horizontally it should
// automatically come to the next line"). Cards stand in the tray since 2026-10-14 (the owner: every card grows out of
// the composer), the same rows in glass. Every row inside the border or the tray is compared glyph for glyph at 120x40
// and at 80x24, with the inks no row is without: the title bold in the edge, the risk row bold in the warn ink, numbers
// and legends quiet, the bar row's label in the accent, the current item green with its `✔`. The `/` menu stays
// above the composer; toasts float over content, clear of borders, the composer and opened dialogs.
import { describe, expect, it } from 'vitest';
import { frontList, PLAN_CARD, PLANNED_GOAL, rowTexts, wideFrame, withWorker, WORDS_CARD } from '../../evals/frame-fixture.js';
import { MENU_ROWS, menuRows } from './dialog.js';
import { SETTINGS_OPEN } from '../settings-keys.js';
import { folderName } from '../settings-model.js';
import { dialogColsOf, drawModal, modalHit, whereOf } from './cockpit-dialog.js';
import { layout, type Rect } from './layout.js';
import { canvasOf } from './canvas.js';
import { THUMB } from './scroll.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { COCKPIT_MODAL_DEMO } from './cockpit-demo.js';
import { screenFromEvent } from './from-events.js';
import type { FrameInput } from './frame.js';
import type { Question } from '../state.js';
import { c, type Cell, type Screen } from '../paint/model.js';
import { modalsOf } from './cockpit-modals.js';
import { slashItems } from '../menu.js';
import { fieldRows } from './dialog-rows.js';
import { fieldText } from './field-text.js';

const WIDE = { columns: 120, rows: 40 };
const NARROW = { columns: 80, rows: 24 };
/** Where the dock's rows stand, for the menu and the toasts: two columns past the sidebar's edge. */
const X = 28;
const WIDE_W = 90;
const NARROW_W = 50;
/** The dock at its default height, so the menu and the toasts have conversation rows to take (`dock-above.ts`). */
const DOCK = 14;

it('draws a field cursor at its insertion point, including a wide character', () => {
  for (const text of ['abcde', 'abc界e']) {
    const rows = fieldRows({ text, cursor: 3, room: 70 });
    expect(rows.flat().filter((cell) => cell.paint?.inverse).map((cell) => cell.text)).toEqual([text[3]]);
    expect(rows.flat().map((cell) => cell.text).join('')).toBe(` ❯ ${text}`);
  }
});

it('keeps spaces while wrapping an editable field and highlights the selected range', () => {
  const text = '  keep these   spaces ';
  const rows = fieldText({ text, cols: 7, cursor: 8, selection: { from: 3, to: 8 } });
  expect(rows.flat().map((cell) => cell.text).join('')).toBe(text);
  expect(rows.flat().filter((cell) => cell.paint?.inverse).map((cell) => cell.text).join('')).toBe(text.slice(3, 9));
  expect(rows.every((row) => row.map((cell) => cell.text).join('').length <= 7)).toBe(true);
});

it.each([WIDE, NARROW])('keeps long input, its cursor and its footer visible at $columns columns', (size) => {
  const text = Array.from({ length: 70 }, (_, i) => `line-${String(i).padStart(2, '0')} ${'words '.repeat(8)}`).join('\n');
  const where = { held: { x: 0, y: 1, w: size.columns, h: size.rows - 6 }, size: { cols: size.columns, rows: size.rows } };
  for (const cursor of [0, text.length]) {
    const canvas = canvasOf(size.columns, size.rows, 'base');
    const rect = drawModal(canvas, { id: 'command', kind: 'opened', title: 'Edit brief', input: text, inputCursor: cursor, cells: [[c('plain', 'Description')]], at: 0, keys: [{ key: '↵', word: 'keep field' }, { key: 'esc', word: 'back' }] }, where);
    const drawn = canvas.rowsOut().map((row) => row.cells.map((cell) => cell.text).join('')).join('\n');
    expect(rect.y + rect.h).toBeLessThanOrEqual(where.held.y + where.held.h);
    expect(drawn).toContain('esc back');
    expect(drawn).toContain(cursor === 0 ? 'line-00' : 'line-69');
    expect(drawn).not.toContain(cursor === 0 ? 'line-69' : 'line-00');
    expect(canvas.rowsOut().flatMap((row) => row.cells).some((cell) => cell.paint?.inverse === true)).toBe(true);
  }
});

const at = (f: FrameInput, size: { readonly columns: number; readonly rows: number }, over: Partial<FrameInput['ui']> = {}): FrameInput => withWorker({ ...f, size, ui: { ...f.ui, ...over, cockpitAt: { ...f.ui.cockpitAt, dock: DOCK } } });

const screenOf = (f: FrameInput): Screen => cockpitScreen(cockpitFrom(f));

/** Rows `[from, to)` of a frame, each cut to the columns `[x, x + w)` and its trailing air trimmed. */
const cut = (rows: readonly string[], o: { readonly from: number; readonly to: number; readonly x: number; readonly w: number }): readonly string[] => rows.slice(o.from, o.to).map((r) => r.slice(o.x, o.x + o.w).trimEnd());

/** The dialog as drawn, found by the `╭` its box opens with: where the box is, its top edge, and every row inside
 *  the border with the border and its column of air cut off. */
type Drawn = { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly edge: string; readonly rows: readonly string[] };
const boxOf = (f: FrameInput): Drawn => {
  const rows = rowTexts(screenOf(f));
  const y = rows.findIndex((r) => r.includes('╭'));
  expect(y, 'a dialog with a rounded box').toBeGreaterThanOrEqual(0);
  const line = rows[y] ?? '';
  const x = line.indexOf('╭');
  const w = line.indexOf('╮') - x + 1;
  const bottom = rows.findIndex((r, i) => i > y && r.slice(x, x + 1) === '╰');
  expect(rows.slice(y + 1, bottom).every((r) => r[x] === '│' && ['│', '┃'].includes(r[x + w - 1] ?? ''))).toBe(true);
  return { x, y, w, h: bottom - y + 1, edge: line.slice(x, x + w), rows: rows.slice(y + 1, bottom).map((r) => r.slice(x + 2, x + w - 2).trimEnd()) };
};

/** The tray's two glass sides, which the rows its card is laid out to leave (`glass-box.ts`). */
const SIDES = 2;

/** **A card, in the tray** (the owner, 2026-10-14): found by its rim; its title the first row, its rows down to its foot,
 *  each read from its indent, as the box's were; it stands in the composer's place, so `line`, the bar, is right under it. */
type Tray = { readonly x: number; readonly y: number; readonly w: number; readonly line: number; readonly title: string; readonly rows: readonly string[] };
const trayOf = (f: FrameInput): Tray => {
  const rows = rowTexts(screenOf(f));
  const y = rows.findIndex((r) => /╭─{8,}╮/u.test(r));
  expect(y, 'a card in the tray').toBeGreaterThanOrEqual(0);
  const x = rows[y]?.indexOf('╭') ?? 0;
  const w = (rows[y]?.indexOf('╮') ?? 0) - x + 1;
  const foot = rows.findIndex((r, i) => i > y && r[x] === '╰');
  // The side takes each row's first cell, its indent: read back as the space it stands for.
  const inside = rows.slice(y + 1, foot).map((r) => ` ${r.slice(x + 1, x + w - 1)}`.trimEnd());
  expect(rows[foot + 1]?.slice(x), 'the bar right under it, and no second box').not.toMatch(/[╭❯]/u);
  return { x, y, w, line: foot + 1, title: inside[0]?.trim() ?? '', rows: inside.slice(1) };
};

/** The top edge a title cuts into, `w` columns wide. */
const edge = (title: string, w: number, note = ''): string => `╭─ ${title} ${'─'.repeat(w - title.length - 5 - (note === '' ? 0 : note.length + 3))}${note === '' ? '' : ` ${note} ─`}╮`;

/** A frame with this much of the client's state over the fixture's. */
const on = (over: Partial<FrameInput>, ui: Partial<FrameInput['ui']> = {}): FrameInput => {
  const base = wideFrame();
  return withWorker({ ...base, ...over, ui: { ...base.ui, ...ui } });
};

it.each(['settings', 'dial'] as const)('keeps %s choices and the full key legend visible in a short window', (id) => {
  const size = { columns: 60, rows: 18 };
  const f = on({ size }, id === 'settings' ? { settings: SETTINGS_OPEN } : { dial: true, dialPick: 'plan' });
  const modal = modalsOf(f, { cols: size.columns, dock: size.columns - 4, menuRoom: MENU_ROWS }).find((m) => m.id === id);
  if (modal === undefined) throw new Error(`Missing ${id} dialog`);
  const canvas = canvasOf(size.columns, size.rows, 'base');
  drawModal(canvas, modal, { held: { x: 0, y: 1, w: size.columns, h: 11 }, size: { cols: size.columns, rows: size.rows } });
  const drawn = canvas.rowsOut().map((row) => row.cells.map((cell) => cell.text).join('')).join('\n');
  expect(drawn).toContain(id === 'settings' ? 'Mode' : '4. plan');
  expect(drawn).toContain(id === 'settings' ? 'esc close' : 'esc keep current mode');
  if (id === 'settings') expect(drawn).toContain('? details');
});

/** An answer's row with the key that takes it at its right end, in a card `w` wide. */
const keyed = (row: string, key: string, w: number): string => `${row}${' '.repeat(w - SIDES - 1 - row.length - key.length)}${key}`;

/** The frame the grammar says, trailing air trimmed: what `dialogOf` is compared with, row for row. */
const frame = (rows: readonly string[]): readonly string[] => rows.map((r) => r.trimEnd());

/** The cell a word is drawn in, on the row that carries it: its ink and its paint are what the grammar says. */
const cellOf = (f: FrameInput, word: string): Cell => {
  const s = screenOf(f);
  for (const row of s.rows) {
    const cell = row.cells.find((cl) => cl.text.includes(word));
    if (cell !== undefined) return cell;
  }
  throw new Error(`no cell says ${word}`);
};

const PERMISSION: Question = {
  questionId: 'q1',
  taskId: '58',
  text: 'w58: run: npm test · shell reaching OUTSIDE the worktree · irreversible',
  options: ['allow', 'always', 'deny'],
  kind: 'permission',
  input: { command: 'npm test' },
  detail: { who: 'w58', run: 'npm test', reach: 'shell reaching OUTSIDE the worktree', reversible: false },
};

/** The legend at the tray's width beside the sidebar and the diff pane: every key, on as many rows as it takes. */
// No `v` on a command: it has no change to open (the walk, 2026-12-08: the key was offered and did nothing).
const LEGEND = ['   ↵ take · ↑↓ select · esc hide · e edit'];

describe('a permission card — in the tray, the risk row, the command three in', () => {
  const f = (): FrameInput => on({ question: PERMISSION }, { selected: '58' });

  it('at 120x40 with the bar on the first row: grown out of the composer, as wide as it, the title its first row', () => {
    const d = trayOf(at(f(), WIDE));
    expect(d.title).toBe('◆ #58 is asking');
    expect(d.rows).toEqual(
      frame([
        '   shell reaching OUTSIDE the worktree · irreversible',
        '',
        '   npm test',
        '',
        '   Do you want to proceed?',
        keyed(' ❯ 1. Yes, once', 'y', d.w),
        keyed('   2. Yes, and remember this', 'a', d.w),
        keyed('   3. No, nothing runs', 'n', d.w),
        keyed('   4. No, and tell it what to do differently', 'space', d.w),
        '',
        ...LEGEND,
      ]),
    );
    // The bar is whole under it.
    const rows = rowTexts(screenOf(at(f(), WIDE)));
    expect(rows[d.line]?.slice(d.x, d.x + 2)).toBe(' ▸');
    expect(d.y + d.rows.length + 3).toBe(d.line);
  });

  it('wears the inks the grammar names: the mark warn while it waits, the title bold, the rim one ink on every edge, the risk warn, the bar and its label accent, the rest quiet or content', () => {
    const on = at(f(), WIDE);
    expect(cellOf(on, '#58 is asking')).toMatchObject({ ink: 't1', paint: { bold: true } });
    expect(cellOf(on, '◆ ').ink).toBe('warn');
    expect(cellOf(on, '╭──').ink).toBe('track');
    const titled = screenOf(on).rows.find((r) => r.cells.some((x) => x.text.includes('#58 is asking')))?.cells ?? [];
    expect(titled[titled.findIndex((x) => x.text.includes('#58 is asking')) - 2]).toMatchObject({ text: '│', ink: 'track' });
    expect(cellOf(on, 'OUTSIDE the worktree').ink).toBe('warn');
    expect(cellOf(on, 'npm test').ink).toBe('t2');
    expect(cellOf(on, '❯').ink).toBe('accent');
    expect(cellOf(on, 'Yes, once').ink).toBe('accent');
    expect(cellOf(on, 'Yes, and remember this').ink).toBe('t2');
    expect(cellOf(on, '2. ').ink).toBe('t3');
    expect(cellOf(on, '↵ take').ink).toBe('t3');
  });

  // Its own body (`raise`) stood half a cell inside every edge line and stopped a row above the line you answer on: a
  // seam on all four sides (the owner, 2026-12-11). It keeps the dock's ground now, as the composer's glass does.
  it('paints no ground of its own, from its rim down to the line you answer on', () => {
    const d = trayOf(at(f(), WIDE));
    const rows = screenOf(at(f(), WIDE)).rows.slice(d.y, d.line + 1);
    expect(rows).toHaveLength(d.line + 1 - d.y);
    expect(rows.filter((r) => r.cells.some((cell) => cell.surface === 'raise'))).toEqual([]);
  });

  it('at 120x40 with the bar on the second row, whose consequence is the quiet line under it', () => {
    const d = trayOf(at(f(), WIDE, { choice: 1 }));
    expect(d.rows.slice(4, 10)).toEqual(
      frame(['   Do you want to proceed?', keyed('   1. Yes, once', 'y', d.w), keyed(' ❯ 2. Yes, and remember this', 'a', d.w), '      this repo, this exact line, for 7 days', keyed('   3. No, nothing runs', 'n', d.w), keyed('   4. No, and tell it what to do differently', 'space', d.w)]),
    );
    expect(cellOf(at(f(), WIDE, { choice: 1 }), 'this repo, this exact line').ink).toBe('t3');
  });

  it('at 80x24: gives up nothing but its blank rows — the title, the risk, the answers with their keys and the legend stay', () => {
    const d = trayOf(at(f(), NARROW));
    expect(d.title).toBe('◆ #58 is asking');
    const said = d.rows.join(' ').replace(/\s+/gu, ' ');
    for (const words of ['shell reaching OUTSIDE the worktree · irreversible', 'npm test', '❯ 1. Yes, once y', '3. No, nothing runs n', '↵ take · ↑↓ select', 'esc hide · e edit']) expect(said).toContain(words);
    expect(d.x + d.w).toBeLessThanOrEqual(NARROW.columns);
  });
});

// Walk 2, 2026-11-28: the stopped card's one option is its key, `S`: its footer read `S S` and `↑↓ select` with nothing
// to walk, and its row read `1. S` with its words on the line under it.
describe('a card of the window’s own, whose one option is a single key', () => {
  it('says each key once with what it does, its one row as the key and its words, and no select with one row', () => {
    const drawn = (q: Question): readonly string[] => trayOf(at(on({ question: q }), WIDE)).rows;
    const stopped = drawn({ questionId: 'stopped', text: 'Briefy was stopped — press S to start it again here', options: ['S'], consequences: { S: 'starts Briefy again here' } });
    expect(stopped.slice(-3)).toEqual([' ❯ 1. S starts Briefy again here', '', '   ↵ take · esc hide']);
    expect(drawn({ questionId: 'update', text: 'This window runs older code', options: ['R'] }).slice(-3)).toEqual([expect.stringMatching(/^ ❯ 1\. Reload this window {2,}R$/u), '', '   ↵ take · esc hide']);
    expect(drawn({ questionId: 'bare', text: 'A card that says nothing of its key', options: ['X'] }).slice(-3)).toEqual([' ❯ 1. X', '', '   ↵ take · esc hide']);
    // Two rows to walk: the arrows are offered again.
    expect(drawn({ questionId: 'two', text: 'Undo this?', options: ['y', 'n'] }).at(-1)).toBe('   ↵ take · ↑↓ select · esc hide');
  });
});

describe('a worker’s question — the same tray, `#62 asks` its first row, its words bold', () => {
  const f = (): FrameInput => on({ question: WORDS_CARD });
  const ROWS = {
    // One row, nothing to walk: no `↑↓ select` (walk 2, 2026-11-28).
    wide: frame(['', '   Before task #62 starts, 1 thing the repo and memory do not settle:', '   1. which store?', '', ' ❯ 1. Type your answer', '', '   ↵ send · esc hide']),
    narrow: frame(['', '   Before task #62 starts, 1 thing the repo and', '   memory do not settle:', '   1. which store?', '', ' ❯ 1. Type your answer', '', '   ↵ send · esc hide']),
  };

  it('at 120x40 and at 80x24: the question three in, the one words row on the bar, all quiet — its mark in the accent', () => {
    for (const [size, rows] of [[WIDE, ROWS.wide], [NARROW, ROWS.narrow]] as const) {
      const d = trayOf(at(f(), size));
      expect(d.title).toBe('◆ #62 asks');
      expect(d.rows).toEqual(rows);
    }
    const on = at(f(), WIDE);
    expect(cellOf(on, '#62 asks')).toMatchObject({ ink: 't1', paint: { bold: true } });
    expect(cellOf(on, '◆ ').ink).toBe('accent');
    // A one-sentence question is the bold sentence itself.
    const one = at({ ...f(), question: { ...WORDS_CARD, text: 'which store?', options: ['sqlite', 'postgres'] } }, WIDE);
    expect(cellOf(one, 'which store?')).toMatchObject({ ink: 't1', paint: { bold: true } });
  });

  it('wraps a `· ` item under its own words, never back under its bullet (the start card, 2026-10-14)', () => {
    const d = trayOf(at({ ...f(), question: { ...WORDS_CARD, text: 'Build a todo app\nDone when:\n· index.html lists, adds and removes todos and keeps them across a reload\nStart it?' } }, NARROW));
    const item = d.rows.findIndex((r) => r.startsWith('   · index.html'));
    expect(item).toBeGreaterThan(0);
    expect(d.rows[item + 1]).toMatch(/^ {5}\S/u);
  });

  it('wraps a long question at the indent and never cuts it', () => {
    const long = 'Before task #62 starts, 1 thing the repo and memory do not settle: which store holds the sessions — the sqlite file the tests already use, or the postgres the staging box runs?';
    const d = trayOf(at({ ...f(), question: { ...WORDS_CARD, text: `${long}\nwhich?` } }, NARROW));
    expect(d.rows.join(' ').replace(/\s+/gu, ' ')).toContain(long);
  });
});

describe('the plan — its card in the tray: its body between `╌╌╌` rules, numbered steps', () => {
  const f = (): FrameInput => on({ question: PLAN_CARD }, { screen: screenFromEvent(PLANNED_GOAL) });
  const plan = (w: number): string => `  ${'╌'.repeat(w - 4)}`;

  it('at 120x40: the title and its file on the first row, `1.` on every step with its path in the accent, then the answers and one legend', () => {
    const d = trayOf(at(f(), WIDE));
    expect(d.title).toMatch(/^◆ plan mode · g1 {2,}~\/\.briefy\/plans\/g1\.md$/u);
    expect(d.rows).toEqual(
      frame([
        '',
        plan(d.w - SIDES),
        '   move rate limiting behind one shared middleware',
        '',
        '   1. extract the limiter into src/limit.ts so both routes can reach it',
        '   2. add the middleware',
        '',
        // Each part of the estimate whole: what it was estimated from goes on under its column, never cut (walk 2).
        '   estimate  ██████░░░░░░░░░░░░░░  64k  ~10 min · ~$0.51',
        '             from 12 finished tasks in this repo',
        '   variance  a guide from past work here: running past it never stops the goal',
        plan(d.w - SIDES),
        '',
        '   Do you want to proceed?',
        ' ❯ 1. Yes, and use auto mode',
        '   2. Yes, manually approve edits',
        '   3. No, drop this plan',
        keyed('   4. Say what to change — it plans again', 'space', d.w),
        '',
        '   ↵ take · ↑↓ select · esc hide · e edit',
      ]),
    );
    const on = at(f(), WIDE);
    expect(cellOf(on, 'plan mode · g1')).toMatchObject({ ink: 't1', paint: { bold: true } });
    expect(cellOf(on, 'move rate limiting behind')).toMatchObject({ ink: 't1', paint: { bold: true } });
    expect(cellOf(on, 'src/limit.ts').ink).toBe('accent');
    expect(cellOf(on, '1. ').ink).toBe('t3');
    expect(cellOf(on, 'Do you want to proceed?').ink).toBe('t3');
    expect(cellOf(on, '╌'.repeat(d.w - SIDES - 4)).ink).toBe('t4');
    expect(cellOf(on, '╭──').ink).toBe('track');
  });

  it('at 80x24: the plan is windowed in the card, with the answers and the legend pinned under it', () => {
    const f80 = at(f(), NARROW);
    const d = trayOf(f80);
    expect(d.rows.slice(0, 3)).toEqual(frame(['', plan(d.w - SIDES), '   move rate limiting behind one shared']));
    expect(d.rows.slice(-7)).toEqual(frame(['   Do you want to proceed?', ' ❯ 1. Yes, and use auto mode', '   2. Yes, manually approve edits', '   3. No, drop this plan', keyed('   4. Say what to change — it plans again', 'space', d.w), '', '   ↵ take · ↑↓ select · esc hide · e edit']));
    // The bar is whole under it.
    expect(rowTexts(screenOf(f80))[d.line]?.slice(d.x, d.x + 2)).toBe(' ▸');
  });
});

describe('the picker — chips for the roles, `✔` in the green on the current, where each comes from in a quiet column', () => {
  const f = (): FrameInput => on({ fronts: frontList() }, { picking: true });

  it('at 120x40 and at 80x24: the roles as chips, how the rows are paid for once over them, the model and its tick', () => {
    // With no model on this machine listed, its one offer row closes the list (outside first-run test, 2026-12-11).
    const body = ['  briefy   worker   reviewer', '', ' your plans', ' ❯ 1. small ✔', '   2. big', '', ' on this machine · free', '   3. Ollama · get a model on this machine', ''];
    for (const size of [WIDE, NARROW]) {
      const dialog = boxOf(at(f(), size));
      const keys = [' ↵ choose · / search · pgup/pgdn page · tab role · esc close'];
      expect(dialog.edge).toBe(edge('model for briefy', dialog.w));
      expect(dialog.rows).toEqual(frame([...body, ...keys]));
    }
    const wide = at(f(), WIDE);
    // The chip, in the chips' own row: the cockpit's Briefy tab above says `briefy` too (task row 57).
    const chips = screenOf(wide).rows.find((r) => r.cells.some((cl) => cl.text.includes('worker')));
    expect(chips?.cells.find((cl) => cl.text.trim() === 'briefy')).toMatchObject({ ink: 'onaccent', surface: 'spot' });
    expect(cellOf(wide, 'worker').ink).toBe('t3');
    expect(cellOf(wide, 'small ✔').ink).toBe('ok');
    expect(cellOf(wide, 'big').ink).toBe('t2');
    expect(cellOf(wide, 'your plans').ink).toBe('t3');
  });

  it('wraps a description longer than its column under itself, never cutting it', () => {
    const fronts = frontList();
    const long = { ...fronts, fronts: fronts.fronts.map((x, i) => (i === 0 ? { ...x, quota: 'api' as const, priced: false } : x)) };
    const d = boxOf(at(on({ fronts: long }, { picking: true }), { columns: 60, rows: 24 }));
    expect(d.rows.join(' ').replace(/\s+/gu, ' ')).toContain('API keys');
    expect(d.rows.join(' ').replace(/\s+/gu, ' ')).toContain('price unknown');
  });
});

describe('`+`’s new-task dialog — the line you type into', () => {
  it.each(['clay', 'paper'] as const)('keeps conversation text out of the capsule footer in %s', (theme) => {
    for (const size of [NARROW, WIDE]) {
      const input = at(on({ fronts: frontList(), look: { theme, depth: 'truecolor' } }, { newTask: '' }), size);
      const modal = cockpitFrom(input).modals?.find((item) => item.id === 'newTask');
      if (modal === undefined) throw new Error('new-task capsule is missing');
      const canvas = canvasOf(size.columns, size.rows, 'none');
      for (let y = 0; y < size.rows; y += 1) canvas.put(0, y, [c('plain', 'conversation '.repeat(size.columns))], size.columns);
      const rect = drawModal(canvas, modal, { size: { cols: size.columns, rows: size.rows }, held: { x: 0, y: 1, w: size.columns, h: size.rows - 1 } });
      const footer = canvas.rowsOut()[rect.y + rect.h - 1]?.cells.map((cell) => cell.text).join('').slice(rect.x, rect.x + rect.w - 1);
      expect(footer?.trim()).toBe('small · ▸ you merge');
    }
  });

  // The capsule's bar (2026-10-13) goes on under itself as the box before it did (2026-09-25): its start, its end, the
  // caret and ↵ all in sight (the owner, 2026-10-13: "a long typed task is hidden").
  it('goes on under itself when it is longer than the bar', () => {
    const long = 'move the rate limiter behind one shared middleware so both routes reach it, then add a test for the retry path and one for the abort signal';
    const screen = rowTexts(screenOf(at(on({}, { newTask: long }), NARROW))).join('\n');
    expect(screen).toContain('Briefy ⌄  move the rate');
    // It wraps at spaces, as the composer does: one row ends on a whole word and the next goes on under it.
    expect(screen).toMatch(/retry path and one for the +│/u);
    expect(screen).toMatch(/ {2}abort signal +↵ │/u);
  });
});

describe('the settings — one opened dialog: six tabs as chips, every value on its row, one grid on every tab', () => {
  const f = (over: Partial<NonNullable<FrameInput['ui']['settings']>> = {}): FrameInput => on({}, { settings: { ...SETTINGS_OPEN, ...over } });
  const named = (x: FrameInput): string => folderName(x.repoPath === '' ? x.cwd : x.repoPath);

  it('at 120x40 and at 80x24: the folder in its edge, the tabs, the scope on each group, and the row\'s own legend', () => {
    for (const size of [WIDE, NARROW]) {
      const x = at(f(), size);
      const d = boxOf(x);
      expect(d.edge).toBe(edge(`Settings · ${named(x)} · changes save automatically`, d.w));
      expect(d.rows.slice(0, 3)).toEqual(['  Work   Rules   Models   Connections   Look   About', '', ` This project · ${named(x)}`]);
      // The shared name column fits the longest name and the • a value changed from its default wears after it.
      expect(d.rows[3]).toMatch(/^ ❯ Mode • {20}manual {3}auto-edits {3}full-auto {3}plan$/u);
      const own = boxOf(at(f({ row: 6 }), size));
      expect(own.rows.find((row) => row.includes('Your own work'))).toMatch(/^ ❯ Your own work {13}sandbox {3}default {3}no sandbox$/u);
      expect(own.rows.at(-1)).toBe(d.rows.at(-1));
      const budget = boxOf(at(f({ row: 10 }), size)).rows.find((row) => row.includes('Planned work budget'));
      expect(budget).toMatch(/^ ❯ Planned work budget {7}… +↵ change$/u);
      expect(budget?.indexOf('…')).toBe(d.rows[3]?.indexOf('manual'));
      expect(d.rows.at(-1)).toBe(' ←→ change · ? details · ↑↓ move · tab next tab · / search · esc close');
    }
    // At 80x24 the list is windowed round the bar; at 120x40 the whole tab stands, both groups.
    expect(boxOf(at(f(), WIDE)).rows).toContain(' All projects');
  });

  it('wears one look for "you are here": the open tab and the value on the bar are the accent\'s fill, a value in force elsewhere green', () => {
    expect(cellOf(at(f(), WIDE), ' Work ')).toMatchObject({ ink: 'onaccent', surface: 'spot' });
    expect(cellOf(at(f(), WIDE), ' auto-edits ')).toMatchObject({ ink: 'onaccent', surface: 'spot' });
    expect(cellOf(at(f({ row: 1 }), WIDE), ' auto-edits ')).toMatchObject({ ink: 'ok', paint: { bold: true } });
    expect(cellOf(at(f({ row: 1 }), WIDE), ' manual ').ink).toBe('t3');
  });

  it('keeps one size on every tab, so moving between them never moves the box', () => {
    const boxes = [0, 1, 2, 3, 4].map((tab) => boxOf(at(f({ tab }), WIDE)));
    expect(new Set(boxes.map((b) => `${String(b.x)},${String(b.y)},${String(b.w)},${String(b.h)}`)).size).toBe(1);
  });

  it('says under the list what the row the bar is on is for, and what the value in force means', () => {
    const rows = boxOf(at(f({ row: 2 }), WIDE)).rows;
    const rule = rows.findIndex((r) => r.includes('╌╌╌'));
    expect(rows.slice(rule + 1, rule + 4)).toEqual([' How deeply the models reason. Higher uses more tokens.', ' Reading what is set…', ' Default: own · applies to the next step and message']);
  });

  it('searches every tab, under the line it types into, the tab each row lives on said as its group', () => {
    const rows = boxOf(at(f({ search: 'rev' }), WIDE)).rows;
    expect(rows.slice(2, 5)).toEqual([' ⌕ rev', '', ' Work']);
    expect(rows).toContain(' Models');
    expect(rows.at(-1)).toBe(' ←→ change · ↑↓ move · esc clear the search');
  });
});

/** The rows the dock draws directly above the composer's own rows, read off the frame: from the dock's top
 *  border down to the row over the composer's air, cut to the dock's inner columns. */
const aboveComposer = (f: FrameInput, o: { readonly x: number; readonly w: number }): readonly string[] => {
  const rows = rowTexts(screenOf(f));
  const composer = rows.findIndex((r) => r.includes('❯ '));
  const dock = rows.findLastIndex((r, i) => i < composer && r.startsWith('┌', o.x - 2));
  expect(dock).toBeGreaterThan(0);
  return cut(rows, { from: dock + 1, to: composer - 1, x: o.x, w: o.w });
};

describe('the `/` menu — rows above the composer’s rule, a name column then the description, no title, no box', () => {
  const popup = { kind: 'menu' as const, index: 0, items: [{ label: '/model', hint: '', help: 'Show the chat model and the models tasks can use', insert: '/model' }, ...slashItems('/diff'), { label: '/status', hint: '', help: 'Show work, model, mode and cost', insert: '/status' }] };
  const f = (): FrameInput => on({ popup });

  it.each(['clay', 'paper'] as const)('keeps every palette role readable in a narrow dock in %s', (theme) => {
    const labels = ['Model · briefy', 'Model · worker', 'Model · reviewer'];
    const items = labels.map((label) => ({ label, hint: 'action', help: 'choose the model for this role', insert: '' }));
    const input = on({ look: { theme, depth: 'truecolor' }, popup: { kind: 'deck', index: 0, items } });
    for (const dock of [29, 54]) {
      const menu = modalsOf(input, { cols: dock === 29 ? 80 : 120, dock, menuRoom: 8 }).find((modal) => modal.id === 'menu');
      const rows = menu?.cells.map((cells) => cells.map((cell) => cell.text).join(''));
      expect(rows?.map((row) => row.trimStart().split(/\s{2,}/u)[0])).toEqual(['briefy', 'worker', 'reviewer']);
      expect(rows?.every((row) => row.includes('model ·'))).toBe(true);
      expect(rows?.some((row) => row.includes('action'))).toBe(false);
    }
  });

  it('at 120x40: `/name` padded to one column measured off the whole list, the row the bar is on all accent', () => {
    // The column is the widest line the menu could list — `/mode [manual|auto-edits|full-auto|plan]`, forty
    // cells — and two: it never jumps as typing narrows the list. A description longer than what is left is cut
    // to the row with `…` — one row a command (task row 62; it wrapped to a second row before).
    expect(aboveComposer(at(f(), WIDE), { x: X, w: WIDE_W }).slice(-4)).toEqual(
      frame([
        `  ${'/model'.padEnd(42)}Show the chat model and the models tasks can…`,
        `  ${'/diff <id>'.padEnd(42)}Show what a task changed on its branch`,
        `  ${'/status'.padEnd(42)}Show work, model, mode and cost`,
        ' ↵ open · ? full help · esc back',
      ]),
    );
    const on = at(f(), WIDE);
    expect(cellOf(on, '/model').ink).toBe('accent');
    expect(cellOf(on, '/diff').ink).toBe('t3');
    expect(rowTexts(screenOf(on)).some((r) => r.includes('↵ run'))).toBe(false);
  });

  it('at 80x24: the name column takes half the row at most, and a description is cut to the row with `…`', () => {
    expect(aboveComposer(at(f(), NARROW), { x: X, w: NARROW_W }).slice(-4)).toEqual(
      frame([
        `  ${'/model'.padEnd(25)}Show the chat model…`,
        `  ${'/diff <id>'.padEnd(25)}Show what a task…`,
        `  ${'/status'.padEnd(25)}Show work, model,…`,
        ' ↵ open · ? full help · esc back',
      ]),
    );
  });
});

/** Find the notice by its words, then read only its corner's columns, excluding the pane border. */
const noticeRows = (f: FrameInput, needle: string, n: number): readonly string[] => {
  const rows = rowTexts(screenOf(f));
  const y = rows.findIndex((r) => r.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = (rows[y] ?? '').indexOf(needle) - 1;
  return cut(rows, { from: y, to: y + n, x, w: f.size.columns - x - 1 });
};

describe('toasts — over content in their corner, with the news’s ink and no separator', () => {
  const outcomes = (n: number): FrameInput['extra']['outcomes'] => [{ text: 'review ready\nbeta · 3 files changed', undo: '', at: 0 }, { text: 'rejected: nothing to merge', undo: '', at: 0 }].slice(0, n);
  const f = (n: number): FrameInput => on({ extra: { ...wideFrame().extra, outcomes: outcomes(n) } });

  it('one toast at 120x40 and at 80x24', () => {
    expect(noticeRows(at(f(1), WIDE), '● review ready', 1)).toEqual([' ● review ready  beta · 3 files changed']);
    expect(noticeRows(at(f(1), NARROW), '● review ready', 1)).toEqual([' ● review ready  beta · 3 files changed']);
    const on = at(f(1), WIDE);
    expect(cellOf(on, '● ').ink).toBe('accent');
    expect(cellOf(on, 'review ready').ink).toBe('t2');
    expect(cellOf(on, 'beta · 3 files changed').ink).toBe('t3');
    // K3's tall settings box used to cover the title and leave only the notice's tail beside it.
    expect(rowTexts(cockpitScreen(COCKPIT_MODAL_DEMO)).join('\n')).toContain('● review ready  beta · 3 files changed');
  });

  it('two stack, oldest first: a toast as its row, a refusal as its glass card', () => {
    // The same refusal card, now held inside the content corner rather than spanning the dock.
    const rows = noticeRows(at(f(2), WIDE), '● review ready', 4);
    expect(rows[0]).toBe(' ● review ready  beta · 3 files changed');
    expect(rows[1]).toMatch(/^╭─+╮$/u);
    expect(rows[2]).toMatch(/^│  ✕  Nothing to merge +│$/u);
    expect(rows[3]).toMatch(/^╰─+╯$/u);
    const on = at(f(2), WIDE);
    // The refusal's own mark, on its own row: a worker pane wears `✕` too, quietly, as its close mark (`pane-close.ts`).
    const refusal = screenOf(on).rows.find((row) => row.cells.some((cl) => cl.text.includes('Nothing to merge')));
    expect(refusal?.cells.find((cl) => cl.text.includes('✕'))?.ink).toBe('fail');
    // The composer stays clear.
    expect(rowTexts(screenOf(on)).some((r) => /┌─+┐\s*$/u.test(r))).toBe(false);
    expect(rowTexts(screenOf(on)).some((r) => r.includes('❯ ') && r.includes('●'))).toBe(false);
  });
});

describe('a toast longer than its content corner', () => {
  // The owner, 2026-10-05: "truncated". It wraps to a second row, under its words, and is cut only past that.
  it('wraps to a second row at a word, never mid-token (§12)', () => {
    const base = wideFrame();
    const f: FrameInput = at({ ...base, extra: { ...base.extra, outcomes: [{ text: 'diff pane pinned open — ^A d again lets it follow the selection', undo: '', at: 0 }] } }, NARROW);
    const rows = noticeRows(f, '● diff pane pinned open', 2);
    expect(rows[0]).toBe(' ● diff pane pinned open — ^A d again lets it follow');
    expect(rows[1]).toBe('   the selection');
  });
});

// Task row 62, 2026-10-04: on the dry run, after `d`, a worker pane stood above the dock and `/` showed two
// commands, each description wrapped onto a second row — the menu was windowed to the dock's few conversation
// rows. One row a command, the description cut to it, and a menu the dock cannot hold rises over the pane.
describe('the `/` menu over a worker pane never shrinks to two items (task row 62)', () => {
  const DRIVE = { columns: 140, rows: 42 };
  const items = Array.from({ length: 20 }, (_, i) => ({ label: `/cmd${String(i)}`, hint: '', help: 'a description long enough that it wrapped onto a second row under the description column', insert: `/cmd${String(i)}` }));
  const f = (): FrameInput => at(on({ popup: { kind: 'menu', index: 0, items } }), DRIVE);
  const drawnRows = (): readonly string[] => rowTexts(screenOf(f()));

  it('draws one row per command and reserves the last capped row for help', () => {
    const rows = drawnRows();
    const first = rows.findIndex((r) => r.includes('/cmd0'));
    const menu = rows.slice(first, first + MENU_ROWS - 1);
    expect(menu.map((r) => /\/cmd(\d+)/u.exec(r)?.[1])).toEqual(Array.from({ length: MENU_ROWS - 1 }, (_, i) => String(i)));
    expect(menu.every((r) => r.includes('…'))).toBe(true);
    expect(rows[first + MENU_ROWS - 1]).toContain('↵ open · ? full help · esc back');
    const base = f();
    const notice = { ...base, extra: { ...base.extra, outcomes: [{ text: 'review ready', undo: '', at: 0 }] } };
    expect(rowTexts(screenOf(notice)).slice(first, first + MENU_ROWS - 1)).toEqual(menu);
  });

  it('stands on the rows above the dock when the dock has fewer than it needs, and a press reads the row drawn there', () => {
    const rows = drawnRows();
    const composer = rows.findIndex((r) => r.includes('❯ '));
    const dockTop = rows.findLastIndex((r, i) => i < composer && r.includes('┌'));
    const y = rows.findIndex((r) => r.includes('/cmd3'));
    expect(y).toBeLessThan(dockTop);
    const v = cockpitFrom(f());
    const hit = modalHit(v, { cols: DRIVE.columns, rows: DRIVE.rows }, (rows[y] ?? '').indexOf('/cmd3'), y);
    expect(hit?.id).toBe('menu');
    const index = hit?.hit.kind === 'row' ? hit.hit.index : -1;
    expect(v.modals?.at(-1)?.picks?.[index]).toBe(3);
  });
});

describe('the menu’s window', () => {
  const items = Array.from({ length: 25 }, (_, i) => ({ typed: `/cmd${String(i)}`, help: i % 2 === 0 ? 'one row of help' : 'a description long enough to wrap onto a second row under the column, every time' }));
  const window = (bar: number, shown: number): { readonly picks: readonly number[]; readonly rows: number } => {
    const drawn = menuRows(items, { bar, room: 60, widest: 10, shown });
    return { picks: [...new Set(drawn.picks)], rows: drawn.rows.length };
  };

  it('is one row a command, the bar always in it, never more rows than it was given', () => {
    for (const bar of [0, 10, 24]) {
      for (const shown of [4, 7, 12]) {
        const { picks, rows } = window(bar, shown);
        expect(rows).toBe(shown);
        expect(picks).toContain(bar);
        expect(picks).toHaveLength(rows);
      }
    }
  });

  // The developer drive, 2026-12-10: cut at any word, every row ended in `…`. A row now ends at a whole clause.
  it('cuts a description at its last whole clause that fits, and marks a cut only inside its first', () => {
    const row = (help: string): string => (menuRows([{ typed: '/x', help }], { bar: 0, room: 40, widest: 2, shown: 1, cut: 'clauses' }).rows[0] ?? []).map((cell) => cell.text).join('').slice(6);
    expect(row('what this does — and a long detail that cannot fit')).toBe('what this does');
    expect(row('your checkout: branch and status · a name moves it')).toBe('your checkout: branch and status');
    expect(row('one first clause far too long for the room it is given')).toMatch(/…$/u);
    expect(row('who tests: off (the default; checks gate) or on')).toBe('who tests');
    expect(row('a short one: (all of it fits')).toBe('a short one: (all of it fits');
  });

  it('a bar on the first item shows what follows it; a bar in the middle keeps neighbours on both sides', () => {
    expect(window(0, 7).picks).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const mid = window(10, 7).picks;
    expect(Math.min(...mid)).toBeLessThan(10);
    expect(Math.max(...mid)).toBeGreaterThan(10);
  });
});

describe('a press on a pinned row of a windowed dialog', () => {
  // The pinned rows are numbered on from the content's **whole** length, not from the window's: cut to six rows
  // of a nine-row plan, the answers were numbered from six, and a click on `2.` read the pick of another row —
  // or of none (found under load by `dialog-pointer.test.ts`, with the dock the shared home had been left at).
  it('reads the pick of the row that was drawn there, however far the content is windowed', () => {
    const tall = on({ question: PLAN_CARD, size: { columns: 160, rows: 25 } }, { screen: screenFromEvent(PLANNED_GOAL) });
    const f: FrameInput = { ...tall, ui: { ...tall.ui, cockpitAt: { ...tall.ui.cockpitAt, dock: 14 } } };
    const v = cockpitFrom(f);
    const size = { cols: 160, rows: 25 };
    const rows = rowTexts(screenOf(f));
    const y = rows.findIndex((r) => r.includes('2. Yes, manually approve edits'));
    const x = rows[y]?.indexOf('2. Yes') ?? 0;
    expect(y).toBeGreaterThan(0);
    // The plan is windowed here: fewer plan rows on screen than the dialog holds.
    const top = v.modals?.at(-1);
    expect(rows.some((r) => r.includes(THUMB))).toBe(true);
    const hit = modalHit(v, size, x, y);
    expect(hit?.hit.kind).toBe('row');
    const index = hit?.hit.kind === 'row' ? hit.hit.index : -1;
    expect(top?.picks?.[index]).toBe(1);
  });
});

describe('a dialog beside an open side pane — centred on the chat, not on the whole screen', () => {
  // The owner, 2026-11-12, the model picker at 162x50 with the board open: "looks a bit off when right pane is opened
  // make it adaptive". The screen's middle is not the chat's once a pane stands beside it.
  const size = { cols: 162, rows: 50 };
  const modalOf = (f: FrameInput, id: string): NonNullable<ReturnType<typeof cockpitFrom>['modals']>[number] => {
    const m = cockpitFrom(f).modals?.find((item) => item.id === id);
    if (m === undefined) throw new Error(`no ${id} dialog`);
    return m;
  };
  const drawn = (f: FrameInput, id: string, cols: number, side: { readonly diff?: boolean; readonly rail?: boolean }): { readonly rect: Rect; readonly work: Rect } => {
    const rects = layout(cols, size.rows, side);
    return { rect: drawModal(canvasOf(cols, size.rows, 'none'), modalOf(f, id), whereOf(rects, { cols, rows: size.rows }, null)), work: rects.work };
  };
  const picker = (): FrameInput => on({ fronts: frontList() }, { picking: true });
  const middleOf = (from: number, room: number, w: number): number => from + Math.floor((room - w) / 2);

  it('stands in the middle of the chat’s columns while the pane is open', () => {
    const { rect, work } = drawn(picker(), 'picker', size.cols, { diff: true });
    expect(rect.w).toBeLessThanOrEqual(work.w);
    expect(rect.x).toBe(middleOf(work.x, work.w, rect.w));
    expect(rect.x).not.toBe(middleOf(0, size.cols, rect.w));
  });

  it('keeps the screen’s middle with no pane open, and with the pane folded to its rail', () => {
    for (const side of [{}, { rail: true }]) {
      const { rect } = drawn(picker(), 'picker', size.cols, side);
      expect(rect.x).toBe(middleOf(0, size.cols, rect.w));
    }
  });

  // The first-time walk, 2026-11-28, at 156x49 beside the board: the welcome card, `/report` and the `/done` form were
  // laid out to the screen's hundred columns, wider than the chat's eighty, and stood over half the board with its cut
  // rows ("matching… 0m", "hes tags") showing to their right. Laid out to the chat's columns, each stands inside it.
  it.each([{ id: 'picker', ui: { picking: true } }, { id: 'settings', ui: { settings: SETTINGS_OPEN } }] as const)('lays $id out to the chat’s columns, inside the chat and clear of the pane', ({ id, ui }) => {
    const walk = { columns: 156, rows: 49 };
    const f = on({ size: walk, fronts: frontList() }, { ...ui, diffPin: 'on' });
    const v = cockpitFrom(f);
    const rects = layout(walk.columns, walk.rows, { ...v.geometry, diff: true });
    const rect = drawModal(canvasOf(walk.columns, walk.rows, 'none'), modalOf(f, id), whereOf(rects, { cols: walk.columns, rows: walk.rows }, null));
    expect(rect.x).toBeGreaterThanOrEqual(rects.work.x);
    expect(rect.x + rect.w).toBeLessThanOrEqual(rects.work.x + rects.work.w);
    expect(rect.x).toBe(middleOf(rects.work.x, rects.work.w, rect.w));
    expect(Math.max(...modalOf(f, id).cells.map((row) => row.reduce((n, cell) => n + cell.text.length, 0)))).toBeLessThanOrEqual(rect.w - 4);
  });

  it('keeps the screen’s columns where the chat is too narrow for a dialog’s rows', () => {
    const narrowChat = layout(WIDE.columns, size.rows, { diff: true });
    expect(dialogColsOf(narrowChat, WIDE.columns)).toBe(WIDE.columns);
    expect(dialogColsOf(layout(156, size.rows, { diff: true }), 156)).toBe(layout(156, size.rows, { diff: true }).work.w);
  });
});
