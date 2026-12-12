// The plan's wave 6: a worker whose program threw is said where the runner catches it (`legs.ts oneLeg`) — what
// failed, why and what to do now — and that fault rides the task's `task.failed` to its card beside the raw words.
import { describe, expect, it } from 'vitest';
import { adapterOf, observeMany, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { faultOf, taskFailed } from './fault.js';

/** A worker whose program could not be started: it throws before it says a word. */
const thrown: WorkerAdapter = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      await Promise.resolve();
      yield* [];
      throw new Error('spawn /usr/bin/vim ENOENT');
    },
  { ...SCRIPTED, id: 'raw-openai' },
);

describe('a worker whose program threw', () => {
  it('fails its task with the runner’s own what, why and next beside the words it threw', async () => {
    const { b, seen } = await observeMany([thrown]);
    if (!b.runner) throw new Error('no runner');
    await b.runner.run('1', 'do a thing', 'implement');
    await b.stop();
    const failed = seen.flatMap((e) => (e.type === 'task.failed' && e.taskId === '1' ? [e] : []));
    expect(failed.map((e) => [e.message, e.fault])).toEqual([['worker threw: spawn /usr/bin/vim ENOENT', { what: 'The agent’s program stopped', why: 'It quit in the middle of the task (spawn /usr/bin/vim ENOENT).', next: 'Send it again', fix: { again: true } }]]);
    const [one] = failed;
    expect(faultOf(taskFailed('1', one?.message ?? ''), one?.fault)).toEqual({ what: '#1 failed', why: 'The agent’s program stopped. It quit in the middle of the task (spawn /usr/bin/vim ENOENT).', next: '/resume 1 takes it up again', fix: { line: '/resume 1' } });
  });
});
