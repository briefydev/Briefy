// E25 — a goal of linked tasks (A1, §11l step 1; wave 7): the pieces the chat listed become a task graph the developer
// approves before anything runs, and the graph runs in dependency order with each predecessor's result in the next
// brief. Deterministic: the list is a fixture, the workers are scripted, the judges are code.
import { parsePlan } from '../../core/goal.js';
import { tempRepo } from '../../workers/fixture.js';
import { OK_COLUMN, adapterOf, allPass, bootPlanned, playGoal, ratio, reportEvent, runEval, sampleOf, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly tasks: number; readonly ordered: boolean; readonly handoff: boolean; readonly goalDone: boolean };

const CLEAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"review both","mode":"review","depends_on":[0,1]}]}';
const PLANNED = 3;
const CHECKS = 3;

/** A worker that changes nothing and reports: E25 judges the graph, not the diff. */
const quiet: WorkerAdapter = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(reportEvent('did the piece it was given'));
    },
);


/** The whole path: the chat's list → the plan card → three tasks on scripted workers → one goal report. */
const runGoal = async (line: string): Promise<Metrics> => {
  const b = await bootPlanned(await tempRepo(), [quiet]);
  const seen = await playGoal(b, line, parsePlan(CLEAN) ?? { tasks: [] });
  const rows = b.store.tasks();
  const tasks = rows.ok ? rows.value : [];
  const last = tasks.at(-1);
  const startedLast = seen.indexOf(`started:${last?.id ?? ''}`);
  const doneFirst = seen.indexOf(`done:${tasks[0]?.id ?? ''}`);
  await b.stop();
  return {
    tasks: tasks.length,
    ordered: doneFirst >= 0 && startedLast > doneFirst,
    handoff: last?.brief.includes('Already done for this goal:') === true,
    goalDone: tasks.every((r) => r.state === 'done'),
  };
};

await runEval<Metrics>({
  id: 'e25',
  casesPath: 'src/evals/sets/e25.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'graph', label: 'ordered · handoff · reported', align: 'right' },
  ],
  footer: 'gate: the approved list runs as linked tasks in dependency order and reports once',
  run: async (cases) => {
    const run = await runGoal(cases[0]?.input ?? 'add auth to the api and review it');
    const okRun = run.tasks === PLANNED && run.ordered && run.handoff && run.goalDone;
    write(`  goal run ${okRun ? 'ok ' : 'BAD'} tasks=${String(run.tasks)} ordered=${String(run.ordered)} handoff=${String(run.handoff)} allDone=${String(run.goalDone)}`);
    const samples = [sampleOf({ evalId: 'e25', candidate: 'linked tasks', caseId: 'goal run', ok: okRun, metrics: run })];
    return [allPass('linked tasks', samples, { graph: ratio([run.ordered, run.handoff, run.goalDone].filter(Boolean).length, CHECKS) })];
  },
});
