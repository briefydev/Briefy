// User flow: a goal run to its end — clean, failed, parked, wedged or restarted under — always reaches an exit.
// E47 — goal exits (M11.5, plan §0f): every state a goal can be in reaches an exit. A goal that runs clean is
// done; one whose task fails waits on that task (plan step 3, 2026-10-13: its exits a resume and a /kill); one parked
// at its ceiling comes back when a task of it moves; one that is
// wedged stops on /kill; one the daemon was restarted under is picked up and reported. A goal with no exit was
// "the goals are broken" in the Reference §16.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plan } from '../../core/goal.js';
import { sleep } from '../../core/time.js';
import type { Booted } from '../../harness/boot.js';
import { tempRepo } from '../../workers/fixture.js';
import { GOAL_MET, OK_COLUMN, adapterOf, allPass, bootOn, bootPlanned, goalStateOf as goalState, playGoal, ratio, reportEvent, runEval, sampleOf, sequential, toolEvent, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';
import { isDocsTask } from '../../harness/goal-docs.js';
import { BUDGET } from '../../core/budgets.js';
import { waitsOn } from '../../harness/goal-block.js';

type Metrics = { readonly exit: string; readonly path: string };

const LEG_MS = 400;
const SETTLE_MS = 250;
const POLLS = 60;
/** Enough billed money to cross the goal's ceiling: past `BUDGET.perGoalUsd`. It was half a context window until task
 *  row 75 took that line away, and a goal's token line is past its task's own kill (`KILL.maxTaskTokens`), so one
 *  task can only cross it by being stopped first. */
const PAST_BY_USD = 5;
const HEAVY_USD = BUDGET.perGoalUsd + PAST_BY_USD;
const HEAVY_CONTEXT = 150_000;
const TERMINAL: ReadonlySet<string> = new Set(['done', 'failed', 'dropped', 'merged']);
/** A goal waiting on a task of its that stopped (plan step 3): at rest, its exits a resume and a /kill, read as its state. */
const WAITING = 'waiting';
const RESTS: ReadonlySet<string> = new Set([...TERMINAL, WAITING]);
const exitOf = (b: Booted, id: string): string => {
  const goals = b.store.goals();
  return waitsOn(goals.ok ? (goals.value.find((g) => g.id === id) ?? null) : null) ? WAITING : goalState(b, id);
};
const PLAN: Plan = { tasks: [{ line: 'first', mode: 'implement', depends_on: [] }, { line: 'second', mode: 'implement', depends_on: [0] }] };
/** A goal ends done only once a reviewer finds it met (S248); here that reviewer is scripted, as the workers are. */
const JUDGE = [GOAL_MET];

type Behaviour = 'clean' | 'failing' | 'heavy' | 'slow';

const worker = (how: Behaviour): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        if (how === 'slow') await sleep(LEG_MS);
        yield toolEvent('Edit', { file_path: 'goal.txt' });
        if (how === 'failing') {
          yield { type: 'error', message: 'the worker fell over' };
          return;
        }
        if (how === 'heavy') yield { type: 'usage', usage: { input: HEAVY_CONTEXT, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: HEAVY_CONTEXT, costUsd: HEAVY_USD, window: null, model: null };
        yield reportEvent('done');
      },
  );

const untilGoalTerminal = async (b: Booted, id: string): Promise<string> => {
  for (let i = 0; i < POLLS; i += 1) {
    if (RESTS.has(exitOf(b, id))) return exitOf(b, id);
    await sleep(SETTLE_MS);
  }
  return exitOf(b, id);
};

/** The plan card's second answer: approved, with the dial at manual. The first runs the crew unattended, which is
 *  full-auto, and full-auto asks nobody about a ceiling (the owner, 2026-09-14) — so a goal approved that way decides
 *  its own overrun and never parks on one. Every case here is about the ceiling's card, so every plan is approved so. */
const ASK_ME = '2';

/** Approve the card; answer the ceiling question as told — `answers` is consumed in order, the last one repeats. */
const answerCards = (b: Booted, ...answers: ('y' | 'n')[]): void => {
  b.bus.subscribe((e) => {
    if (e.type !== 'question.asked') return;
    if (e.kind === 'plan') {
      b.asker.answer(e.questionId, ASK_ME);
      return;
    }
    const next = answers.length > 1 ? answers.shift() : answers[0];
    b.asker.answer(e.questionId, e.text.includes('Carry on') ? (next ?? 'y') : 'y');
  });
};

/** A goal played to its report with workers that behave one way. */
const played = async (repo: string, how: Behaviour): Promise<Metrics> => {
  const b = await bootPlanned(repo, [worker(how)], PLAN, JUDGE);
  const seen = await playGoal(b, 'first, then second');
  const exit = exitOf(b, 'g1');
  await b.stop();
  return { exit, path: seen.join(' · ') };
};

const clean = (repo: string): Promise<Metrics> => played(repo, 'clean');
const failing = (repo: string): Promise<Metrics> => played(repo, 'failing');

/** `awaiting` is two things: a plan card that is still up (`plan-card.ts`) and a goal parked at its ceiling
 *  (`goals.ts withinBudget`). Every case here means the second. Only the park writes a summary, so that is what
 *  tells them apart — without it these cases were a race against whether a card was answered inside one 250 ms
 *  poll, and any slowdown anywhere in a goal's approval read a carded goal as a parked one (E5, 2026-09-12). */
const parked = (b: Booted, id: string): boolean => {
  const goals = b.store.goals();
  const row = goals.ok ? goals.value.find((g) => g.id === id) : undefined;
  return row?.state === 'awaiting' && row.summary.startsWith('parked');
};

const reached = (b: Booted, id: string, state: string): boolean => (state === 'awaiting' ? parked(b, id) : goalState(b, id) === state);

/** File the goal, answer its cards as told, and wait for it to reach a state. */
const planUntil = async (b: Booted, ceiling: 'y' | 'n', state: string, then: 'y' | 'n' = ceiling): Promise<string> => {
  answerCards(b, ceiling, then);
  const planned = b.tasks.plan('first, then second');
  const goalId = planned.ok ? planned.value.goalId : '';
  for (let i = 0; i < POLLS && !reached(b, goalId, state); i += 1) await sleep(SETTLE_MS);
  return goalId;
};

/** Parked at its ceiling after the first task, then a task of it is resumed: the goal must come back and finish. */
const parkedThenResumed = async (repo: string): Promise<Metrics> => {
  const b = await bootPlanned(repo, [worker('heavy')], PLAN, JUDGE);
  // Parked with `n`; after the resume the ceiling is asked again (R20 review, M2) and the answer is `y`.
  const goalId = await planUntil(b, 'n', 'awaiting', 'y');
  const parkedAt = goalState(b, goalId);
  const resumed = await b.tasks.resume('2');
  const exit = await untilGoalTerminal(b, goalId);
  await b.stop();
  return { exit, path: `parked as ${parkedAt} · resume #2 ${resumed.ok ? 'ok' : resumed.error} · ${exit}` };
};

const killed = async (repo: string): Promise<Metrics> => {
  const b = await bootPlanned(repo, [worker('slow')], PLAN, JUDGE);
  const goalId = await planUntil(b, 'y', 'running');
  const said = b.tasks.kill(goalId);
  const exit = await untilGoalTerminal(b, goalId);
  await b.stop();
  return { exit, path: `${said.ok ? said.value : said.error} · ${exit}` };
};

/** A goal parked under one daemon, picked up by the next: the store on disk is what survives, the exit is a report. */
const restarted = async (repo: string): Promise<Metrics> => {
  const db = join(await mkdtemp(join(tmpdir(), 'briefy-e47-')), 'store.sqlite');
  const boot = (): Promise<Booted> => bootOn(repo, db, [worker('heavy')], { planner: () => Promise.resolve({ ok: true, value: PLAN }), supervisor: JUDGE });
  const first = await boot();
  const goalId = await planUntil(first, 'n', 'awaiting', 'n');
  const before = goalState(first, goalId);
  await first.stop();
  // The next daemon: the goal has tasks on the board, so it is a parked goal, not a card — never re-carded, and
  // never quietly run past the ceiling either: it stays parked until a task of it is resumed (R20 review, M3).
  const second = await boot();
  answerCards(second, 'y');
  await sleep(SETTLE_MS);
  const stillParked = parked(second, goalId);
  await second.tasks.resume('2');
  const after = await untilGoalTerminal(second, goalId);
  const rows = second.store.tasks();
  // The plan's own tasks, not a review the loop may file nor the goal's one docs task (task row 37): refiling would
  // double them.
  const tasks = rows.ok ? rows.value.filter((r) => r.goalId === goalId && r.reviewOf === null && !isDocsTask(r.brief)).length : -1;
  await second.stop();
  return { exit: stillParked ? after : 'ran-past-the-ceiling', path: `${before} before the restart · still parked after it: ${String(stillParked)} · ${String(tasks)} tasks on the board (not refiled) · resumed #2 · ${after}` };
};

const CASES: Readonly<Record<string, { readonly play: (repo: string) => Promise<Metrics>; readonly exit: string | null }>> = {
  'e47-01': { play: clean, exit: 'done' },
  'e47-02': { play: failing, exit: WAITING },
  'e47-03': { play: parkedThenResumed, exit: null },
  'e47-04': { play: killed, exit: 'dropped' },
  'e47-05': { play: restarted, exit: null },
};
/** More rows than the plan filed means a restart refiled them. */
const REFILED = /\b[3-9] tasks on the board/u;

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const c = CASES[id] ?? CASES['e47-01'];
  const m = c === undefined ? { exit: '', path: 'no such case' } : await c.play(await tempRepo());
  const expected = c?.exit ?? null;
  const ok = expected === null ? RESTS.has(m.exit) && !REFILED.test(m.path) : m.exit === expected;
  write(`  ${ok ? 'ok ' : 'BAD'} ${id} exit=${m.exit} · ${m.path}`);
  return sampleOf({ evalId: 'e47', candidate: 'goals', caseId: id, ok, metrics: m });
};

await runEval<Metrics>({
  id: 'e47',
  casesPath: 'src/evals/sets/e47.jsonl',
  defaultLimit: 5,
  columns: [OK_COLUMN, { key: 'exits', label: 'states with an exit', align: 'right' }],
  footer: 'gate: clean → done · a failing task → its goal waits on it · parked → back and reported · /kill → dropped · restarted → reported, tasks not refiled',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('goals', samples, { exits: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
