import { expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { NONE_DECLARED } from '../core/prefer.js';
import { UNGATED } from '../core/words.js';
import { firstUngated } from './first-ungated.js';
import { seedStore } from './fixture.js';

const verdict = (o: { readonly passed: boolean; readonly evidence?: string }) =>
  ({ passed: o.passed, checks: [{ name: 'checks', ok: true, evidence: o.evidence ?? `${UNGATED} · ${NONE_DECLARED}`, rule: '' }] });

it('is a repo’s first passed work with no check declared, once in each repo, and never work a check gated', () => {
  const store = seedStore([]);
  const root = createBus((event) => store.nextSeq(event, { persist: true }));
  const first = (repo: string, taskId: string, v: ReturnType<typeof verdict>): boolean => {
    const said = firstUngated(store, { repo, taskId }, v);
    root.forRepo(repo).emit({ type: 'task.verified', taskId, ungated: true, ...v, ...said });
    return said.firstUngated === true;
  };
  const none = verdict({ passed: true });
  expect([
    first('/a', '1', verdict({ passed: true, evidence: '.briefy.json: test' })),
    // Sent back once for a check, then passed: the pass is the first.
    first('/a', '2', verdict({ passed: false })), first('/a', '2', none),
    first('/a', '3', none), first('/b', '4', none),
  ]).toEqual([false, false, true, false, true]);
  store.close();
});
