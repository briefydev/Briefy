import { describe, expect, it, vi } from 'vitest';
import { UI } from '../../core/budgets.js';
import { weighed } from '../../harness/speed-fixture.js';
import { cockpitScreen } from './cockpit.js';
import { COCKPIT_DEMO } from './cockpit-demo.js';
import { c } from '../paint/model.js';
import { cellAt, compose, type Grid } from '../../engine/grid.js';
import { emit } from '../../engine/emit.js';
import { createTerminal } from '../../core/vt.js';
import { interpret } from '../../core/vt-fixture.js';
import { paintOf, paintRow, surfaceBackground } from '../paint/paint.js';
import { COCKPIT_COLUMNS } from './cockpit.js';
import { layout } from './layout.js';
import type { Painted } from './frame.js';
import { MODE_DEMO, popupScreen } from './popup.js';
import { stand } from '../../engine/loop-fixture.js';
import { createSay } from '../../engine/say.js';
import { prefixCommands } from '../keymap-cockpit.js';
import { TEST_CAPS, withWorker, wideFrame } from '../../evals/frame-fixture.js';
import { planFrame } from './frame.js';
import { THEMES } from '../../core/theme.js';
import { renderGrid } from '../../engine/grid.js';
import { cockpitFrom } from './cockpit-live.js';

/** The cockpit with the diff pane open, under a stream of `n` lines. */
const streaming = (n: number): Parameters<typeof cockpitScreen>[0] => {
  const lines = Array.from({ length: n }, (_, i) => [c('plain', `line ${String(i)} the quick brown fox jumps over the lazy dog`)]);
  return { ...COCKPIT_DEMO, panes: COCKPIT_DEMO.panes.map((p) => (p.id === 'live' ? { ...p, lines } : p)) };
};

describe('the cockpit’s frame', () => {
  it('reflows the same chat on resize, keeps draft paints cached, and emits intact frames with motion on', () => {
    vi.useFakeTimers();
    try {
      const size = { cols: 80, rows: 40 };
      const { s, term, painter } = stand({ size, caps: { ...TEST_CAPS, depth: 'truecolor' } });
      s.patch({ motion: true, diffPin: 'off', cockpit: { ...s.state().ui.cockpit, front: true } });
      const title = 'Repair retry and recovery';
      s.event({ type: 'goal.planning', goalId: 'g165', line: title, step: '', seq: 0, at: 0 });
      const reason = 'goal g165 failed — FAIL src/harness/front-wake.test.ts > names a waiting goal · AssertionError: expected the full goal name';
      s.event({ type: 'turn.started', kind: 'event', turnId: 'resize', input: `event: ${reason}`, seq: 1, at: 0 });
      s.event({ type: 'turn.delta', turnId: 'resize', text: reason, seq: 2, at: 0 });
      s.event({ type: 'turn.done', turnId: 'resize', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0, seq: 3, at: 0 });
      const command = 'printf the complete retry and recovery behavior in every client including the final sentinel';
      s.event({ type: 'turn.started', kind: 'chat', turnId: 'call-resize', input: 'Run the regression checks', seq: 4, at: 0 });
      s.event({ type: 'tool.called', turnId: 'call-resize', callId: 'c1', name: 'shell', input: { command }, seq: 5, at: 0 });
      const terminal = createTerminal(size);
      const off = term.onWrite((bytes) => { terminal.write(bytes); });
      const counts: number[] = [];
      for (const cols of [80, 120, 200, 80]) {
        const next = { cols, rows: 40 };
        term.grow(next);
        terminal.resize(next);
        s.set({ size: next });
        painter.resized();
        painter.paintNow();
        const frame = s.frame();
        counts.push(frame.talk.length);
        expect(renderGrid(terminal.grid())).toEqual(painter.frame());
        expect(frame.talk.map((r) => r.cells.map((c) => c.text).join('').trim()).join(' ')).toContain(reason.replace('goal g165', title));
        expect(frame.talk.map((r) => r.cells.map((c) => c.text).join('').trim()).join(' ')).toContain('Running printf ▸');
        s.updateEditor((e) => ({ ...e, text: 'a', cursor: 1 }));
        expect(s.frame().talk).toBe(frame.talk);
      }
      expect(counts[0]).toBeGreaterThan(counts[1] ?? Infinity);
      expect(counts[1]).toBeGreaterThan(counts[2] ?? Infinity);
      expect(counts[3]).toBe(counts[0]);
      off();
    } finally { vi.useRealTimers(); }
  });

  it.each(THEMES.flatMap((theme) => [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }].map((size) => ({ theme, size }))))('keeps borders, chat and composer still when ^A d hints, then restores every cell ($theme $size.cols)', ({ theme, size }) => {
    vi.useFakeTimers();
    try {
      const { s, painter } = stand({ size, caps: { ...TEST_CAPS, depth: 'truecolor', theme } });
      const f = withWorker(wideFrame());
      s.patch({ ...f.ui, motion: false, cockpit: { ...f.ui.cockpit, dockCollapsed: false }, selected: '60', diffPin: 'auto', cockpitAt: { ...f.ui.cockpitAt, dock: 10 } });
      s.dispatch({ type: 'local.note', text: 'the conversation stays where you left it' });
      const say = createSay(s, painter);
      const commands = prefixCommands({ input: 'd', ctrl: false }, { ui: s.state().ui, columns: size.cols, screenRows: size.rows, dock: 10 });
      // Closing the pane intentionally widens the work area. Compare its notice-free frame with the
      // same action's feedback, so the hint cannot hide a layout change behind that intended resize.
      for (const command of commands) if (command.type === 'patch') s.patch(command.patch);
      const grid = () => compose(planFrame(s.frame()), { ...size, ground: '' });
      const before = grid();
      const chat = s.state().screen;
      for (const command of commands) if (command.type === 'say') say(command.text, '', command);
      const after = grid();
      const rows = renderGrid(after);
      const at = rows.findIndex((line) => line.includes('diff pane pinned closed'));
      expect(at).toBeGreaterThan(0);
      expect(rows[at]).not.toMatch(/[●✕▔]/u);
      expect(s.state().screen).toEqual(chat);
      const v = s.frame();
      const work = layout(size.cols, size.rows, { ...cockpitFrom(v).geometry, diff: false }).work;
      const hintTop = work.y + work.h - 3;
      const hintLeft = Math.max(work.x + 1, work.x + work.w - 65);
      for (const [i, cell] of after.cells.entries()) {
        const y = Math.floor(i / size.cols);
        const x = i % size.cols;
        if (y >= hintTop && y < work.y + work.h - 1 && x >= hintLeft && x < work.x + work.w - 1) continue;
        expect(cell, `${theme} ${String(size.cols)}x${String(size.rows)} at ${String(x)},${String(y)}`).toEqual(cellAt(before, y, x));
      }
      const hint = after.cells.filter((cell, i) => cell.ch !== ' ' && cell.ch !== before.cells[i]?.ch);
      expect(hint.length).toBeGreaterThan(0);
      expect(new Set(hint.map((cell) => cell.fg))).toEqual(new Set([paintOf({ depth: 'truecolor', theme }, 't3').color]));
      const written = emit({ prev: before, next: after, cursor: null, was: null, sync: false, depth: 'truecolor' });
      expect(interpret(written, size, before).cells).toEqual(after.cells);
      vi.advanceTimersByTime(UI.toastMs);
      const faded = grid();
      expect(faded.cells).toEqual(before.cells);
      const erased = emit({ prev: after, next: faded, cursor: null, was: null, sync: false, depth: 'truecolor' });
      expect(interpret(erased, size, after).cells).toEqual(before.cells);
      painter.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // **Weighed in reads, never timed** (the owner's rule 3, 2026-10-18): a frame here took one to three milliseconds,
  // and one descheduled render of 160 ms on a busy machine read as a slow frame (1.46, §25.77). Each streamed line
  // costs the frame a fixed share, so a fourfold stream weighs under four frames; a frame that rescans the stream
  // per line weighs sixteen.
  it('draws a full frame with the diff pane open at a fixed cost a streamed line, under a stream of 1000 lines', () => {
    const [stream, fourfold] = [streaming(UI.streamLines), streaming(4 * UI.streamLines)];
    // Under five frames, not four (2026-10-23): a string's width is known once measured (`core/width.ts`), so the
    // frame's own fixed share went, and a frame that is all streamed lines weighs 4.01 of them at four times the
    // stream (963,755 and 3,864,809 reads). Linear is four; a frame that rescans the stream per line is sixteen.
    expect(weighed(() => cockpitScreen(fourfold))).toBeLessThan(LINEAR_BOUND * weighed(() => cockpitScreen(stream)));
  });
});

const LOOK = { depth: 'truecolor', theme: 'clay' } as const;
/** Four times the stream weighs about four frames when each line costs a fixed share; one per-line rescan makes it sixteen. */
const LINEAR_BOUND = 5;

/** The cockpit's frame, composed the way the client composes it. */
const gridOf = (v: Parameters<typeof cockpitScreen>[0]): Grid => {
  const plan: readonly Painted[] = cockpitScreen(v).rows.map((r) => {
    const bg = surfaceBackground(r.surface, LOOK);
    return { line: paintRow(r, LOOK), hit: null, row: r, bleed: true as const, ...(bg === null ? {} : { bg }) };
  });
  return compose(plan, { cols: COCKPIT_COLUMNS, rows: plan.length, ground: '#11111d' });
};

describe('a spinner tick in the cockpit’s sidebar', () => {
  /** A worker turning through the symbols style is the only thing that moves on an otherwise still sidebar —
   *  which is the point: one glyph changes, and the write must be that glyph and nothing else. */
  const ticking = (style: 'dots' | 'symbols'): Parameters<typeof cockpitScreen>[0] => ({
    ...COCKPIT_DEMO,
    sidebar: { ...COCKPIT_DEMO.sidebar, style },
  });

  it('writes only the cells it changed, not the frame', () => {
    const before = gridOf(ticking('dots'));
    const after = gridOf(ticking('symbols'));
    const full = emit({ prev: null, next: after, cursor: null, was: null, sync: false, depth: 'truecolor' });
    const tick = emit({ prev: before, next: after, cursor: null, was: null, sync: false, depth: 'truecolor' });
    expect(tick.length).toBeLessThan(full.length / 20);
    // and a terminal fed only that write ends up at exactly the frame we meant
    expect(interpret(tick, after, before).cells).toEqual(after.cells);
  });

  it('writes nothing at all when the tick changes nothing', () => {
    const still = gridOf(ticking('dots'));
    expect(emit({ prev: still, next: still, cursor: null, was: null, sync: false, depth: 'truecolor' })).toBe('');
  });
});

describe('the accent on a 120×40 frame (the terracotta bar, 2026-09-17)', () => {
  const TERRACOTTA = '#d97757';
  const VERDIGRIS = '#3fcdb0';
  const SIDEBAR_COLS = layout(COCKPIT_COLUMNS, 40, COCKPIT_DEMO.geometry).sidebar.w;
  const grid = (): Grid => gridOf(COCKPIT_DEMO);
  const cells = (g: Grid): readonly { readonly r: number; readonly c: number; readonly ch: string; readonly fg: string; readonly bg: string }[] =>
    Array.from({ length: g.rows }, (_, r) => Array.from({ length: g.cols }, (_, c) => ({ r, c, ...cellAt(g, r, c) }))).flat();
  /** The text of one row, so a cell can be found by the word it is part of. */
  const rowText = (g: Grid, r: number): string => Array.from({ length: g.cols }, (_, c) => cellAt(g, r, c).ch).join('');

  // The tab with the keys was a chip filled with the accent, dark on it, until 2026-11-28. The strip is the screen's top
  // row, and a terminal that carries its edge cells' ground into the window's padding made every chip taller
  // (`cockpit-tabs.ts`): the tab is the accent's ink now, and no cell of the top row is filled.
  it('inks the tab with the keys, rules the focused pane, marks + new, and fills nothing on the top row', () => {
    const g = grid();
    const all = cells(g);
    const top = all.filter((x) => x.r === 0);
    const at = rowText(g, 0).indexOf('#16');
    expect(at).toBeGreaterThanOrEqual(SIDEBAR_COLS);
    expect(top.slice(at, at + '#16'.length).map((x) => x.fg)).toEqual([TERRACOTTA, TERRACOTTA, TERRACOTTA]);
    expect(top.filter((x) => x.bg !== top[0]?.bg).map((x) => x.ch)).toEqual([]);
    expect(all.some((x) => x.bg !== top[0]?.bg)).toBe(true);
    const rule = all.find((x) => x.ch === '┌' && x.fg === TERRACOTTA) ?? { r: -1, c: -1 };
    expect(rule.r).toBeGreaterThanOrEqual(0);
    // the focused pane's title sits on that same rule, in the same ink: the cells after `┌` up to the first `─`
    const title = all.filter((x) => x.r === rule.r && x.c > rule.c).slice(0, rowText(g, rule.r).indexOf('─') - rule.c - 1);
    expect(title.map((x) => x.ch).join('')).toContain('alpha');
    expect(title.every((x) => x.fg === TERRACOTTA)).toBe(true);
    const plus = all.find((x) => x.ch === '+' && rowText(g, x.r).includes('+ new'));
    expect(plus?.fg).toBe(TERRACOTTA);
  });

  it('keeps the old verdigris off every ground and off everything right of the sidebar', () => {
    // It is the done hue now (T17), so it may ink a crew mark and the word beside it — and nothing else.
    const all = cells(grid());
    expect(all.filter((x) => x.bg === VERDIGRIS)).toEqual([]);
    expect(all.filter((x) => x.fg === VERDIGRIS && x.c >= SIDEBAR_COLS)).toEqual([]);
  });

  it('inks the crew in herdr’s state hues — working yellow, blocked red, idle green, done teal — and the accent on none (T17)', () => {
    const g = grid();
    const all = cells(g);
    const hue = (ink: 'busy' | 'fail' | 'ok' | 'teal'): string => paintOf(LOOK, ink).color;
    // A crew row: `● alpha · 1     working │` — the tab after the dot, then the state word at the right.
    const sidebar = (r: number): string => rowText(g, r).slice(0, SIDEBAR_COLS);
    const rowOf = (word: string): number => Array.from({ length: g.rows }, (_, r) => r).find((r) => new RegExp(` · \\d+ +${word} `, 'u').test(sidebar(r))) ?? -1;
    const markOf = (r: number): string => all.find((x) => x.r === r && (x.ch === '●' || x.ch === '○'))?.fg ?? '';
    const wordOf = (r: number, word: string): string => all.find((x) => x.r === r && x.c === rowText(g, r).indexOf(word))?.fg ?? '';
    const crew = [['working', 'busy'], ['asks you', 'fail'], ['idle', 'ok'], ['done', 'teal']] as const;
    for (const [word, ink] of crew) {
      const r = rowOf(word);
      expect(r, word).toBeGreaterThanOrEqual(0);
      expect(markOf(r), word).toBe(hue(ink));
      // The word wears the mark's hue, except idle, whose word is the quiet step (§B9).
      if (word !== 'idle') expect(wordOf(r, word), word).toBe(hue(ink));
    }
    const marks = all.filter((x) => x.c < SIDEBAR_COLS && (x.ch === '●' || x.ch === '○'));
    expect(marks.length).toBeGreaterThanOrEqual(crew.length);
    expect(marks.some((x) => x.fg === TERRACOTTA)).toBe(false);
    expect(new Set([hue('busy'), hue('fail'), hue('ok'), hue('teal')]).size).toBe(crew.length);
  });

  it('marks the dial in the same accent on the mode popup', () => {
    const marks = popupScreen(MODE_DEMO).rows.flatMap((r) => paintRow(r, LOOK)).filter((s) => s.text === '⏵⏵');
    expect(marks.length).toBeGreaterThan(0);
    expect(new Set(marks.map((s) => s.color))).toEqual(new Set([TERRACOTTA]));
  });
});
