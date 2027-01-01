// Task row 62, 2026-10-04: on the Briefy tab the strip above the composer said `● repo: repo` and `● now yours —
// one line, and it runs the same way on a real model` — the very words the conversation's last rows said just above
// it. `say.ts` writes every line to both, and the corner is right where the chat cannot show it: a folded dock, a
// line scrolled out of view. Where the dock shows those words already, the toast is the line said twice.
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame, withWorker } from '../../evals/frame-fixture.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { foldDock } from '../cockpit-tree.js';
import { c, row, type Cell } from '../paint/model.js';
import { faultCard } from './fault-card.js';
import type { FrameInput } from './frame.js';
import { counted, fittedStack, unsaid, quietShare } from './dock-above.js';
import { toastRows as drawn } from './dialog.js';
import { composerFit, composerRect } from './cockpit-dock.js';
import { composerShape } from './cockpit-strip.js';
import { layout } from './layout.js';

const SIZE = { columns: 120, rows: 40 };
const DOCK = 18;
const NOW_YOURS = 'now yours — one line, and it runs the same way on a real model';
/** Where the conversation wrapped that line: at a space, as the wrapper does. */
const WRAP = NOW_YOURS.indexOf(' ', 25);

/** A worker tab at 120x40, the dock tall enough to show the rows under three toasts, with these rows as the
 *  conversation's last and these lines said in the corner. */
const framed = (talk: readonly string[], said: readonly string[], fold = false): FrameInput => {
  const base = withWorker(wideFrame());
  const cockpit = fold ? foldDock(base.ui.cockpit) : base.ui.cockpit;
  return {
    ...base,
    size: SIZE,
    talk: talk.map((text) => row('base', [c('t3', text)])),
    extra: { ...base.extra, outcomes: said.map((text) => ({ text, undo: '', at: base.live.now })) },
    ui: { ...base.ui, cockpit, cockpitAt: { ...base.ui.cockpitAt, dock: DOCK } },
  };
};
const toastRows = (f: FrameInput): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(f))).filter((r) => r.includes('● '));

describe('a toast the dock’s conversation already shows is not said twice (task row 62)', () => {
  it.each([
    { name: 'room', held: true, vendor: true, collapsed: true },
    { name: 'room before its first screen', held: true, vendor: false, collapsed: true },
    { name: 'worker PTY with folded chat', held: false, vendor: true, collapsed: true },
    { name: 'worker PTY with open chat', held: false, vendor: true, collapsed: false },
  ].flatMap((mode) => [80, 120].flatMap((cols) => (['info', 'hint', 'fail'] as const).map((note) => ({ ...mode, cols, note })))))('keeps every terminal cell and composer still for a $note notice on a $name at $cols columns', ({ held, vendor, collapsed, cols, note }) => {
    const f = framed(held ? ['review ready'] : [], []);
    // A room whose keys you hold has no dial on its bar (`status.ts statusOf`, `held`): its CLI keeps its own modes, and
    // the dial's `shift+tab` (the design, 2026-10-22) is that CLI's key there.
    const { subject, ctx, model, spend, hint } = f.status;
    const roomStatus = { subject, ctx, model, spend, hint };
    const base = cockpitFrom(held ? { ...f, status: roomStatus } : f);
    if (base.dock === undefined) throw new Error('fixture needs a dock');
    const v = {
      ...base, cols, rows: 24,
      geometry: { ...base.geometry, dock: held ? 1 : DOCK },
      dock: { ...base.dock, held, collapsed },
      panes: base.panes.map((p) => ({ ...p, vendor, lines: Array.from({ length: 24 }, (_, i) => [c('ok', `terminal row ${String(i)} ${'X'.repeat(cols)}`)]), ...(held ? { caret: { row: 0, col: 0 } } : {}) })),
    };
    const before = cockpitScreen(v);
    const entry = { text: '#110 — ctrl+q talks to Briefy, it keeps running · /done checks it' };
    const after = cockpitScreen({ ...v, toasts: [{ text: 'review ready', note }, entry] });
    const rect = layout(cols, 24, { ...v.geometry, diff: v.diff !== undefined }).dock;
    const bar = composerShape(v.dock.strip, composerRect(v.dock, rect), composerFit(v.dock, rect)).bar;
    const shown = rowTexts(after);
    expect(shown[bar]).toContain('review ready');
    expect(shown[bar]?.slice(rect.x, rect.x + rect.w)).not.toMatch(/[●✕▐▌]/u);
    for (const [i, r] of after.rows.entries()) if (i !== bar) expect(r, `row ${String(i)}`).toEqual(before.rows[i]);
    expect(after.caret).toEqual(before.caret);
    expect(after.composerRow).toEqual(before.composerRow);
    if (held) expect(shown.join('\n')).not.toMatch(/❯|ctrl\+q|shift\+tab/u);
    expect(cockpitScreen({ ...v, toasts: [entry] })).toEqual(before);
    expect(cockpitScreen({ ...v, toasts: [] })).toEqual(before);
  });

  it('drops a toast whose words end a row the dock shows, wrapped or not, and keeps the one it does not show', () => {
    const f = framed(['  repo: repo', `7/7  ${NOW_YOURS.slice(0, WRAP)}`, `     ${NOW_YOURS.slice(WRAP + 1)}`], ['repo: repo', NOW_YOURS, 'review ready']);
    const rows = toastRows(f);
    expect(rows.some((r) => r.includes('● repo: repo'))).toBe(false);
    expect(rows.some((r) => r.includes('● now yours'))).toBe(false);
    expect(rows.some((r) => r.includes('● review ready'))).toBe(true);
  });

  it('keeps every toast where the chat is folded away, and the rule goes with the last toast dropped', () => {
    expect(toastRows(framed(['  repo: repo'], ['repo: repo'], true)).some((r) => r.includes('● repo: repo'))).toBe(true);
    const shown = rowTexts(cockpitScreen(cockpitFrom(framed(['  repo: repo'], ['repo: repo']))));
    expect(shown.some((r) => r.includes('▔▔▔▔'))).toBe(false);
  });

  it('keeps a toast whose words are only part of a row: `copied` is not `the file was copied to x`', () => {
    expect(toastRows(framed(['the file was copied to x'], ['copied'])).some((r) => r.includes('● copied'))).toBe(true);
  });

  // The third walk, on the Briefy tab: `3. Not now    ● task #20 is between legs — your message is queued for its next leg`.
  it('stands above an open offer’s rows, never over a choice', () => {
    const base = wideFrame();
    const choices = ['Resume #20?', '1. Resume', '2. Diff', '3. Not now'];
    const f: FrameInput = { ...base, size: SIZE, talk: [...['earlier', 'words'].map((text) => row('base', [c('t3', text)])), ...choices.map((text) => ({ ...row('base', [c('t3', text)]), choice: true as const }))], extra: { ...base.extra, outcomes: [{ text: 'task #20 is between legs — your message is queued for its next leg', undo: '', at: base.live.now }] }, ui: { ...base.ui, cockpit: { ...base.ui.cockpit, front: true } } };
    const shown = rowTexts(cockpitScreen(cockpitFrom(f)));
    const toast = shown.findIndex((r) => r.includes('● task #20'));
    expect(toast).toBeGreaterThanOrEqual(0);
    for (const choice of choices) expect(toast).toBeLessThan(shown.findIndex((r) => r.includes(choice)));
    expect(shown.filter((r) => choices.some((choice) => r.includes(choice))).join('\n')).not.toContain('●');
  });
});

// One refusal pressed three times is one toast counted; a refusal wears `✕` rather than `rejected:`; a long one wraps
// to a second row. A failure in the corner goes when the conversation shows its card — read whole, never
// by a title many failures share, and never while scrolled back, where an older card in the same words is not this one.
describe('a failure the conversation already shows', () => {
  const card = (message: string): readonly (readonly Cell[])[] => faultCard(message, 80);
  const BUG = 'handler threw: boom';
  it('goes from the corner while the conversation at its end shows its card', () => {
    expect(unsaid([{ text: `rejected: ${BUG}`, note: 'fail' }], card(BUG))).toEqual([]);
  });
  it('stays while the conversation is scrolled back', () => {
    expect(unsaid([{ text: BUG, note: 'fail' }], card(BUG), { atEnd: false })).toHaveLength(1);
  });
  it('stays when only its title is shown, by another failure', () => {
    expect(unsaid([{ text: BUG, note: 'fail' }], card('client threw: boom'))).toHaveLength(1);
    expect(unsaid([{ text: 'The operation timed out.', note: 'fail' }], card('#3 failed · The operation timed out.'))).toHaveLength(1);
  });
});

describe('a toast, said well', () => {
  it('counts the same words said again as one, in the newest place', () => {
    const said = [{ text: 'a' }, { text: 'b' }, { text: 'a' }, { text: 'a' }];
    expect(counted(said)).toEqual([{ text: 'b' }, { text: 'a', times: 3 }]);
  });

  it('draws a refusal as its glass card, ✕ in place of `rejected:`, the count after its words', () => {
    const rows = fittedStack([{ text: 'rejected: #145 is already failed', note: 'fail', times: 3 }], 60, 20).map((r) => r.map((cell) => cell.text).join(''));
    // The corner's card is the conversation's: the pane's width but a 2-column margin, no shadow past its rim.
    expect(rows[1]).toBe(`│  ✕  #145 is already failed  ×3${' '.repeat(25)}│`);
  });

  it('drops whole toasts from the top of the stack, and counts those that wait and where they are said', () => {
    const text = (rows: readonly (readonly { readonly text: string }[])[]): readonly string[] => rows.map((r) => r.map((cell) => cell.text).join('').trimEnd());
    const four = ['one', 'two', 'three', 'four'].map((t) => ({ text: t, note: 'info' as const }));
    const rows = text(fittedStack(four, 40, 10));
    expect(rows[0]).toBe('+1 more · in the chat');
    expect(rows.join('\n')).not.toContain('one');
    expect(rows.join('\n')).toContain('four');
    // A failure is never cut, and never only counted: too tall for the corner whole, it stands on its one line.
    const failed = { text: 'rejected: #145 is already failed', note: 'fail' as const };
    expect(text(fittedStack([failed], 40, 2))).toEqual(['✕ #145 is already failed']);
    expect(text(fittedStack([...four, failed], 40, 3))).toEqual(['+4 more · in the chat', '✕ #145 is already failed']);
    // In a corner of one row the failure stands, the count beside it where it fits and gone where it does not.
    expect(text(fittedStack([...four, failed], 60, 1))).toEqual(['✕ #145 is already failed · +4 more · in the chat']);
    expect(text(fittedStack([...four, failed], 30, 1))).toEqual(['✕ #145 is already failed']);
    // Its line cut says so.
    expect(text(fittedStack([failed], 14, 1))).toEqual(['✕ #145 is…']);
    expect(fittedStack([failed], 40, 2)[0]?.[0]?.ink).toBe('fail');
    // A key's hint is said only in the corner: the count does not send the reader to the chat for it.
    expect(text(fittedStack([{ text: 'a hint', note: 'hint' }, ...four], 40, 10))[0]).toBe('+2 more');
  });

  it('wraps a long one to a second row, and cuts only past that', () => {
    const text = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen';
    const rows = drawn({ text }, 24).map((r) => r.map((cell) => cell.text).join('').trimEnd());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe(' ● one two three four');
    expect(rows[1]?.startsWith('   five six')).toBe(true);
  });
});

describe('a notice sharing the status bar’s row', () => {
  const ASKS = { text: '#110 asks for permission', short: '#110 asks' }, WAY_OUT = [16, 6];
  it.each([
    ['all its words beside the whole hint', 42, 24, 26],
    ['fewer words before the hint loses any', 41, 23, 11],
    ['fewer words beside the whole hint', 27, 9, 11],
    ['fewer words beside the hint’s own fewer', 17, 9, 11],
    ['nothing where not even they fit', 12, 4, 0],
  ])('has %s', (_what, field, room, takes) => {
    expect(quietShare([ASKS], field, WAY_OUT)).toEqual({ room, takes });
  });

  it('has the whole row where nothing on the bar holds its place', () => {
    expect(quietShare([ASKS], 24, [])).toEqual({ room: 24, takes: 26 });
  });
});
