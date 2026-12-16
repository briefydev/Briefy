// User flow: the daemon crashes with six tasks in flight, boots again, and every task goes on.
// E58 — crash recovery (plan §0f): a daemon that dies with six tasks in flight loses none of them. The rows were
// `running` in a store on disk; the next boot pauses each one, says so, and carries it on by itself on every
// dial (`restart.ts goOn`), and nothing is silently lost. In-process: the first boot is abandoned without stop,
// which is what a SIGKILL leaves behind — a store with running rows and no process — and the second boot is the
// recovery path itself (`afterRestart`). The by-hand form is the same with a real `kill -9` on the daemon.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KILL } from '../../core/budgets.js';
import { sleep } from '../../core/time.js';
import { tempRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';
import { OK_COLUMN, allPass, bootOn, ratio, runEval, runningRows, sampleOf, slowWorker, type Sample, write } from '../kit.js';

type Metrics = { readonly inFlight: number; readonly said: number; readonly carried: number; readonly lost: number };

/** Longer than the eval: these workers are still "running" when the daemon is abandoned. */
const LEG_MS = 60_000;
const SETTLE_MS = 200;
const POLLS = 100;

const stuck = slowWorker(LEG_MS, 'too late');

/** How many rows this boot runs, once it runs `n` or the wait is over. */
const running = async (b: Booted, n: number): Promise<number> => {
  for (let i = 0; i < POLLS && runningRows(b) < n; i += 1) await sleep(SETTLE_MS);
  return runningRows(b);
};

/** Whether the store holds this task's pause. */
const pauseSaid = (b: Booted, id: string): boolean => {
  const read = b.store.events(id, 1, ['task.paused']);
  return read.ok && read.value.length > 0;
};

await runEval<Metrics>({
  id: 'e58',
  casesPath: 'src/evals/sets/e58.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'carried', label: 'tasks carried on', align: 'right' }, { key: 'lost', label: 'lost', align: 'right' }],
  footer: 'gate: every task that was running when the daemon died is paused, said so, and carried on by itself after the next boot; none lost',
  run: async () => {
    const repo = await tempRepo();
    const db = join(await mkdtemp(join(tmpdir(), 'briefy-e58-')), 'store.sqlite');
    const boot = (): Promise<Booted> => bootOn(repo, db, [stuck]);
    const first = await boot();
    const ids = Array.from({ length: KILL.wipLimit }, (_, i) => String(i + 1));
    for (const id of ids) void first.runner?.run(id, `task ${id}`, 'implement');
    const inFlight = await running(first, ids.length);
    // The daemon dies here: no stop, no cleanup — the store is what a SIGKILL leaves.
    const second = await boot();
    const carried = await running(second, ids.length);
    // A row still `running` from the dead daemon would count as carried, so each must also have said its pause.
    const said = ids.filter((id) => pauseSaid(second, id)).length;
    const rows = second.store.tasks();
    const lost = ids.length - (rows.ok ? rows.value.filter((r) => ids.includes(r.id) && r.state !== 'failed').length : 0);
    await second.stop();
    await first.stop();
    const ok = inFlight === ids.length && said === ids.length && carried === ids.length && lost === 0;
    write(`  ${ok ? 'ok ' : 'BAD'} in flight ${String(inFlight)} · said paused ${String(said)} · carried on ${String(carried)} · lost ${String(lost)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e58', candidate: 'restart', caseId: 'e58-01', ok, metrics: { inFlight, said, carried, lost } })];
    return [allPass('restart', samples, { carried: ratio(carried, ids.length), lost: String(lost) })];
  },
});
