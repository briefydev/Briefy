// E171's workload, apart from the daemon that carries it (`daemon.ts`, which nothing imports): a repo's history
// filed straight into its store — 2,000 finished rows, the board a person who has used Briefy for months has — and
// the scripted worker each new task runs, which does what a worker's leg costs the daemon without a model: a file
// written and committed, a stand-in test process running beside it for two seconds, and two hundred rows of output
// streamed 20 ms apart. Every process it starts carries the run's marker on its command line, so whatever outlives
// the run is found by name (`measure.ts leftoversOf`).
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import { quoted } from '../../core/shell.js';
import { sleep } from '../../core/time.js';
import type { Booted } from '../../harness/booted.js';
import { NO_CLIENT } from '../../harness/ask.js';
import { fakeDone } from '../../harness/completion-fixture.js';
import { gitIn } from '../../workers/worktree.js';
import { adapterOf, reportEvent, type WorkerAdapter, type WorkerEvent } from '../kit.js';

/** The load (the goal, 2026-10-18): "5 repos with 2,000-task histories, 8 workers + 2 agent CLIs". */
export const REPOS = 5;
export const HISTORY = 2_000;
export const DRIVERS = 8;
export const ROOMS = 2;
const ENDED = ['done', 'failed', 'merged'] as const;

/** A finished row as the board reads one: an outcome, a summary, a branch, a check's reading. */
const finished = (store: Booted['store'], id: string, n: number): ReturnType<Booted['store']['updateTask']> => {
  const patch = {
    state: ENDED[n % ENDED.length] ?? 'done',
    summary: `scaled history row ${id}: the worker changed a file and ran the tests`,
    branch: `briefy/${id}`,
    checks: 'test ✓',
    lastAction: 'report',
  };
  return patch.state === 'done' ? fakeDone(store, id, patch) : store.updateTask(id, patch);
};

/** The history, filed into one attachment's store under ids no other repo's history uses: the store is the
 *  daemon's one database, and `addTask` files the next id after the highest. A write that fails stops the run. */
export const seed = (b: Pick<Booted, 'store'>, repoIndex: number, history = HISTORY): void => {
  if (!Number.isSafeInteger(history) || history < 1 || !Number.isSafeInteger(repoIndex) || repoIndex < 0 || !Number.isSafeInteger((repoIndex + 1) * history)) throw new Error('invalid history size or project index');
  for (let i = 0; i < history; i += 1) {
    const id = String(repoIndex * history + i + 1);
    const filed = b.store.ensureTask(id, `history ${id}: add a line to the scale file`, 'implement');
    if (!filed.ok) throw filed.error;
    const patched = finished(b.store, id, i);
    if (!patched.ok) throw patched.error;
  }
};

/** How long the stand-in test runs: a short suite, long enough to be in the process table when `ps` looks. */
const TEST_MS = 2_000;
const ROWS = 200;
const ROW_EVERY_MS = 20;
const FILLER = 'the worker prints a line the way a test runner does while the suite runs';

/** The stand-in test, marked: it ends on its own, and the leg kills it in any case. A spawn that fails fails the
 *  leg with the reason, never a leg that pretends it ran. */
const standInTest = (marker: string): { readonly ended: Promise<void>; readonly kill: () => void } => {
  const test = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${String(TEST_MS)})`, marker], { stdio: 'ignore' });
  const ended = new Promise<void>((resolve, reject) => {
    test.once('exit', () => {
      resolve();
    });
    test.once('error', reject);
  });
  return {
    ended,
    kill: () => {
      test.kill();
    },
  };
};

/** The leg's file committed through the daemon's own git (`worktree.ts gitIn`), off its loop as a real worker's
 *  commit is: `fixture.ts commitAll` is two synchronous git calls, and eight drivers' worth of them would be charged
 *  to the very loop holds and click→paint this eval lays at the door of `repos.ts` and `thread-hub.ts`. */
const commitScale = async (cwd: string, message: string): Promise<void> => {
  for (const args of [['add', '-A'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', message]]) {
    const r = await gitIn(cwd, args);
    if (!r.ok) throw r.error;
  }
};

/** How much the stand-in check holds, and for how long: past the check lane's first weighing (`check-lane.ts`, every
 *  second), or its peak stays 0 and it is never weighed. */
const CHECK_MB = 64;
const CHECK_MS = 3_000;
const BYTES_PER_MB = 1_048_576;

/** The repo's one check, declared and committed over the fixture's "no checks" (`fixture.ts tempRepo`): a marked
 *  stand-in test that holds `CHECK_MB` of random bytes, resisting macOS memory compression, and says it passed, so
 *  every verify the drivers' tasks reach runs a check the lane weighs, and the check-memory gate reads this run's
 *  weight — a repo that declares none weighs nothing, and the gate could only say so. */
export const declareCheck = async (repo: string, marker: string): Promise<void> => {
  // Filled once, macOS can page the bytes out under memory pressure (S260), so the test fills them again every 200 ms
  // until its hold ends: any weigh inside the hold sees them resident.
  const test = `const { randomFillSync } = require('node:crypto'); const held = randomFillSync(Buffer.alloc(${String(CHECK_MB * BYTES_PER_MB)})); const touch = setInterval(() => randomFillSync(held), 200); setTimeout(() => { clearInterval(touch); console.log('1 passing', held.length); }, ${String(CHECK_MS)})`;
  const run = `node -e ${quoted(test)} ${quoted(marker)}`;
  await writeFile(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [{ name: 'test', run }] })}\n`);
  await commitScale(repo, 'scale: a check the lane weighs');
};

/** The scripted leg every task the drivers file runs (no model, R22). */
export const scaleWorker = (marker: string): WorkerAdapter =>
  adapterOf((o) =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      await writeFile(join(o.cwd, `scale-${o.workerId}.txt`), `${marker}\n`);
      const test = standInTest(marker);
      try {
        for (let i = 0; i < ROWS; i += 1) {
          yield { type: 'text', text: `row ${String(i)}: ${FILLER}\n` };
          await sleep(ROW_EVERY_MS);
        }
        await test.ended;
      } finally {
        test.kill();
      }
      await commitScale(o.cwd, 'scale: one more line');
      yield reportEvent('wrote the scale file and ran the stand-in test');
    });

export type Ending = 'done' | 'failed' | 'timeouts';

/** A task's end on its attachment's bus, or `timeouts` when none came in time. */
export const endOf = (b: Booted, taskId: string, ms: number): Promise<Ending> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve('timeouts');
    }, ms);
    const off = b.bus.subscribe((e: Stamped) => {
      if ((e.type !== 'task.done' && e.type !== 'task.failed') || e.taskId !== taskId) return;
      clearTimeout(timer);
      off();
      resolve(e.type === 'task.done' ? 'done' : 'failed');
    });
  });

/** The verifier's card goes up to a client that never answers one — the eval's clicks are on the sidebar — so it
 *  is answered as the daemon answers it when nobody is there (`e56/run.ts`), not after its own ten-minute clock. */
export const answerVerifyCards = (b: Booted): (() => void) =>
  b.bus.subscribe((e: Stamped) => {
    if (e.type === 'question.asked' && e.questionId.startsWith('verify-')) b.asker.answer(e.questionId, NO_CLIENT);
  });
