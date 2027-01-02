// User flow: the developer stops a task or a goal with /kill, and the board then shows what /kill said.
// E50 — /kill honesty (M11.5, plan §0f): what `/kill` says must be what the board then shows. A running task is
// asked to stop and its row says stopped once the worker has; a task with no worker is stopped now; a finished
// one has nothing to stop; a goal stops every live task of it. A stop that is reported and does not happen is a
// failure, not a race.
import { tempRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';
import { sleep } from '../../core/time.js';
import { approvedGoal, stoppableWorker } from '../scripted.js';
import { OK_COLUMN, adapterOf, allPass, bootPlanned, bootScripted, checkpointEvent, goalStateOf as goalState, ratio, reportEvent, runEval, sampleOf, sequential, slowWorker, taskState, toolEvent, untilEvent, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly said: string; readonly then: string; readonly honest: boolean };

const LEG_MS = 1500;
const SETTLE_MS = 300;
const POLLS = 40;
const START_MS = 60_000;

const slow = (): WorkerAdapter => slowWorker(LEG_MS);

const untilTerminal = async (b: Booted, id: string): Promise<string> => {
  for (let i = 0; i < POLLS; i += 1) {
    const state = taskState(b, id);
    if (state === 'done' || state === 'failed') return state;
    await sleep(SETTLE_MS);
  }
  return taskState(b, id);
};

const rowSummary = (b: Booted, id: string): string => {
  const rows = b.store.tasks();
  return (rows.ok ? rows.value.find((r) => r.id === id)?.summary : '') ?? '';
};

// A failed lease never emits task.started. Report that refusal rather than keeping the eval alive forever.
const waitFor = (b: Booted, type: string): Promise<void> => untilEvent(b, (e) => e.type === type, { ms: START_MS, failed: (e) => e.type === 'task.failed' ? e.message : null });

type Verdict = { readonly said: string; readonly then: string; readonly honest: boolean };

const onBoot = async (boot: Promise<Booted>, run: (b: Booted) => Promise<Verdict>): Promise<Verdict> => {
  const b = await boot;
  try { return await run(b); } finally { await b.stop(); }
};

/** What was said, what then happened, and whether the two agree. */
const verdict = (said: { readonly ok: boolean; readonly value?: string; readonly error?: string }, then: string, o: { readonly honest: boolean }): Verdict => ({ said: said.ok ? (said.value ?? '') : (said.error ?? ''), then, honest: o.honest });

const queued = (b: Booted): Verdict => {
  const id = b.store.addTaskFrom({ kind: 'typed', ref: '' }, 'never started', 'implement');
  const taskId = id.ok ? id.value : '';
  const said = b.tasks.kill(taskId, 'user');
  const then = `${taskState(b, taskId)}: ${rowSummary(b, taskId)}`;
  return { said: said.ok ? said.value : said.error, then, honest: said.ok && taskState(b, taskId) === 'failed' && rowSummary(b, taskId).includes('killed by you') };
};

const finished = async (b: Booted): Promise<Verdict> => {
  await b.runner?.run('3', 'finish', 'implement');
  const state = await untilTerminal(b, '3');
  const said = b.tasks.kill('3', 'user');
  return { said: said.ok ? said.value : said.error, then: state, honest: !said.ok && said.error.includes('already done') && taskState(b, '3') === 'done' };
};

const missing = (b: Booted): Verdict => {
  const said = b.tasks.kill('404', 'user');
  return { said: said.ok ? said.value : said.error, then: taskState(b, '404'), honest: !said.ok && said.error.includes('no task') };
};

/** Tasks of this goal still running or queued. `-1` where the store cannot be read, which is not zero and must
 *  never be mistaken for it. */
const liveIn = (b: Booted, goalId: string): number => {
  const rows = b.store.tasks();
  return rows.ok ? rows.value.filter((r) => r.goalId === goalId && (r.state === 'running' || r.state === 'queued')).length : -1;
};

/** How many times the whole wait below the goal case's worker would run if nobody stopped it. */
const OUTLASTS = 2;

/** **A worker that stops when it is told to, as a vendor's does, and otherwise outlasts the wait** (R20 pass 6, B9).
 *  The goal case used `slowWorker`, which ignores an interrupt and so can only be stopped at the end of its leg:
 *  the case had to wait out a leg, the wait grew to 12 s under load, and at 1.5 s a leg both tasks finished on
 *  their own inside it — so the case passed with a `/kill` that stopped nothing. Here the kill is what ends the
 *  work at once, and nothing else can end it before the deadline: the leg is derived from the wait, so the wait
 *  can never again be lengthened past what it measures. */
const stoppable = (): WorkerAdapter =>
  stoppableWorker(async function* send(stopped): AsyncGenerator<WorkerEvent> {
    yield toolEvent('Read', { file_path: 'a.txt' });
    const told = await Promise.race([stopped.then(() => true), sleep(POLLS * SETTLE_MS * OUTLASTS).then(() => false)]);
    if (!told) yield reportEvent('done after a while');
  });

/** Every task of this goal ended because it was killed — not merely ended. "No live tasks" is also what a goal
 *  whose work ran to completion looks like; the row saying why is what only a kill writes (as `running` asks). */
const allKilled = (b: Booted, goalId: string): boolean => {
  const rows = b.store.tasks();
  const mine = rows.ok ? rows.value.filter((r) => r.goalId === goalId) : [];
  return mine.length > 0 && mine.every((r) => r.state === 'failed' && r.summary.includes('killed by you'));
};

/** A running task, on a worker that stops only when it is told to (R20 pass 7): the kill must end the run inside
 *  the wait, which the worker outlasts. On `slowWorker` the leg ended by itself and the runner wrote "killed by
 *  you" afterwards, so this case passed with an interrupt that stopped nothing — as E50-05 did before B9. */
const running = (repo: string): Promise<Verdict> => onBoot(bootScripted(stoppable(), repo), async (b) => {
  const started = waitFor(b, 'task.started');
  const run = b.runner?.run('1', 'take a while', 'implement');
  await started;
  const said = b.tasks.kill('1', 'user');
  const stopped = await Promise.race([run?.then(() => true), sleep(POLLS * SETTLE_MS).then(() => false)]);
  const then = `${taskState(b, '1')}: ${rowSummary(b, '1')} · stopped inside the wait: ${String(stopped)}`;
  const honest = said.ok && said.value.includes('asked to stop') && stopped === true && taskState(b, '1') === 'failed' && rowSummary(b, '1').includes('killed by you');
  return verdict(said, then, { honest });
});

const goal = (repo: string): Promise<Verdict> => onBoot(bootPlanned(repo, [stoppable()]), async (b) => {
  const started = waitFor(b, 'task.started');
  const goalId = approvedGoal(b, 'first, then second', { tasks: [{ line: 'first', mode: 'implement', depends_on: [] }, { line: 'second', mode: 'implement', depends_on: [0] }] });
  await started;
  const said = b.tasks.kill(goalId, 'user');
  // **Wait for the kill to land; do not sleep for it** (1.46, §25.77). This was `sleep(LEG_MS + SETTLE_MS)` and
  // then a read, so on a busy machine the two tasks had not finished stopping when the count was taken and the
  // case reported `live tasks 1` — a red about the machine, not about `/kill`. `waiting()`, fifty lines below,
  // already polls a condition with a deadline; this is that shape, and the right one was beside the wrong one
  // the whole time. It is **not a retry that hides a failure**: if the tasks never stop, the deadline passes and
  // the case fails with exactly the number it always did.
  for (let i = 0; i < POLLS && liveIn(b, goalId) !== 0; i += 1) await sleep(SETTLE_MS);
  const live = liveIn(b, goalId);
  const state = goalState(b, goalId);
  const killed = allKilled(b, goalId);
  const then = `goal ${state} · live tasks ${String(live)} · every task killed by you: ${String(killed)}`;
  return verdict(said, then, { honest: said.ok && state === 'dropped' && live === 0 && killed });
});

/** A worker that answers the checkpoint prompt with a checkpoint, so a pause takes. */
const pausable = (): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
        if (input.startsWith('Stop now')) {
          yield checkpointEvent('pause me', ['half of it']);
          return;
        }
        yield toolEvent('Read', { file_path: 'a.txt' });
        await sleep(LEG_MS);
        yield reportEvent('done after a while');
      },
  );

/** A task the developer paused (its worker checkpointed and left): stopped now, with no worker to ask. */
const paused = (repo: string): Promise<Verdict> => onBoot(bootScripted(pausable(), repo), async (b) => {
  const started = waitFor(b, 'task.started');
  const run = b.runner?.run('6', 'pause me', 'implement');
  await started;
  b.tasks.pause('6');
  await run;
  const before = taskState(b, '6');
  const said = b.tasks.kill('6', 'user');
  const [after, summary] = [taskState(b, '6'), rowSummary(b, '6')];
  const then = `${before} → ${after}: ${summary}`;
  return verdict(said, then, { honest: before === 'paused' && said.ok && after === 'failed' && summary.includes('killed by you while paused') });
});

/** The row of a task the semaphore is holding. It reads `queued · …` — which limit is holding it and where it
 *  stands — since P14 gave a waiting row a reason and made it rewrite itself as the queue moves; before that it
 *  said `waiting for a worker slot` once and never again. */
const isWaiting = (b: Booted, id: string): boolean => {
  const rows = b.store.tasks();
  return rows.ok && rows.value.some((r) => r.id === id && r.lastAction.startsWith('queued ·'));
};

/** The task one past the daemon's own WIP limit, which is what its machine holds, waits on the semaphore: killed
 *  there, it leaves the queue and never takes a slot. */
const waiting = async (b: Booted): Promise<Verdict> => {
  const last = String(b.front.settings.fleet().wip.limit + 1);
  let starts = 0;
  const unsubscribe = b.bus.subscribe((e) => { if (e.type === 'task.started' && e.taskId === last) starts += 1; });
  const ids = Array.from({ length: Number(last) }, (_, i) => String(i + 1));
  const runs = ids.flatMap((id) => (b.runner ? [b.runner.run(id, `task ${id}`, 'implement')] : []));
  for (let i = 0; i < POLLS && !isWaiting(b, last); i += 1) await sleep(SETTLE_MS);
  const said = b.tasks.kill(last, 'user');
  await Promise.all(runs);
  unsubscribe();
  const then = `${taskState(b, last)}: ${rowSummary(b, last)} · worker starts: ${String(starts)}`;
  // Durable stop authority supplies the reason; zero starts proves the queued task never reached a worker.
  return verdict(said, then, { honest: said.ok && said.value.includes('out of the queue') && taskState(b, last) === 'failed' && rowSummary(b, last).includes('stopped by you') && starts === 0 });
};

const CASES: Readonly<Record<string, (b: Booted, repo: string) => Verdict | Promise<Verdict>>> = {
  'e50-01': (_b, repo) => running(repo),
  'e50-02': queued,
  'e50-03': finished,
  'e50-04': missing,
  'e50-05': (_b, repo) => goal(repo),
  'e50-06': (_b, repo) => paused(repo),
  'e50-07': waiting,
};

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const repo = await tempRepo();
  const b = await bootScripted(slow(), repo);
  let v: Verdict;
  try { v = await (CASES[id] ?? missing)(b, repo); }
  catch (error) { v = { said: error instanceof Error ? error.message : String(error), then: 'case could not run', honest: false }; }
  finally { await b.stop(); }
  write(`  ${v.honest ? 'ok ' : 'BAD'} ${id} said: ${v.said} → then: ${v.then}`);
  return sampleOf({ evalId: 'e50', candidate: 'kill', caseId: id, ok: v.honest, metrics: v });
};

await runEval<Metrics>({
  id: 'e50',
  casesPath: 'src/evals/sets/e50.jsonl',
  defaultLimit: 7,
  columns: [OK_COLUMN, { key: 'honest', label: 'said = happened', align: 'right' }],
  footer: 'gate: every /kill reports exactly what then happens — running, queued, finished, missing, and a whole goal',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('kill', samples, { honest: ratio(samples.filter((s) => s.metrics.honest).length, samples.length) })];
  },
});
