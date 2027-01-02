// T18 row 6: `^A t` lists every turn of the worker in front of you, ↵ jumps the pane there, `f` forks a task
// from it through the front, and `^Z` takes the fork back.
import { describe, expect, it } from 'vitest';
import { lastUndo } from '../../core/undo.js';
import { asStamped, type Stamped } from '../../core/events.js';
import { paneInputOf, turnEvents, workerStarted } from '../../evals/frame-fixture.js';
import { keyContext, NO_KEYS } from '../../evals/kit.js';
import { emptyCockpit, showIn } from '../cockpit-tree.js';
import { prefixCommands } from '../keymap-cockpit.js';
import { timelineKey } from '../keymap-dialogs.js';
import { forkLine, timelineDialog, turnLines } from './overlay.js';

const TASK = '58';
const WORKER_ID = 'w-58';
const at = 1_757_000_000_000;
const { edit, said } = turnEvents({ taskId: TASK, workerId: WORKER_ID, at });
const started = workerStarted({ taskId: TASK, workerId: WORKER_ID, at });
const events = [...started, ...edit('e1', 'src/a.ts'), said('Added the limiter.'), ...edit('e2', 'src/b.ts'), said('Tests pass.'), ...edit('e3', 'src/c.ts')];
const watched = paneInputOf({ events, taskId: TASK, at, to: 120 }).watched;
const turns = turnLines(watched.calls[TASK] ?? []);
/** The second turn, which every case below forks from. */
const second = turns[1] ?? { n: 1, summary: '', said: '', files: [], failed: false, calls: 0 };

describe('the timeline overlay', () => {
  it('lists every turn with the pane’s own summary and the sentence that closed it', () => {
    expect(turns.map((t) => [t.summary, t.said])).toEqual([
      [expect.stringMatching(/^✓ 1 call · 1 file · /u), 'Added the limiter.'],
      [expect.stringMatching(/^✓ 1 call · 1 file · /u), 'Tests pass.'],
      [expect.stringMatching(/^✓ 1 call · 1 file · /u), ''],
    ]);
    const dialog = timelineDialog({ taskId: TASK, turns, at: 1, wide: 80 });
    expect(dialog.id).toBe('timeline');
    expect(dialog.title).toBe('timeline · #58');
    expect(dialog.cells).toHaveLength(3);
    expect(dialog.cells[1]?.map((c) => c.text).join('')).toContain('Tests pass.');
    expect(dialog.keys?.map((k) => k.key)).toEqual(['↵', 'f', '↑↓', 'esc']);
  });

  it('`^A t` opens it on the worker in front of you, at its last turn — and says so with none', () => {
    // A click on a crew row does both — shows the worker in the pane above and selects it — and the keys stay
    // in the dock, where they open (T62 row 1), so the worker in front of you is the selected one.
    const cockpit = showIn(emptyCockpit, TASK);
    const surface = { ui: { cockpit, diffPin: 'auto' as const, selected: TASK, tabBefore: null, cockpitAt: { width: 26, repos: 0, workers: 0, dock: 0, diff: null } }, columns: 120, screenRows: 40, dock: 0, watched };
    expect(prefixCommands({ input: 't', ctrl: false }, surface)).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'patch', patch: { timeline: { taskId: TASK, at: 2 } } }]);
    const none = prefixCommands({ input: 't', ctrl: false }, { ...surface, ui: { ...surface.ui, cockpit: emptyCockpit, selected: null } });
    expect(none.some((c) => c.type === 'say')).toBe(true);
  });

  it('walks with the arrows, jumps with ↵, and forks with `f` and ↵ through the front — as one line the supervisor files', () => {
    const open = { taskId: TASK, at: 2 };
    const c = keyContext({ watched, ui: { ...keyContext().ui, timeline: open } });
    expect(timelineKey({ ...c, key: { ...NO_KEYS, upArrow: true } }, open)).toEqual([{ type: 'patch', patch: { timeline: { taskId: TASK, at: 1 } } }]);
    expect(timelineKey({ ...c, key: { ...NO_KEYS, downArrow: true } }, open)).toEqual([{ type: 'patch', patch: { timeline: { taskId: TASK, at: 2 } } }]);
    expect(timelineKey({ ...c, key: { ...NO_KEYS, return: true } }, { ...open, at: 1 })).toEqual([{ type: 'jump-turn', taskId: TASK, turn: 1 }, { type: 'patch', patch: { timeline: null } }]);
    // `f` files nothing: it says what ↵ now does, until the bar moves.
    const lit = { ...open, at: 1, fork: true as const };
    expect(timelineKey({ ...c, input: 'f' }, { ...open, at: 1 })).toEqual([{ type: 'patch', patch: { timeline: lit } }]);
    expect(timelineDialog({ taskId: TASK, turns, at: 1, wide: 80, fork: true }).keys?.map((k) => `${k.key} ${k.word}`)).toEqual(['↵ fork', '↑↓ walk', 'esc close']);
    expect(timelineKey({ ...c, key: { ...NO_KEYS, upArrow: true } }, lit)).toEqual([{ type: 'patch', patch: { timeline: { taskId: TASK, at: 0 } } }]);
    const forked = timelineKey({ ...c, key: { ...NO_KEYS, return: true } }, lit);
    expect(forked[0]).toEqual({ type: 'patch', patch: { timeline: null } });
    expect(forked[2]).toEqual({ type: 'submit' });
    const line = forkLine(TASK, second, turns.slice(0, 2));
    expect(forked[1]).toEqual({ type: 'edit', action: { type: 'set', text: line } });
    expect(line).toMatch(/^fork #58 from turn 2: /u);
    expect(line).toContain('done so far: Added the limiter. · Tests pass.');
    expect(line).toContain('files touched: src/a.ts, src/b.ts');
    expect(line).toContain('not carried');
  });

  // The fork is submitted as a line, so ^Z takes it back as it takes back any line: by the line, never by its words.
  it('a fork filed off the overlay is taken back with its line; a brief that only reads like one is not', () => {
    const text = forkLine(TASK, second, turns.slice(0, 2));
    const forked: Stamped = asStamped({ type: 'task.created', taskId: '61', brief: text, compiled: null, line: { id: 'r1:t9', text } }, { seq: 90, at, repo: '' });
    expect(lastUndo([forked])).toMatchObject({ kind: 'call', method: 'line.undo', params: { line: 'r1:t9', tasks: ['61'] } });
    const unsent: Stamped = asStamped({ type: 'task.created', taskId: '62', brief: text, compiled: null }, { seq: 91, at, repo: '' });
    expect(lastUndo([unsent]).kind).toBe('none');
  });
});
