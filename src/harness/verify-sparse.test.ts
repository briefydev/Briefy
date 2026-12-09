// The verifier on a repo its developer made sparse, through the runner (R20 review of loose-ends, M1): a task's
// checkout inherits the sparse checkout, and the verifier may leave out only what the repo's own setting leaves out —
// which it reads from the repo, so the runner has to hand it the repo. Without it every task on such a repo was
// refused for the files git itself had left off its disk.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { mustBoot, NO_AUTH, reportWith } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync } from '../workers/fixture.js';

/** A worker that writes one file, commits it and reports it. */
const writesProof: WorkerAdapter = {
  capability: SCRIPTED,
  spawn: (s) => ({
    id: s.workerId,
    capability: SCRIPTED,
    async *send(): AsyncGenerator<WorkerEvent> {
      await commitFiles(s.cwd, { 'proof.txt': 'written\n' }, 'proof');
      yield reportWith('wrote proof.txt', ['proof.txt'], 'added');
    },
    interrupt: () => Promise.resolve(),
    close: () => Promise.resolve(),
  }),
};

describe('a task on a repo with a sparse checkout', () => {
  it('is not refused for the files the repo’s own sparse checkout leaves off its checkout', async () => {
    const repo = await fixtureRepo({ 'README.md': 'x\n', 'docs/guide.md': 'read me\n', '.briefy.json': '{"checks":[]}\n' }, 'base');
    gitSync(repo, ['sparse-checkout', 'set', '--no-cone', '/*', '!/docs/']);
    const b = await mustBoot({ cwd: repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [writesProof], preferred: null });
    await b.tasks.setReviewMode('off');
    const seen: Stamped[] = [];
    b.bus.subscribe((e) => seen.push(e));
    if (!b.runner) throw new Error('no runner');
    const outcome = await b.runner.run('1', 'write proof.txt', 'implement');
    await b.stop();
    const verified = seen.find((e) => e.type === 'task.verified');
    const committed = verified?.type === 'task.verified' ? verified.checks.find((c) => c.name === 'committed') : undefined;
    expect(committed?.evidence).toContain('working tree clean');
    expect(outcome.ok).toBe(true);
  }, 30_000);
});
