// P15: "can a user run at least five projects without trouble?" The waste was never the workers that work — it
// was a booted spare per adapter in every repo that had ever run a task, 210–475 MB each, doing nothing. This is
// the check the item names, on the daemon's own boot: five attached repos, a task in each, then count what is
// still alive with no task to hold it.
import { describe, expect, it } from 'vitest';
import { slowWorker, attachTo } from '../evals/kit.js';
import { NO_AUTH } from '../evals/scripted.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { tempRepo, until } from '../workers/fixture.js';
import { WARMING } from '../workers/pool.js';
import { bootShared } from './boot.js';
import type { Booted } from './boot.js';

const LEG_MS = 200;
const WAIT_MS = 15_000;
const REPOS = 5;
const STEADY_LOOKS = 40;

/** The scripted worker, counted: every spawn is a process a real adapter would start, every close one it ends. */
const counted = (): { readonly adapter: WorkerAdapter; readonly live: () => number } => {
  const inner = slowWorker(LEG_MS);
  let spawned = 0;
  let closed = 0;
  const adapter: WorkerAdapter = {
    capability: inner.capability,
    spawn: (o) => {
      spawned += 1;
      const w = inner.spawn(o);
      return { ...w, close: () => { closed += 1; return w.close(); } };
    },
  };
  return { adapter, live: () => spawned - closed };
};

/** `count` read `want` on `STEADY_LOOKS` looks in a row, inside the wait: a second of `until`'s 25 ms looks, longer on
 *  a loaded runner, never shorter (rule 3: looks counted, not a stopwatch). */
const steady = (count: () => number, want: number): Promise<boolean> => {
  let looks = 0;
  return until(() => {
    looks = count() === want ? looks + 1 : 0;
    return looks >= STEADY_LOOKS;
  }, WAIT_MS);
};

const lastActionOf = (b: Booted, taskId: string): string => {
  const rows = b.store.tasks();
  return (rows.ok ? rows.value.find((r) => r.id === taskId)?.lastAction : undefined) ?? '';
};

describe('five projects on one daemon', () => {
  it('keeps poolSize × adapters workers idle for the whole daemon, not per repo, and a cold repo says it is starting', async () => {
    const repos = await Promise.all(Array.from({ length: REPOS }, () => tempRepo()));
    const shared = await bootShared({ cwd: repos[0] ?? '', db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null });
    if (!shared.ok) throw new Error(shared.error);
    const { adapter, live } = counted();
    const attached: Booted[] = [];
    for (const repo of repos) attached.push(await attachTo(shared.value, repo, [adapter]));
    for (const [n, b] of attached.entries()) {
      if (!b.runner) throw new Error('no runner');
      await b.runner.run(String(n + 1), 'do a thing', 'implement');
    }
    // Nothing is on a task now, so everything alive is idle. One adapter, `poolSize` 1: one process. Read once
    // the count has held still: a finished task's worker closes a moment after its run resolves, and the refill
    // behind it spawns in that same moment, so a single reading can land between the two.
    expect(await steady(live, 1)).toBe(true);

    // The first repo is not the warm one any more: its next task pays the boot, and its row says so.
    const first = attached[0];
    if (!first?.runner) throw new Error('no runner');
    const again = first.runner.run('6', 'do another thing', 'implement');
    expect(await until(() => lastActionOf(first, '6') === WARMING, WAIT_MS)).toBe(true);
    await again;
    for (const b of attached) await b.stop();
    await shared.value.close();
  });
});
