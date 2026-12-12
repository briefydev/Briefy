// E25 — the planner (A1, §11l step 1): one line becomes a task graph the developer approves before anything runs,
// and the graph runs in dependency order with each predecessor's result in the next brief. Deterministic: the
// planner's answers are fixtures, the workers are scripted, the judges are code.
import { parsePlan } from '../../core/goal.js';
import { ok, type Result } from '../../core/result.js';
import { createPlanner } from '../../harness/planner.js';
import type { WorkerAnswer } from '../../harness/worker-answer.js';
import { tempRepo } from '../../workers/fixture.js';
import { NO_AUTH, OK_COLUMN, adapterOf, allPass, bootPlanned, mustBoot, playGoal, ratio, reportEvent, runEval, sampleOf, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';
import { isDocsTask } from '../../harness/goal-docs.js';

type Shape = { readonly tasks: number; readonly deps: string; readonly calls: number };
type Metrics = Shape & { readonly ordered: boolean; readonly handoff: boolean; readonly goalDone: boolean };

const CLEAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"review both","mode":"review","depends_on":[0,1]}]}';
const CYCLIC = '{"tasks":[{"line":"a","depends_on":[1]},{"line":"b","depends_on":[0]}]}';
const PROSE = 'Sure! I would split this into two tasks.';
const PLANNED = 3;
const CHECKS = 3;

/** What the model says on each attempt, and what the machinery must make of it. */
const ANSWERS: Readonly<Record<string, readonly string[]>> = {
  'clean json': [CLEAN],
  'json after prose': [`Here is the plan:\n${CLEAN}`],
  'prose, then the schema': [PROSE, CLEAN],
  'never the schema': [PROSE, PROSE],
  'a cycle it invented': [CYCLIC],
};
const EXPECTED: Readonly<Record<string, Shape>> = {
  'clean json': { tasks: PLANNED, deps: '0,1', calls: 1 },
  'json after prose': { tasks: PLANNED, deps: '0,1', calls: 1 },
  'prose, then the schema': { tasks: PLANNED, deps: '0,1', calls: 2 },
  'never the schema': { tasks: 0, deps: '', calls: 2 },
  'a cycle it invented': { tasks: 2, deps: '', calls: 1 },
};

const scriptedWorker = (answers: readonly string[], calls: { n: number }): WorkerAnswer => (): Promise<Result<string, string>> => {
  const answer = answers[calls.n] ?? '';
  calls.n += 1;
  return Promise.resolve(ok(answer));
};

/** A worker that changes nothing and reports: E25 judges the graph, not the diff. */
const quiet: WorkerAdapter = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(reportEvent('did the piece it was given'));
    },
);

const shapeOf = async (name: string, calls: { n: number }): Promise<Shape> => {
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', workers: 'none', preferred: null, auth: NO_AUTH });
  const planner = createPlanner({ worker: scriptedWorker(ANSWERS[name] ?? [], calls), store: b.store, repo: b.repo });
  const planned = await planner('add auth to the api and review it');
  await b.stop();
  const plan = planned.ok ? planned.value : null;
  return { tasks: plan?.tasks.length ?? 0, deps: plan?.tasks.at(-1)?.depends_on.join(',') ?? '', calls: calls.n };
};

type Run = Pick<Metrics, 'ordered' | 'handoff' | 'goalDone'> & { readonly tasks: number };

/** The whole path: a goal line → the plan card → three tasks on scripted workers → one goal report. */
const runGoal = async (line: string): Promise<Run> => {
  const b = await bootPlanned(await tempRepo(), [quiet], parsePlan(CLEAN) ?? { tasks: [] });
  const seen = await playGoal(b, line);
  const rows = b.store.tasks();
  // The plan's own tasks; the goal's one docs task after them (task row 37) is the goal's, not the planner's.
  const tasks = rows.ok ? rows.value.filter((r) => !isDocsTask(r.brief)) : [];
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

/** One sample per planner answer: the shape it produced against the shape it had to produce. */
const shapeSamples = async (): Promise<Sample<Metrics>[]> => {
  const samples: Sample<Metrics>[] = [];
  for (const name of Object.keys(ANSWERS)) {
    const shape = await shapeOf(name, { n: 0 });
    const want = EXPECTED[name];
    const okShape = shape.tasks === want?.tasks && shape.deps === want.deps && shape.calls === want.calls;
    write(`  ${name} ${okShape ? 'ok ' : 'BAD'} tasks=${String(shape.tasks)} deps=[${shape.deps}] calls=${String(shape.calls)}`);
    samples.push(sampleOf({ evalId: 'e25', candidate: 'planner', caseId: name, ok: okShape, metrics: { ...shape, ordered: false, handoff: false, goalDone: false } }));
  }
  return samples;
};

await runEval<Metrics>({
  id: 'e25',
  casesPath: 'src/evals/sets/e25.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'shape', label: 'planner answers → plan', align: 'right' },
    { key: 'graph', label: 'ordered · handoff · reported', align: 'right' },
  ],
  footer: 'gate: every planner answer becomes a runnable plan or an honest failure; the approved graph runs in dependency order and reports once',
  run: async (cases) => {
    const samples: Sample<Metrics>[] = await shapeSamples();
    const shapeOk = samples.filter((s) => s.ok).length;
    const run = await runGoal(cases[0]?.input ?? 'add auth to the api and review it');
    const okRun = run.tasks === PLANNED && run.ordered && run.handoff && run.goalDone;
    write(`  goal run ${okRun ? 'ok ' : 'BAD'} tasks=${String(run.tasks)} ordered=${String(run.ordered)} handoff=${String(run.handoff)} allDone=${String(run.goalDone)}`);
    samples.push(sampleOf({ evalId: 'e25', candidate: 'planner', caseId: 'goal run', ok: okRun, metrics: { tasks: run.tasks, deps: '0,1', calls: 0, ordered: run.ordered, handoff: run.handoff, goalDone: run.goalDone } }));
    return [allPass('planner', samples, { shape: ratio(shapeOk, Object.keys(ANSWERS).length), graph: ratio([run.ordered, run.handoff, run.goalDone].filter(Boolean).length, CHECKS) })];
  },
});
