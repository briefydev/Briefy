// The board's pull requests, fetched (2026-09-24): asked when this repo hears PR news or a task finishes,
// once per change and never on a timer; an answer for an attachment the session has left is dropped.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import { emptyTree, reduceTree, restoreTree, type Tree } from '../ui/tree.js';
import { prsEffect } from './prs-fetch.js';
import { boardRow } from '../evals/board-fixture.js';
import type { PrWire } from '../core/rpc.js';

const PR: PrWire = { workId: '84', number: 2, url: 'u', base: 'main', branch: 'b', state: 'open', fixing: '', facts: { checks: [{ name: 'build', state: 'pending', url: 'check-url' }], reviewDecision: 'APPROVED', unresolvedComments: [{ thread: 'T1', path: 'a.ts', body: 'Keep the budget', author: 'ana', url: 'comment-url' }], mergeability: 'MERGEABLE', mergeStateStatus: 'CLEAN', checksTruncated: false, commentsTruncated: false } };
const alert = (detail: string, seq: number) => asStamped({ type: 'task.alert', taskId: '84', kind: 'pr', detail }, { seq, at: 1, repo: '' });

const stand = () => {
  const st: { attached_seq: number; attached: object; tree: Tree; extra: Pick<Extra, 'prs'> } = { attached_seq: 1, attached: {}, tree: reduceTree(emptyTree(), asStamped({ type: 'task.created', taskId: '84', brief: 'b', compiled: null }, { seq: 1, at: 1, repo: '' })), extra: { prs: emptyExtra.prs } };
  const asked: string[] = [];
  let answer: () => Promise<Result<unknown, string>> = () => Promise.resolve(ok([PR]));
  const run = prsEffect({
    client: { call: (method: string) => { asked.push(method); return answer(); } },
    state: () => st,
    setExtra: (f) => { st.extra = f(st.extra); },
    changed: () => undefined,
  });
  return { st, asked, run, answerWith: (f: () => Promise<Result<unknown, string>>) => { answer = f; } };
};

describe('the pull requests, fetched', () => {
  it.each([2_000, 20_000])('asks only for PR news, task completion and attachment at %i rows', async (count) => {
    const { st, asked, run } = stand();
    st.tree = restoreTree(Array.from({ length: count }, (_, i) => boardRow(i, 'running')));
    run();
    run();
    expect(asked).toEqual(['prs.list']);
    await Promise.resolve();
    expect(st.extra.prs).toEqual([PR]);
    let seq = 1;
    const say = (event: Record<string, unknown>): void => {
      st.tree = reduceTree(st.tree, asStamped(event, { seq: ++seq }));
      run();
    };
    say({ type: 'task.row', taskId: '84', row: { ...boardRow(83, 'running'), lastAction: 'reading another file' } });
    say({ type: 'worker.tool', taskId: '84', workerId: 'w83', name: 'Read', input: {}, parent: null });
    say({ type: 'task.alert', taskId: '84', kind: 'queued', detail: 'waiting to merge' });
    expect(asked).toEqual(['prs.list']);
    st.tree = reduceTree(st.tree, alert('#2 is ready, waiting on approval', 2));
    run();
    expect(asked).toEqual(['prs.list', 'prs.list']);
    // The same PR detail is still news: a check or approval can change without changing its short label.
    st.tree = reduceTree(st.tree, alert('#2 is ready, waiting on approval', 3));
    run();
    expect(asked).toHaveLength(3);
    say({ type: 'task.row', taskId: '84', row: boardRow(83, 'done') });
    expect(asked).toHaveLength(4);
    say({ type: 'task.done', taskId: '84', summary: 'done', confidence: 1, workerId: 'w83' });
    expect(asked).toHaveLength(4);
    say({ type: 'task.merged', taskId: '84', branch: 'b', files: [] });
    expect(asked).toHaveLength(5);
    say({ type: 'task.done', taskId: '85', summary: 'done', confidence: 1, workerId: 'w84' });
    expect(asked).toHaveLength(6);
    // A pass reads the counter, not the task table or order, even when nothing changed.
    st.tree = { ...st.tree, get tasks(): Tree['tasks'] { throw new Error('PR refresh scanned tasks'); }, get order(): Tree['order'] { throw new Error('PR refresh scanned order'); } };
    run();
    st.attached_seq += 1;
    st.attached = {};
    run();
    expect(asked).toHaveLength(7);
    st.tree = restoreTree([boardRow(83, 'done')]);
    st.attached = {};
    run();
    expect(asked).toHaveLength(7);
  });

  it('drops an answer for an attachment the session has since left', async () => {
    const { st, run } = stand();
    run();
    st.attached_seq = 2;
    await Promise.resolve();
    expect(st.extra.prs).toEqual([]);
  });

  it('keeps what it had when the daemon cannot answer, and asks again only on the next change', async () => {
    const { st, asked, run, answerWith } = stand();
    st.extra = { prs: [PR] };
    answerWith(() => Promise.resolve(err('unknown method prs.list')));
    run();
    await Promise.resolve();
    run();
    expect(asked).toEqual(['prs.list']);
    expect(st.extra.prs).toEqual([PR]);
  });
});
