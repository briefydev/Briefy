// The floor's hit test and the two row kinds the cockpit's panes add (slice #2): a call and a file are the
// panes' own targets and never the floor's, and a shift-modified report is the terminal's own selection.
import { describe, expect, it } from 'vitest';
import { hitTest, parseMouse } from './mouse.js';
import { boardRow } from '../evals/board-fixture.js';
import { frameInput, FRAME_ROWS } from '../evals/frame-fixture.js';
import { GUTTER } from '../engine/grid.js';
import { planFrame } from './screens/frame.js';
import { restoreTree } from './tree.js';

const ESC = String.fromCharCode(27);
const press = (code: number, col: number, row: number): string => `${ESC}[<${String(code)};${String(col + 1)};${String(row + 1)}M`;

// F-e35 ledger: src/evals/e35/run.ts CASES, M8/§11l step 8 (ed486cc7f, 2026-08-27);
// rendered-owner regression §12 phase 2 (e7935ae96, 2026-08-27), owner transfer 2026-10-22.
// Move all eight hit predicates to src/ui/mouse-hits.test.ts / E35 recorded geometry / "$name" below.
// Original fixture: #7 running/waiting, #8 running, #9 done; column 40, raw/stripped escape,
// header row 1 and blank row FRAME_ROWS. Restore those task roles through the shared board fixture.
// Retirement reason: exact named inputs now assert independent hits against planFrame's rendered ownership.
describe('E35 recorded geometry', () => {
  const base = frameInput();
  const tree = restoreTree([boardRow(6, 'running'), boardRow(7, 'running'), boardRow(8, 'done')]);
  const hits = planFrame({ ...base, live: { ...base.live, tree, waiting: new Set(['7']) }, ui: { ...base.ui, focus: 'agents' } }).map((r) => r.hit);
  it.each([
    { name: 'a press on the row of #7', owner: { kind: 'task', id: '7' }, raw: true, want: { kind: 'row', taskId: '7' } },
    { name: 'the same report with the escape already stripped', owner: { kind: 'task', id: '7' }, want: { kind: 'row', taskId: '7' } },
    { name: 'a press on #8', owner: { kind: 'task', id: '8' }, want: { kind: 'row', taskId: '8' } },
    { name: 'a press on the header hits nobody', owner: 'header', want: null },
    { name: 'a press on a group rule is that column', owner: { kind: 'group', group: 'needs you' }, want: { kind: 'column', column: 'needs you', taskId: null } },
    { name: 'the working rule is the running column', owner: { kind: 'group', group: 'working' }, want: { kind: 'column', column: 'running', taskId: null } },
    { name: 'the ready rule holds what is done and unmerged', owner: { kind: 'group', group: 'ready' }, want: { kind: 'column', column: 'ready', taskId: null } },
    { name: 'a press below the last row hits nothing', owner: 'blank', want: null },
  ])('$name', ({ owner, raw, want }) => {
    const row = owner === 'header' ? 0 : owner === 'blank' ? FRAME_ROWS - 1 : hits.findIndex((h) => JSON.stringify(h) === JSON.stringify(owner));
    if (row < 0) throw new Error(`missing rendered owner: ${JSON.stringify(owner)}`);
    const at = parseMouse(`${raw === true ? ESC : ''}[<0;40;${String(row + 1)}M`);
    if (at === null) throw new Error('not a report');
    expect(hitTest({ hits, left: GUTTER, at })).toEqual(want);
  });
});

describe('the floor never answers for a pane row', () => {
  it('a call or a file under the pointer is nothing to the floor', () => {
    const at = parseMouse(press(0, 4, 0));
    if (at === null) throw new Error('not a report');
    expect(hitTest({ hits: [{ kind: 'call', id: 'c1', open: false }], left: 0, at })).toBeNull();
    expect(hitTest({ hits: [{ kind: 'file', file: 'src/a.ts' }], left: 0, at })).toBeNull();
    expect(hitTest({ hits: [{ kind: 'task', id: '7' }], left: 0, at })).toEqual({ kind: 'row', taskId: '7' });
  });
});

describe('a shift-modified report', () => {
  it('says so, so the pointer can leave it to the emulator’s own selection', () => {
    expect(parseMouse(press(4, 10, 5))?.shift).toBe(true);
    expect(parseMouse(press(0, 10, 5))?.shift).toBe(false);
    expect(parseMouse(press(4, 10, 5))?.button).toBe(0);
  });
});
