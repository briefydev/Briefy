// §7 — what a sidebar row's menu actually does, and what a reply must not do to the pane you are looking at.
//
// `its diff` was `/diff ` plus the task id, run as a **line**: the daemon answered with the whole change as
// text into the conversation, and that turn's `turn.started` then patched `selected: null` — so the selection
// was dropped, the contextual diff pane closed, and the focused pane flipped to a transcript full of raw git
// output. The owner's own screenshot: title `f2`, no diff pane, `blocked` still in the sidebar.
import { describe, expect, it, vi } from 'vitest';
import * as childProcess from 'node:child_process';
import * as store from '../memory/store.js';
import { routeLine } from './derive.js';
import { BOARD_MENU, drawRowMenu, endedMenu, rowMenuAct, rowMenuLabels, type RowMenuSheet } from './screens/row-menu.js';
import { DIFF_PANE, emptyCockpit, tabOf } from './cockpit-tree.js';
import type { LineContext } from './derive.js';
import { canvasOf } from './screens/canvas.js';
import { c, textOf, widthOf } from './paint/model.js';
import { gridOfScreen } from '../evals/shared/screens/capture.js';
import type { Look } from './caps.js';
import type { Rect } from './screens/layout.js';

vi.mock('node:child_process', { spy: true });
vi.mock('../memory/store.js', { spy: true });

const FROM = { repos: [{ repo: '/r/p-map', name: 'p-map' }], workers: [{ taskId: '58' }] };
const ON_WORKER = { kind: 'worker' as const, index: 0 };

const ctx = (over: Partial<LineContext> = {}): LineContext => ({
  question: null,
  attached: null,
  busy: false,
  fronts: null,
  selected: null,
  rows: [],
  answering: null,
  choice: 0,
  cardHidden: null,
  cockpit: emptyCockpit,
  diffPin: 'auto',
  ...over,
});

describe('a row menu item is an act, not always a line', () => {
  it('`diff` opens the worker, while the typed line opens the whole change', () => {
    expect(rowMenuAct(ON_WORKER, 1, FROM)).toEqual({ kind: 'open', taskId: '58' });
    const opened = routeLine('/diff 58', ctx());
    expect(opened.go).toBe('open');
    expect(tabOf(opened.opens?.cockpit ?? emptyCockpit).boardLocal?.changes?.whole).toBe(true);
  });

  // Task row 74: a stop cannot be undone, so it carries the box that asks first; a pause comes back with a resume.
  it('`pause` and `stop` are the calls the keys make, about that row — the stop asked first', () => {
    expect(rowMenuAct(ON_WORKER, 5, FROM)).toEqual({ kind: 'call', method: 'task.pause', taskId: '58' });
    expect(rowMenuAct(ON_WORKER, 6, FROM)).toEqual({ kind: 'call', method: 'task.kill', taskId: '58', asks: { kind: 'stop', taskId: '58' } });
  });

  // Task row 113 (the owner: "mostly to happen through modal"): the one that needs your words opens a box of its own,
  // where a half-written `/tell 58 ` was left in the composer.
  it('leaves the question as a line, and opens the box for words to tell it', () => {
    expect(rowMenuAct(ON_WORKER, 0, FROM)).toEqual({ kind: 'line', text: '/trace 58', finish: false, shown: '/trace 58' });
    expect(rowMenuAct(ON_WORKER, 2, FROM)).toEqual({ kind: 'form', form: 'tell', taskId: '58' });
    // `/trace` still goes to the daemon: it is a question about the row, and its answer is words.
    expect(routeLine('/trace 58', ctx()).go).toBe('turn');
  });

  // Row 20 (the owner, 2026-09-16): a finished row stays in the crew until the user removes it — this is the
  // removal, a call about that row, and it is the last item because it is the one that changes something.
  it('`remove from the crew` is the call that lets a finished row go, about that row', () => {
    expect(rowMenuAct(ON_WORKER, 7, FROM)).toEqual({ kind: 'call', method: 'task.remove', taskId: '58', asks: { kind: 'remove', taskId: '58' } });
  });

  // Task rows 66, 113: `rename it` opens the rename box on the row — its name, or one to take, for you to keep or change —
  // where it left a `/rename` line in the composer; a row the list has not answered for does nothing.
  it('`rename it` opens the rename box on that row, and does nothing on a row the list has not drawn', () => {
    expect(rowMenuAct(ON_WORKER, 3, FROM)).toEqual({ kind: 'form', form: 'rename', taskId: '58' });
    expect(rowMenuAct(ON_WORKER, 3, { ...FROM, workers: [] })).toBeNull();
    expect(rowMenuLabels(ON_WORKER, { room: false })).toContain('rename it');
  });

  // The owner, 2026-10-05: `stop` on a stopped row was `rejected: task #145 is already failed; nothing to stop`;
  // row 68: `tell` and `switch model and effort` were refused the same way. An ended worker's menu
  // offers only what works on it, says what it did, and its items still run what they say.
  it('offers an ended worker only what works on it: what it did, diff, rename, remove', () => {
    for (const room of [true, false]) expect(rowMenuLabels({ ...ON_WORKER, ended: true }, { room })).toEqual(['what it did', 'diff', 'rename it', 'remove from the crew']);
    expect(rowMenuAct({ ...ON_WORKER, ended: true }, 0, FROM)).toEqual({ kind: 'line', text: '/trace 58', finish: false, shown: '/trace 58' });
    expect(rowMenuAct({ ...ON_WORKER, ended: true }, 2, FROM)).toEqual({ kind: 'form', form: 'rename', taskId: '58' });
    expect(rowMenuAct({ ...ON_WORKER, ended: true }, 3, FROM)).toEqual({ kind: 'call', method: 'task.remove', taskId: '58', asks: { kind: 'remove', taskId: '58' } });
    expect(rowMenuLabels(ON_WORKER, { room: false })).toEqual(['what it is doing', 'diff', 'tell', 'rename it', 'switch model and effort', 'pause', 'stop', 'remove from the crew']);
    expect([endedMenu('failed'), endedMenu('running'), endedMenu(undefined)]).toEqual([{ ended: true }, {}, {}]);
  });

  // Task row 50: the switch is the client's own form on that row — the same one `s` opens.
  it('`switch model and effort` opens the switch form on that row', () => {
    expect(rowMenuAct(ON_WORKER, 4, FROM)).toEqual({ kind: 'form', form: 'switch', taskId: '58' });
  });

  it('answers nothing for a row the list has not named yet', () => {
    expect(rowMenuAct(ON_WORKER, 4, { ...FROM, workers: [] })).toBeNull();
  });

  // E7: the one item on a repo's menu that changes anything. It is the line and nothing more — the daemon raises
  // the card, so the menu asks rather than decides — and it is the daemon's line, never the client's switch.
  it('`remove from briefy` is the daemon\u2019s line about that row, with the row filled in', () => {
    // By its path — two rows may share a name — while the room echoes the plain words the item wore.
    expect(rowMenuAct({ kind: 'repo', index: 0 }, 3, FROM)).toEqual({ kind: 'line', text: '/repo remove /r/p-map', finish: false, shown: 'remove p-map from briefy' });
    expect(routeLine('/repo remove /r/p-map', ctx()).go).toBe('turn');
    // A repo row the list has not answered for yet names nothing, so the item does nothing at all.
    expect(rowMenuAct({ kind: 'repo', index: 0 }, 3, { ...FROM, repos: [] })).toBeNull();
  });
});

describe('/diff <id> opens the pane rather than asking for the change as text', () => {
  it('selects the worker and puts the keys on the diff pane', () => {
    const opens = routeLine('/diff 58', ctx()).opens ?? {};
    const cockpit = opens.cockpit;
    expect(opens.selected).toBe('58');
    expect(cockpit).toBeDefined();
    if (cockpit === undefined) return;
    expect(tabOf(cockpit).focused).toBe(DIFF_PANE);
    // The pane opens at that change's own summary, never wherever the last one was scrolled to.
    expect(tabOf(cockpit).panes[DIFF_PANE]?.back).toBe(0);
  });

  it('gives a pane pinned shut back to the selection, and leaves one pinned open alone', () => {
    const pinned = (pin: LineContext['diffPin']): unknown => routeLine('/diff 58', ctx({ diffPin: pin })).opens?.diffPin;
    expect(pinned('off')).toBe('auto');
    expect(pinned('on')).toBeUndefined();
    expect(pinned('auto')).toBeUndefined();
  });

  // Task row 66: a worker's name opens its diff as its number does, and so does the number with its `#`.
  it('opens the worker a name or a `#` number names', () => {
    const rows = [{ taskId: '58', name: 'eth-check' }];
    expect(routeLine('/diff ETH-check', ctx({ rows })).opens?.selected).toBe('58');
    expect(routeLine('/diff #58', ctx({ rows })).opens?.selected).toBe('58');
    expect(routeLine('/diff 61', ctx({ rows })).opens?.selected).toBe('61');
    // A word no worker goes by names no task: the line is a sentence for the chat, and no pane opens on it.
    expect(routeLine('/diff conflicts', ctx({ rows }))).toEqual({ go: 'turn', id: '' });
  });

  it('is a whole line about one task — `/diff` alone is still the daemon’s', () => {
    expect(routeLine('/diff', ctx()).go).toBe('turn');
    expect(routeLine('/diff 58 and more', ctx()).go).toBe('turn');
  });
});

const SHEET: RowMenuSheet = {
  menu: { kind: 'board', of: 'merge', key: '31' },
  caption: '#31 · ready · reviewed, no blockers',
  clickedRow: 1, at: 0, into: 'main',
};
const CLAY: Look = { theme: 'clay', depth: 'truecolor' };
const drawSheet = (v: RowMenuSheet = SHEET, look: Look = CLAY, pane: Rect = { x: 3, y: 2, w: 65, h: 20 }) => {
  const canvas = canvasOf(80, 24, 'none');
  for (let y = 0; y < canvas.rows; y += 1) canvas.put(0, y, [{ ...c('t2', '.'.repeat(canvas.cols)), live: { kind: 'blink', glyph: '.' } }]);
  const before = canvas.rowsOut();
  const drawing = drawRowMenu(canvas, pane, v, look);
  const rows = canvas.rowsOut();
  const grid = gridOfScreen({ id: 'row-menu', name: 'row menu', rows }, { cols: 80, rows: 24, look });
  const sheet = grid.slice(drawing.rect.y, drawing.rect.y + drawing.rect.h).map((r) => r.slice(drawing.rect.x, drawing.rect.x + drawing.rect.w));
  return { ...drawing, before, rows, grid, sheet };
};
const checkLabelInks = (drawn: ReturnType<typeof drawSheet>, at: number): void => {
  for (const [line, pick] of drawn.picks.entries()) {
    if (pick === null) continue;
    const label = drawn.rows[drawn.rect.y + line]?.cells.find((cell) => cell.surface?.startsWith('menu') === true && cell.text.trim() !== '');
    expect(label?.ink).toBe(pick === at ? 't1' : 't2');
    expect(label?.paint?.bold).toBe(pick === at);
  }
};

describe('the board-pane row-menu sheet', () => {
  it('anchors a borderless 40-column sheet below the row with six columns of clearance', () => {
    const drawn = drawSheet();
    expect(drawn.rect).toEqual({ x: 22, y: 4, w: 40, h: 13 });
    expect(drawn.picks).toEqual([null, null, null, 0, 2, 3, null, 1, 4, 5, null, 6, null]);
    expect(drawn.sheet.map((r) => r.map((cell) => cell.ch).join('').trim())).toEqual([
      '', '#31 · ready · reviewed, no blockers', '', 'merge it                             m',
      'land it on another branch', 'open a pull request', '', 'changes                              d',
      'open in editor                       o', 'copy branch name                     b', '', 'remove from the crew', '',
    ]);
    // Compare the actual canvas before/after outside the sheet, including the entire chat and all chrome.
    for (let y = 0; y < drawn.rows.length; y += 1) {
      const before = textOf(drawn.before[y] ?? { surface: 'none', cells: [] });
      const after = textOf(drawn.rows[y] ?? { surface: 'none', cells: [] });
      if (y < drawn.rect.y || y >= drawn.rect.y + drawn.rect.h) expect(after).toBe(before);
      else {
        expect(after.slice(0, drawn.rect.x)).toBe(before.slice(0, drawn.rect.x));
        expect(after.slice(drawn.rect.x + drawn.rect.w)).toBe(before.slice(drawn.rect.x + drawn.rect.w));
      }
    }
    expect(drawn.sheet.flat().some((cell) => /[│┃▏▕┌┐└┘]/u.test(cell.ch))).toBe(false);
    expect(drawn.sheet.flat().some((cell) => cell.live !== undefined)).toBe(false);
    expect(drawn.grid[0]?.[0]?.live?.moving).toEqual({ kind: 'blink', glyph: '.' });
  });

  for (const theme of ['clay', 'paper'] as const) {
    for (const width of [65, 34]) {
      for (const confirming of [false, true]) {
        it(`${theme}, ${String(width)} columns, ${confirming ? 'inline confirmation' : 'menu'} golden`, () => {
          const drawn = drawSheet({ ...SHEET, confirming }, { theme, depth: 'truecolor' }, { x: 3, y: 2, w: width, h: 20 });
          // Text and resolved paint from the real compositor, including the full selection gradient.
          expect(drawn.sheet.map((r) => [
            r.map((cell) => cell.ch).join(''),
            [...new Set(r.map((cell) => `${cell.fg}${cell.bold ? ' bold' : ''}`))].join(','),
            [...new Set(r.map((cell) => cell.bg))].join(','),
          ].join(' | '))).toMatchSnapshot();
          const selected = drawn.sheet[3] ?? [];
          const grounds = { clay: ['#454f42', '#3f4a3c', '#252530'], paper: ['#d6e8da', '#d5e7d9', '#fffdf9'] }[theme];
          expect(selected[0]?.bg).toBe(grounds[0]);
          expect(selected.at(-1)?.bg).toBe(grounds[1]);
          expect(drawn.sheet[0]?.[0]?.bg).toBe(grounds[2]);
          expect(selected.find((cell) => cell.ch === 'M' || cell.ch === 'm')?.bold).toBe(true);
          expect(drawn.rect.w).toBe(width === 65 ? 40 : 34);
        });
      }
    }
  }

  it('walks every existing item by its original index and keeps keys and ordinary titles quiet', () => {
    for (const at of BOARD_MENU.merge.keys()) {
      const drawn = drawSheet({ ...SHEET, at });
      const y = drawn.picks.indexOf(at);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(drawn.sheet[y]?.every((cell) => cell.bg !== '#252530')).toBe(true);
      expect(drawn.sheet.filter((_, i) => i !== y).flat().every((cell) => !cell.bold)).toBe(true);
      checkLabelInks(drawn, at);
    }
    const drawn = drawSheet({ ...SHEET, at: 1 });
    for (const [item, key] of [[0, 'm'], [1, 'd'], [4, 'o'], [5, 'b']] as const) {
      expect(drawn.sheet[drawn.picks.indexOf(item)]?.at(-2)).toMatchObject({ ch: key, bold: false });
    }
  });

  it('replaces only the merge line, preserving its position and the other actions', () => {
    const ordinary = drawSheet();
    const confirming = drawSheet({ ...SHEET, confirming: true });
    expect(confirming.picks).toEqual(ordinary.picks);
    expect(confirming.sheet[3]?.map((cell) => cell.ch).join('')).toBe(' Merge into main?        ⏎ yes · esc no ');
    expect(confirming.sheet.filter((_, i) => i !== 3)).toEqual(ordinary.sheet.filter((_, i) => i !== 3));
    for (const hold of [{ auto: true }, { blocked: true }]) {
      const menu = drawSheet({ ...SHEET, ...hold });
      expect(menu.sheet[3]?.map((cell) => cell.ch).join('')).toContain('merge anyway');
      const confirmed = drawSheet({ ...SHEET, ...hold, confirming: true });
      expect(confirmed.sheet[3]?.map((cell) => cell.ch).join('')).toContain('Merge into main anyway?');
    }
  });

  it('keeps joined Unicode intact and the confirmation hint right-aligned', () => {
    for (const theme of ['clay', 'paper'] as const) {
      for (const w of [65, 34]) {
        for (const glyph of ['👩‍💻', '👩🏽‍💻', 'e\u0301']) {
          const into = w === 65 ? `feature/${glyph}` : glyph;
          const caption = `#31 · ${glyph} · ready`;
          const drawn = drawSheet({ ...SHEET, caption, into, confirming: true }, { theme, depth: 'truecolor' }, { x: 3, y: 2, w, h: 20 });
          expect(drawn.sheet[1]?.map((cell) => cell.ch).join('').trim()).toBe(caption);
          const question = `Merge into ${into}?`;
          const hint = '⏎ yes · esc no';
          const line = drawn.sheet[3] ?? [];
          expect(line.map((cell) => cell.ch).join('')).toBe(` ${question}${' '.repeat(drawn.rect.w - 2 - widthOf(question) - widthOf(hint))}${hint} `);
          expect(line.slice(drawn.rect.w - 1 - widthOf(hint), -1).map((cell) => cell.ch).join('')).toBe(hint);
          expect(line.find((cell) => cell.ch === glyph)?.bold).toBe(true);
        }
      }
    }
  });

  it('shows an empty state and clamps a short pane without losing the walked item', () => {
    const empty = drawSheet({ ...SHEET, menu: null });
    expect(empty.sheet.map((r) => r.map((cell) => cell.ch).join('')).join('\n')).toContain('No actions available');
    expect(empty.picks).toEqual([null, null, null, null, null]);
    const tiny = drawSheet({ ...SHEET, menu: null, clickedRow: 0 }, CLAY, { x: 3, y: 2, w: 34, h: 1 });
    expect(tiny.sheet[0]?.map((cell) => cell.ch).join('')).toContain('No actions available');
    const short = drawSheet({ ...SHEET, at: 6, clickedRow: 3 }, CLAY, { x: 10, y: 10, w: 34, h: 4 });
    expect(short.rect).toEqual({ x: 10, y: 10, w: 34, h: 4 });
    expect(short.picks).toContain(6);
    expect(short.sheet.at(-1)?.map((cell) => cell.ch).join('')).toContain('remove from the crew');
  });

  it('refuses invalid input visibly before changing the canvas', () => {
    const canvas = canvasOf(80, 24, 'none');
    const before = canvas.rowsOut();
    const pane = { x: 3, y: 2, w: 65, h: 20 };
    for (const over of [{ at: -1 }, { at: 7 }, { clickedRow: 20 }, { clickedRow: NaN }, { caption: 'bad\nline' }, { into: '' }, { confirming: true, at: 1 }]) {
      expect(() => drawRowMenu(canvas, pane, { ...SHEET, ...over }, CLAY)).toThrow(/Row menu/u);
    }
    for (const field of ['caption', 'into'] as const) {
      for (let code = 0; code <= 0x9f; code += 1) {
        if (code > 0x1f && code < 0x7f) continue;
        expect(() => drawRowMenu(canvas, pane, { ...SHEET, [field]: `bad${String.fromCharCode(code)}text` }, CLAY)).toThrow('Row menu text must be single-line and its target nonempty');
      }
    }
    expect(() => drawRowMenu(canvas, { ...pane, x: 30 }, SHEET, CLAY)).toThrow('Row menu pane is outside the canvas');
    expect(canvas.rowsOut()).toEqual(before);
  });

  it('omits the sheen below truecolor and draws from held facts without external reads', () => {
    const processReads = ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork'] as const;
    const reads = [vi.spyOn(globalThis, 'fetch'), ...processReads.map((name) => vi.mocked(childProcess[name])), vi.mocked(store.taskRows), vi.mocked(store.openStore)];
    for (const read of reads) read.mockClear();
    try {
      drawSheet();
      for (const depth of ['256', '16', 'mono'] as const) {
        const drawn = drawSheet(SHEET, { theme: 'clay', depth });
        expect(new Set(drawn.sheet[3]?.map((cell) => cell.bg)).size).toBe(1);
        expect(drawn.sheet[3]?.map((cell) => cell.ch).join('')).toContain('merge it');
      }
      expect(reads.map((read) => read.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    } finally {
      for (const read of reads) read.mockRestore();
    }
  });
});
