// "Folded-group totals" (§5). A fold hides rows, and hidden rows still spent time and money — so folding a
// group used to quietly remove its cost from the screen, which is the one number a developer folds a group
// *because* they still want to see. The spec's own S4 draws it: `done ▸ 2 folded ──── 5m32s  $0.14`.
import { describe, expect, it } from 'vitest';
import { foldGroups, FOLD_AT, liveTasks, type LiveInput } from './live.js';
import { emptyTree, reduceTree, restoreTree } from '../tree.js';
import { asStamped } from '../../core/events.js';
import type { Tree } from '../tree.js';
import { boardRow } from '../../evals/board-fixture.js';
import { tasksScreen, tasksWithin } from './tasks.js';
import { textOf, widthOf } from '../paint/model.js';


/** `n` finished tasks, each having run for a second and cost a known amount. */
const withTasks = (n: number): Tree => {
  let tree = emptyTree();
  for (let i = 0; i < n; i += 1) {
    const taskId = String(i + 1);
    tree = reduceTree(tree, asStamped({ type: 'task.created', taskId, brief: `task ${taskId}`, compiled: null }, { seq: i * 4 + 1 }));
    tree = reduceTree(tree, asStamped({ type: 'task.started', taskId, workerId: `w-${taskId}`, adapter: 'codex', cwd: '/x', rulesHash: 'r', cardHash: 'c', reason: '', light: false }, { seq: i * 4 + 2 }));
    tree = reduceTree(tree, asStamped({ type: 'worker.usage', taskId, workerId: `w-${taskId}`, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, contextTokens: 10, costUsd: 0.5, model: 'm' }, { seq: i * 4 + 3 }));
    tree = reduceTree(tree, asStamped({ type: 'task.done', taskId, summary: 'did it', confidence: 1, workerId: `w-${taskId}` }, { seq: i * 4 + 4 }));
  }
  return tree;
};

const input = (tree: Tree): LiveInput => ({ tree, waiting: new Set(), stopping: new Set(), now: 10_000, windowTokens: 200_000, selected: null, repo: 'demo', adapters: ['codex'] });

describe('a folded group still says what it cost', () => {
  it('uses the draw width for live titles and keeps metadata aligned after resizing', () => {
    const long = '01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40';
    const wide = `${'界'.repeat(60)}e\u0301`;
    const titles = ['Fix e\u0301界', long, 'Ship docs', wide];
    const tree = restoreTree(titles.map((brief, i) => ({
      ...boardRow(i, i < 2 ? 'running' : 'done'), brief,
      at: 1_000, lastAction: '', branch: '', costUsd: 0.02,
      ...(i < 2 ? {} : { state: 'merged' as const }),
    })));
    const model = liveTasks({ ...input(tree), now: 23_000, selected: '1' });
    const sizes = [
      [79, 45, '01 02 03 04 05 06 07 08 09 10 11…', `${'界'.repeat(17)}…`],
      [119, 85, '01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24…', `${'界'.repeat(37)}…`],
      [199, 165, long, wide],
      [79, 45, '01 02 03 04 05 06 07 08 09 10 11…', `${'界'.repeat(17)}…`],
    ] as const;
    for (const [width, middle, ascii, cjk] of sizes) {
      const rows = tasksScreen({ ...model, width }).rows.filter((r) => r.hit?.kind === 'task');
      expect(rows.map((r) => r.cells.find((cell) => cell.ink === 't2')?.text)).toEqual(['Fix e\u0301界', ascii, 'Ship docs', cjk]);
      for (const r of rows) {
        const text = textOf(r);
        const adapter = text.includes('raw-openai') ? 'raw-openai' : 'raw-ollama';
        expect(widthOf(text.slice(0, text.indexOf(adapter)))).toBe(middle);
        expect(widthOf(text)).toBe(width);
        expect(text).toMatch(/0m(?:22|00)s +\$0\.02$/u);
      }
    }
    // One ready branch must not take title space from the running or merged rows.
    for (const branch of ['briefy/slot-65966-de8f5a52-25', `briefy/${'x'.repeat(100)}`, `briefy/${'界'.repeat(60)}e\u0301`]) {
      const crowded = liveTasks(input(restoreTree([
        { ...boardRow(0, 'done'), brief: long, at: 1_000, branch, lastAction: '', costUsd: 0.02 },
        { ...boardRow(1, 'running'), brief: long, at: 1_000, branch: '', lastAction: '', costUsd: 0.02 },
        { ...boardRow(2, 'done'), brief: 'Ship docs', at: 1_000, state: 'merged', branch: '', lastAction: '', costUsd: 0.02 },
      ])));
      for (const [width, middle, ascii] of sizes) {
        const rows = tasksScreen({ ...crowded, width }).rows.filter((r) => r.hit?.kind === 'task');
        expect(rows.map((r) => r.cells.find((cell) => cell.ink === 't2')?.text)).toEqual([ascii, ascii, 'Ship docs']);
        for (const r of rows) {
          const text = textOf(r);
          const fact = r.cells.find((cell) => cell.ink === 't3')?.text ?? '';
          expect(widthOf(text.slice(0, text.indexOf(fact)))).toBe(middle);
          expect(widthOf(text)).toBe(width);
          expect(text).toMatch(/0m(?:09|00)s +\$0\.02$/u);
        }
      }
    }
  });

  it('puts a total on the rule of a group that folded', () => {
    const i = input(withTasks(FOLD_AT + 3));
    const folded = foldGroups(liveTasks(i), FOLD_AT, i);
    const group = folded.groups.find((g) => g.tasks.length === FOLD_AT);
    expect(group?.note.map((c) => c.text).join('')).toContain('more');
    expect(group?.right).not.toBe('');
  });

  it('totals every task in the group, not only the rows still shown', () => {
    const all = input(withTasks(FOLD_AT + 4));
    const some = input(withTasks(FOLD_AT));
    const bigger = foldGroups(liveTasks(all), FOLD_AT, all).groups.find((g) => g.right !== '')?.right ?? '';
    // The shorter group does not fold at all, so its rule carries no total: the number exists *because* rows
    // were hidden, and it must account for the hidden ones.
    const unfolded = foldGroups(liveTasks(some), FOLD_AT, some).groups.every((g) => g.right === '');
    expect(unfolded).toBe(true);
    expect(bigger).toMatch(/\$\d/u);
  });

  // On a narrow screen the header's facts wrap onto rows of their own, and the last tasks fall under the cut.
  it.each([[79, FOLD_AT + 3], [28, FOLD_AT + 3], [28, FOLD_AT + 20]])('counts every task the screen has no row for (%i columns, %i tasks)', (width, tasks) => {
    const i = input(withTasks(tasks));
    const model = { ...liveTasks(i), reviews: { busy: 1, of: 4 }, width };
    const folded = foldGroups(model, FOLD_AT, i);
    const whole = tasksScreen(folded).rows;
    expect(tasksWithin(model, folded, whole.length)).toEqual(whole);
    for (let rows = 1; rows < whole.length; rows += 1) {
      const drawn = tasksWithin(model, folded, rows);
      const said = drawn.reduce((n, r) => n + Number(/(\d+) more/u.exec(textOf(r))?.[1] ?? 0), 0);
      expect(drawn).toHaveLength(rows);
      expect(drawn.filter((r) => r.hit?.kind === 'task').length + said).toBe(tasks);
      expect(drawn.slice(-1).map((r) => widthOf(textOf(r)) <= width)).toEqual([true]);
    }
  });

  it('leaves the rule alone when nothing folded', () => {
    const i = input(withTasks(2));
    expect(foldGroups(liveTasks(i), FOLD_AT, i).groups.every((g) => g.right === '' && g.note.length === 0)).toBe(true);
  });
});
