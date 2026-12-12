// UITodo C: the ack's prose is dropped whole when the S1 block already says it. The block carries the mode, the
// task as compiled, every constraint and the done-when, and the spine closes with `#N started` — so the prose
// `→ implement #1 · constraints: … · done when: …` under it was the same fact twice (1.5, R20 review).
import { describe, expect, it } from 'vitest';
import { ackOf, compileIntent } from '../core/intent.js';
import { initial, reduce, type Screen } from './state.js';
import { asStamped } from '../core/events.js';

/** The screen a turn leaves, given the ack the daemon really writes for this line. */
const after = (said: string): Screen => {
  const intent = compileIntent(said);
  const ack = ackOf(intent, { said, id: '1' });
  let s = initial('m');
  s = reduce(s, asStamped({ type: 'turn.started', turnId: 't1', kind: 'task', input: said }, { seq: 1 }));
  s = reduce(s, asStamped({ type: 'task.created', taskId: '1', brief: said, compiled: { task: intent.task, constraints: [...intent.constraints], doneWhen: [...intent.doneWhen], mode: intent.mode } }, { seq: 2 }));
  return reduce(s, asStamped({ type: 'turn.delta', turnId: 't1', text: ack }, { seq: 3 }));
};

const replies = (s: Screen): string => s.lines.flatMap((l) => (l.kind === 'reply' ? [l.text] : [])).join('\n');

describe('the ack under a block', () => {
  it('leaves no reply on a default delegation — the block is the ack', () => {
    const s = after('add a health endpoint');
    expect(replies(s)).toBe('');
    expect(s.lines.map((l) => l.kind)).toEqual(['you', 'compiled']);
  });

  it('keeps the rewritten task on the block when the router rewrote the line', () => {
    const said = 'delegate: fix the flaky test\nConstraint: do not touch the fixtures\nDone when: ci is green';
    const s = after(said);
    const intent = compileIntent(said);
    expect(replies(s)).toBe('');
    const block = s.lines.find((l) => l.kind === 'compiled');
    expect(block?.kind === 'compiled' && block.task).toBe(intent.task);
    expect(block?.kind === 'compiled' && block.constraints).toEqual(intent.constraints);
  });

  it('leaves a reply alone when no block precedes it', () => {
    let s = initial('m');
    s = reduce(s, asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'when is it done' }, { seq: 1 }));
    s = reduce(s, asStamped({ type: 'turn.delta', turnId: 't1', text: '→ done when: the tests pass · and the branch is merged' }, { seq: 2 }));
    expect(replies(s)).toContain('done when: the tests pass');
    expect(replies(s)).toContain('the branch is merged');
  });
});
