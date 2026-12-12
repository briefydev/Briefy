// What the planner is told (the owner's speed drive, 2026-09-25): never to hand a worker what only Briefy can do —
// the repo, a push, a PR, its video, a server left running — and, below `high`, to plan parts that run at once.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requiredTask } from '../memory/task-completion.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASIDE_INPUT, KILL } from '../core/budgets.js';
import { createBus } from '../core/events.js';
import { parsePlan, type Plan } from '../core/goal.js';
import { err, ok } from '../core/result.js';
import { parseBriefLine } from '../core/intent.js';
import { approxTokens } from '../core/tokens.js';
import { openStore, type GoalRow } from '../memory/store.js';
import { fixtureRepo, until } from '../workers/fixture.js';
import { emptyCheckpoint, emptyReport, type Finding } from '../workers/report.js';
import type { Effort } from './effort.js';
import { bootHarness, freshStore, goalRunnerOn, noTasks, reportDone, type TestHarness } from './fixture.js';
import { delegate } from '../tools/delegate.js';
import { toolCtx } from '../tools/fixture.js';
import { landedTask } from '../memory/fixture.js';
import { delegated } from './delegated.js';
import { ownedPlans } from './tell-card.js';
import * as worktree from '../workers/worktree.js';
import { createGoalPlanning } from './goal-planning.js';
import { GOAL_FILES_LINE } from './goal-waits.js';
import type { PlanCard } from './plan-card.js';
import { createPlanner, oneChain, takeTurns, unneeded, type Once, type Planner } from './planner.js';
import { expandSpec } from './spec-expand.js';
import { ownCallsInWorkers, type OwnCallsWord } from '../core/config.js';
import { answerEvents, answerLease, answerRunner, answerStandins, fakeCompletionTree, workerReplies } from './model-fixture.js';
import { fakeDone } from './completion-fixture.js';
import { approveGoal } from './accepted-goal-fixture.js';
import type { WorkerAnswer } from './worker-answer.js';
import { CROWDED, toolEvent } from '../evals/kit.js';
import type { WorkerEvent } from '../workers/adapter.js';
import * as verify from './verify.js';
import * as head from '../workers/head.js';
import * as progress from './progress.js';
import { pausedOutcome } from './legs.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { signaturesOf } from './root-cause.js';
import { tellGoal } from './tell-anywhere.js';
import { CHECKPOINT_PROMPT } from '../workers/report.js';

const PLAN = '{"tasks":[{"line":"lay down the skeleton","mode":"implement","depends_on":[],"adapter":null}]}';

/** A goal's row as the store has it now, for `createGoalPlanning`'s `rowOf`. */
const goalRowOf = (store: ReturnType<typeof freshStore>, id: string) => (): GoalRow | null => {
  const rows = store.goals();
  return rows.ok ? rows.value.find((g) => g.id === id) ?? null : null;
};

const startInvestigation = async (h: TestHarness, planner: Planner, goal: string) => {
  const session = goalRunnerOn(h, { planner, plan: null, answer: 'y', profile: 'full-auto' });
  session.goals.plan(goal);
  await vi.waitFor(() => { expect(session.started).toHaveLength(1); });
  const investigation = session.started[0];
  if (investigation === undefined) throw new Error('no investigation was started');
  return { session, investigation };
};

// Representative coverage of #2079's supplied shape; the original payload is unavailable.
const FINDINGS: readonly Finding[] = [
  { path: 'src/evals/sets/e44.jsonl', line: 1, severity: 'must-fix', claim: 'Row B conflicts: the independent replay oracle must stay, but this row requires deleting it.' },
  { path: 'src/harness/planner.ts', line: 43, severity: 'must-fix', claim: 'The prompt asks for "file:line" and its quote.' },
  { path: 'src/harness/goal-planning.ts', line: 118, severity: 'must-fix', claim: 'Backslashes such as C:\\work\\briefy are escaped in JSON.' },
  { path: 'src/harness/planner.ts', line: 269, severity: 'must-fix', claim: 'A finding can span lines:\nkeep the second line intact.' },
  { path: 'src/harness/planner.ts', line: 212, severity: 'must-fix', claim: 'A carry composed from separate fields is refused.' },
  { path: 'src/harness/planner.ts', line: 318, severity: 'must-fix', claim: 'A known finding should be accepted on the first answer.' },
  { path: 'src/harness/goal-planning.ts', line: 109, severity: 'must-fix', claim: 'Expand references before saving the plan.' },
  { path: 'src/harness/planner.test.ts', line: 159, severity: 'nit', claim: 'Keep the owner’s words and worker rules beside the findings.' },
];
const FINDING_TEXTS = [
  'must-fix src/evals/sets/e44.jsonl:1 — Row B conflicts: the independent replay oracle must stay, but this row requires deleting it.',
  'must-fix src/harness/planner.ts:43 — The prompt asks for "file:line" and its quote.',
  'must-fix src/harness/goal-planning.ts:118 — Backslashes such as C:\\work\\briefy are escaped in JSON.',
  'must-fix src/harness/planner.ts:269 — A finding can span lines:\nkeep the second line intact.',
  'must-fix src/harness/planner.ts:212 — A carry composed from separate fields is refused.',
  'must-fix src/harness/planner.ts:318 — A known finding should be accepted on the first answer.',
  'must-fix src/harness/goal-planning.ts:109 — Expand references before saving the plan.',
  'nit src/harness/planner.test.ts:159 — Keep the owner’s words and worker rules beside the findings.',
] as const;

/** Both existing sources, with their actual invocations checked at the point the caller accepts an answer. */
const replyingPlanner = (h: Pick<TestHarness, 'store' | 'bus'>, o: { readonly word: OwnCallsWord; readonly answers: readonly string[]; readonly effort?: Effort; readonly firstError?: string }) => {
  const once = vi.fn<Once>();
  const { run, worker } = workerReplies(h, o.answers);
  if (o.firstError !== undefined) {
    once.mockResolvedValueOnce(err(o.firstError));
    run.mockResolvedValueOnce(err(o.firstError));
  }
  for (const answer of o.answers) once.mockResolvedValueOnce(ok(answer));
  const planner = createPlanner({ once, store: h.store, repo: '', effort: () => o.effort ?? 'high', ownCalls: () => o.word === 'on', worker });
  const prompts = (): readonly string[] => o.word === 'on' ? run.mock.calls.map((c) => c[1]) : once.mock.calls.map((c) => c[0]);
  return {
    planner, prompts,
    clear: (): void => { once.mockClear(); run.mockClear(); },
    called: (times: number): string => {
      expect(once).toHaveBeenCalledTimes(o.word === 'off' ? times : 0);
      expect(run).toHaveBeenCalledTimes(o.word === 'on' ? times : 0);
      return prompts()[0] ?? '';
    },
  };
};

/** The saved plan and card event must both hold full text, including the raw escaped characters and newline. */
const expectExpandedFollowup = (h: TestHarness, literal: string, rule: string): void => {
  const goals = h.store.goals();
  if (!goals.ok) throw goals.error;
  const saved = parsePlan(goals.value[0]?.plan);
  const carries = [FINDING_TEXTS[0], literal, ...FINDING_TEXTS.slice(1)];
  expect(saved?.tasks[0]).toEqual({ line: 'Build row A receiving coverage', mode: 'implement', files: ['src/evals/sets/e44.jsonl'], depends_on: [], adapter: null, carries, rules: [rule] });
  const card = h.seen.findLast((e) => e.type === 'goal.planned');
  if (card?.type !== 'goal.planned') throw new Error('no plan card was presented');
  expect(card.tasks[0]?.carries).toEqual(carries);
  expect(card.tasks[0]?.rules).toEqual([rule]);
};

/** The prompts the planner sends on the dial at `effort` (its last as `prompt`), and the plan it makes of `answer` — or
 *  of each answer in turn, the last repeated. */
const planned = async (effort: Effort, answer: string | readonly string[] = PLAN): Promise<{ readonly prompt: string; readonly prompts: readonly string[]; readonly plan: Plan | null }> => {
  const answers = typeof answer === 'string' ? [answer] : answer;
  const prompts: string[] = [];
  const planner = createPlanner({ once: (p) => { prompts.push(p); return Promise.resolve(ok(answers[Math.min(prompts.length, answers.length) - 1] ?? '')); }, store: freshStore(), repo: '', effort: () => effort });
  const made = await planner('build an admin dashboard');
  return { prompt: prompts.at(-1) ?? '', prompts, plan: made.ok ? made.value : null };
};
const asked = async (effort: Effort): Promise<string> => (await planned(effort)).prompt;

// The owner, 2026-10-23: the chat sat blank ~50 s while a goal planned, and its card listed 1 to 3 while each line said
// "uses task 0's result". The planner is told the card's number now, and a line is taken as written (2026-12-12).
describe('the planner while it plans', () => {
  it.each(['investigate', 'review'] as const)('checkpoints a told %s answer and delivers messages once without cancelling it', async (mode) => {
    const h = bootHarness();
    const gate = answerStandins();
    fakeCompletionTree({ cwd: '/stand-in' });
    const inputs: string[] = [];
    const report = emptyReport({ notes: PLAN });
    const send = answerEvents(inputs, (input, turn) => [
      toolEvent('Read', { file_path: 'uploader.ts' }),
      turn === 1 ? { type: 'error', message: 'interrupted' } : { type: 'output', output: input.startsWith(CHECKPOINT_PROMPT) ? emptyCheckpoint({ goal: 'Ship uploader', remaining: ['Check retries'] }) : report },
    ]);
    const lease = answerLease(send, mode);
    const { runner, compile } = answerRunner(h, lease);
    const messages = ['Keep filenames intact.', 'Keep exponential backoff.'];
    h.bus.subscribe((e) => {
      if (e.type !== 'worker.tool') return;
      const text = messages[inputs.length - 1];
      if (text !== undefined) expect(runner.tell('1', text).ok).toBe(true);
    });
    try {
      expect(await runner.run('1', 'Read the code and plan the uploader', mode, { answer: true })).toEqual(ok(report));
      expect(inputs).toHaveLength(3);
      expect(inputs[1]).toBe(CHECKPOINT_PROMPT);
      expect(inputs[2]).toContain('Check retries');
      expect(inputs[2]).toContain('## from the user\n- Keep filenames intact.\n- Keep exponential backoff.');
      for (const text of messages) expect(inputs[2]?.split(text)).toHaveLength(2);
      expect(lease.worker.interrupt).toHaveBeenCalledTimes(1);
      expect(h.seen.filter((e) => e.type === 'task.told')).toHaveLength(2);
      expect(h.seen.filter((e) => e.type === 'task.failed')).toEqual([]);
      expect(gate).toHaveBeenCalledTimes(1);
      expect(gate.mock.calls[0]?.[0].mode).toBe('review');
      expect(compile).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); h.store.close(); }
  });

  // 'paused': an update paused the turn and it ended in the vendor's words for being cut (g166's planner, 2026-10-28 13:12).
  it.each(['report', 'checkpoint', 'error', 'changed files', 'paused', 'killed'] as const)('uses its existing pool and slot for read-only work and checkpoints, %s', async (shape) => {
    const h = bootHarness();
    const report = emptyReport({ summary: 'Read the code', notes: PLAN });
    answerStandins();
    fakeCompletionTree({ cwd: '/stand-in' });
    const follow = vi.spyOn(head, 'followHead').mockReturnValue({ stop: () => Promise.resolve() });
    const poll = vi.spyOn(progress, 'watchProgress').mockReturnValue({ stop: () => undefined, history: () => [] });
    let pause = (): void => undefined;
    const send = vi.fn(async function* (): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve({ type: 'usage', usage: { input: 12, output: 3, cacheRead: 2, cacheWrite: 0 }, costUsd: 0, contextTokens: 14, model: null, window: null } satisfies WorkerEvent);
      if (['paused', 'killed'].includes(shape)) pause();
      if (shape === 'error' || shape === 'paused') yield { type: 'error', message: shape === 'error' ? 'read refused' : 'error_during_execution: [ede_diagnostic] result_type=user' };
      else yield { type: 'output', output: shape === 'checkpoint' && send.mock.calls.length === 1 ? emptyCheckpoint({ goal: 'Read code', remaining: ['Finish reading'] }) : report };
    });
    const gate = vi.spyOn(verify, 'verifyWorktree').mockResolvedValue({ passed: shape !== 'changed files', checks: [{ name: 'changed nothing', ok: shape !== 'changed files', evidence: 'a file was edited' }] });
    const lease = answerLease(send);
    const { runner, acquire, park, slots, compile } = answerRunner(h, lease);
    pause = () => { if (shape === 'killed') runner.kill('1', '/kill'); else runner.pause('1', FOR_AN_UPDATE); };
    const takeSlot = vi.spyOn(slots, 'rejoin');
    const freeSlot = vi.spyOn(slots, 'release');
    try {
      const answer = await runner.run('1', 'Read src/x/frames.html.\n  Keep literal `$word` and 雪.\n', 'investigate', { answer: true, assignmentReason: 'codex:gpt-6-sol — configured reviewer; no writer used this model' });
      // The stand-in reader's route declares no controls (`capabilityNamed`): its request's first start on it says so.
      const advisory = 'its request’s 3.5M-token allowance cannot hold codex: it reports no usage, so only what its request already spent stops a new step';
      expect(h.seen.find((e) => e.type === 'task.started')).toMatchObject({ reason: `the existing reader · codex:gpt-6-sol — configured reviewer; no writer used this model · warm prefix · ${advisory}` });
      expect(takeSlot).toHaveBeenCalledTimes(1);
      expect(freeSlot).toHaveBeenCalledTimes(1);
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(acquire.mock.calls[0]?.[0]).toMatchObject({ taskId: '1', mode: 'investigate', answer: true, brief: 'Read src/x/frames.html.\n  Keep literal `$word` and 雪.\n' });
      expect(acquire.mock.calls[0]?.[0].commit?.brief).toMatch(/^[0-9a-f]{8}\.[0-9a-f]{16}$/u);
      expect(park).toHaveBeenCalledExactlyOnceWith(lease);
      expect(slots.state()).toMatchObject({ taken: 0, waiting: 0 });
      expect(compile).not.toHaveBeenCalled();
      expect(follow).not.toHaveBeenCalled();
      expect(poll).not.toHaveBeenCalled();
      const turns = ['checkpoint', 'paused'].includes(shape) ? 2 : 1;
      expect(send).toHaveBeenCalledTimes(turns);
      expect(gate).toHaveBeenCalledTimes(['report', 'checkpoint', 'changed files'].includes(shape) ? 1 : 0);
      if (['report', 'checkpoint'].includes(shape)) {
        expect(answer).toEqual(ok(report));
        expect(gate.mock.calls[0]?.[0]).toMatchObject({ mode: 'review', base: 'base', report });
      } else expect(answer).toEqual(err(new Map([['error', 'read refused'], ['paused', pausedOutcome(FOR_AN_UPDATE)], ['killed', 'killed by you: stopped with /kill'], ['changed files', 'changed nothing: a file was edited']]).get(shape)));
      if (shape === 'killed') {
        const endings = h.seen.filter((e) => e.type === 'task.failed');
        expect(endings).toMatchObject([{ taskId: '1', message: 'killed by you: stopped with /kill' }]);
        expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'failed', summary: 'killed by you: stopped with /kill' } });
        expect(endings.flatMap(signaturesOf)).toEqual([]);
      }
      const usage = h.store.usage({ taskId: '1' });
      expect(usage.ok && usage.value.map((u) => [u.input, u.output, u.cacheRead])).toEqual(Array.from({ length: turns }, () => [12, 3, 2]));
    } finally { vi.restoreAllMocks(); }
  });

  it('keeps explicit kill effective for an answer at a tool boundary', async () => {
    const h = bootHarness();
    answerStandins();
    const gate = vi.spyOn(verify, 'verifyWorktree');
    const send = vi.fn(async function* (): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(toolEvent('Read'));
      yield { type: 'error', message: 'interrupted' };
    });
    const lease = answerLease(send);
    const { runner } = answerRunner(h, lease);
    h.bus.subscribe((e) => { if (e.type === 'worker.tool') expect(runner.kill('1').ok).toBe(true); });
    try {
      expect(await runner.run('1', 'Plan the uploader', 'investigate', { answer: true })).toEqual(err(expect.stringContaining('killed by you')));
      expect(send).toHaveBeenCalledTimes(1);
      expect(lease.worker.interrupt).toHaveBeenCalledTimes(1);
      expect(gate).not.toHaveBeenCalled();
      expect(h.seen.filter((e) => e.type === 'task.failed')).toHaveLength(1);
    } finally { vi.restoreAllMocks(); h.store.close(); }
  });

  it('rotates an answer with the full request, checkpoint and tells without a handoff file', async () => {
    const h = bootHarness();
    answerStandins();
    fakeCompletionTree({ cwd: '/stand-in' });
    vi.spyOn(verify, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [] });
    const request = 'Goal: Ship uploader\nDone when: retries work\nConstraint: preserve API';
    const report = emptyReport({ notes: PLAN });
    const inputs: string[] = [];
    const send = answerEvents(inputs, (_input, turn) => [turn === 1 ? CROWDED : { type: 'output', output: emptyCheckpoint({ goal: 'Ship uploader', done: ['Read routes'], remaining: ['Check retries'] }) }]);
    const first = answerLease(send);
    const nextInputs: string[] = [];
    const next = answerLease(async function* (input) { nextInputs.push(input); yield await Promise.resolve({ type: 'output', output: report } satisfies WorkerEvent); });
    const { runner, rotate } = answerRunner(h, first);
    rotate.mockResolvedValue(ok({ ...next, worker: { ...next.worker, id: 'next-reader' } }));
    h.bus.subscribe((e) => { if (e.type === 'worker.rotated') expect(runner.tell('1', 'Retain filenames.').ok).toBe(true); });
    try {
      expect(await runner.run('1', request, 'investigate', { answer: true })).toEqual(ok(report));
      expect(inputs).toHaveLength(2);
      expect(rotate).toHaveBeenCalledTimes(1);
      expect(nextInputs).toHaveLength(1);
      for (const text of [request, 'Read routes', 'Check retries', 'Retain filenames.']) expect(nextInputs[0]).toContain(text);
      expect(nextInputs[0]?.split('Retain filenames.')).toHaveLength(2);
    } finally { vi.restoreAllMocks(); h.store.close(); }
  });

  it.each([
    { word: 'off', directCalls: 1, workerCalls: 0, step: 'writing the plan' },
    { word: 'on', directCalls: 0, workerCalls: 1, step: 'reading the code and writing the plan' },
  ] as const)('says each step and numbers the plan from the selected source, own calls $word', async ({ word, directCalls, workerCalls, step }) => {
    const steps: string[] = [];
    const answer = JSON.stringify({ tasks: [
      { line: 'lay down the skeleton', mode: 'implement', depends_on: [], adapter: null },
      { line: "add the routes; uses task 0's result: its store.ts", mode: 'implement', depends_on: [0], adapter: null },
    ] });
    const h = bootHarness();
    const { run, worker } = workerReplies(h, [answer]);
    const once = vi.fn<Once>().mockResolvedValue(ok(answer));
    const planner = createPlanner({ once, store: h.store, repo: '', ownCalls: () => ownCallsInWorkers({ ownCalls: { '/repo': word } }, '/repo'), worker });
    const made = await planner('build a url shortener', 'Keep the existing links.', { step: (s) => steps.push(s) });
    expect(steps).toEqual(['reading the project card', step]);
    // A line is taken as written, never renumbered (the owner's pick, 2026-12-12).
    expect(made.ok && made.value.tasks.map((t) => t.line)).toEqual(['lay down the skeleton', "add the routes; uses task 0's result: its store.ts"]);
    expect(made.ok && made.value.tasks[1]?.depends_on).toEqual([0]);
    expect(once).toHaveBeenCalledTimes(directCalls);
    expect(run).toHaveBeenCalledTimes(workerCalls);
    const prompt = word === 'on' ? run.mock.calls[0]?.[1] : once.mock.calls[0]?.[0];
    expect(prompt).toContain("The owner's own words:\nKeep the existing links.");
    expect(prompt).toContain("The owner's own words follow the goal");
    if (word === 'on') {
      expect(run.mock.calls[0]?.slice(2)).toEqual(['investigate', { answer: true, taskAt: requiredTask(h.store, '1').at }]);
      expect(prompt).toContain('Do not edit files, commit, run checks, or delegate');
    }
  });

  it.each(['off', 'on'] as const)('scopes planner decisions to their stored goal, own calls %s', async (word) => {
    const h = bootHarness();
    const lines = ['Build the uploader.', 'Build the picker.'];
    const decisions = ['Keep upload retries bounded', 'Keep picker rows grouped'];
    const goals = lines.map((line, i) => {
      const goal = h.store.addGoal(line, '');
      const task = h.store.addTask(line, 'implement');
      if (!goal.ok) throw goal.error;
      if (!task.ok) throw task.error;
      h.store.updateTask(task.value, { goalId: goal.value, repo: '' });
      landedTask(h.store, task.value);
      const kept = h.store.insertMemory({
        text: decisions[i] ?? '', kind: 'decision', source: `task:${task.value}`, tags: [`goal:${goal.value}`],
        provenance: 'user', why: 'the owner accepted the decision after inspecting 3 cases',
      });
      if (!kept.ok) throw kept.error;
      for (let n = 0; n < 10; n += 1) h.store.confirmMemory(kept.value, null);
      h.store.insertMemory({ text: `Owner words for ${goal.value}`, kind: 'decision', tags: [`goal:${goal.value}`], why: 'the owner chose it' });
      return goal.value;
    });
    h.store.insertMemory({ text: 'Project uses TypeScript', kind: 'project' });
    const p = replyingPlanner(h, { word, answers: [PLAN, PLAN, PLAN, PLAN] });
    try {
      for (const i of [0, 1, 0]) {
        const made = await p.planner(lines[i] ?? '', '', { goalId: goals[i] ?? '' });
        expect(made.ok).toBe(true);
        const prompt = p.prompts().at(-1) ?? '';
        expect(prompt).toContain(decisions[i]);
        expect(prompt).toContain(`Owner words for ${goals[i] ?? ''}`);
        expect(prompt).not.toContain(decisions[1 - i]);
        expect(prompt).not.toContain(`Owner words for ${goals[1 - i] ?? ''}`);
        expect(prompt).toContain('Project uses TypeScript');
      }
      await p.planner('Build a standalone task.');
      const standalone = p.prompts().at(-1) ?? '';
      // Explicit goal tags keep each goal's accepted decisions out of standalone work too.
      for (const decision of decisions) expect(standalone).not.toContain(decision);
      for (const goal of goals) expect(standalone).not.toContain(`Owner words for ${goal}`);
    } finally { h.store.close(); }
  });

  it.each(['bad schema', 'empty plan', 'worker error'] as const)('keeps validation and failure handling for a worker’s %s', async (shape) => {
    const h = bootHarness();
    const { run, worker } = workerReplies(h, shape === 'empty plan' ? ['{"tasks":[]}'] : ['{}', PLAN]);
    if (shape === 'worker error') run.mockResolvedValueOnce(err('worker refused the request'));
    const once = vi.fn<Once>().mockResolvedValue(ok(PLAN));
    const planner = createPlanner({ once, ...h, ownCalls: () => true, worker });
    const made = await planner('build a url shortener');
    expect(once).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(shape === 'bad schema' ? 2 : 1);
    // The worker's own failure is the vendor call's error, the one a goal may read as a shut window (`goal-planning.ts`).
    if (shape === 'worker error') expect(made).toEqual({ ...err('worker refused the request'), vendor: true });
    else expect(made.ok && made.value.tasks.map((t) => t.line)).toEqual(shape === 'empty plan' ? [] : ['lay down the skeleton']);
    if (shape === 'bad schema') expect(run.mock.calls[1]?.[1]).toContain('That was not the schema. Answer with the JSON object only, no prose, no fences.');
  });
});

// g165's judge (12:53) and g166's planner (13:12), 2026-10-28: an update paused the turn, the caller read that as an
// answer, and each goal waited on a person; the next daemon plans or judges the goal again by itself.
describe('a planner whose worker an update paused', () => {
  it('never settles: the goal is left as it stands for the next daemon', async () => {
    const h = bootHarness();
    const { run, worker } = workerReplies(h, [PLAN]);
    run.mockResolvedValueOnce(err(pausedOutcome(FOR_AN_UPDATE)));
    const planner = createPlanner({ once: vi.fn<Once>(), ...h, ownCalls: () => true, worker });
    let settled = false;
    void planner('build a url shortener').then(() => { settled = true; });
    expect(await until(() => run.mock.calls.length === 1, 10_000)).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
  });
});

describe('the planner’s prompt', () => {
  it('never hands a worker the repo, a push, a PR, its video or a server — on every word of the dial', async () => {
    for (const effort of ['low', 'medium', 'high'] as const) {
      const prompt = await asked(effort);
      expect(prompt).toContain('never put any of that in a task line');
      expect(prompt).toContain('Each implement task becomes its own pull request');
      // 2026-09-25: "done when … served from dist/ and every route loads with no console errors" on every page.
      expect(prompt).toContain('Never make it depend on serving the app');
    }
  });

  it('plans a skeleton, then parts at once, below high; at high it orders work as it always did', async () => {
    expect(await asked('low')).toContain('make the first task (index 0) a small skeleton');
    expect(await asked('medium')).toContain('depends only on that first task');
    expect(await asked('high')).not.toContain('a small skeleton');
  });

  it('accepts an empty remaining-work answer without retrying it as a schema error', async () => {
    const result = await planned('high', '{"tasks":[]}');
    expect(result.plan).toEqual({ tasks: [] });
    expect(result.prompts).toHaveLength(1);
    expect(result.prompt).toContain('answer {"tasks":[]} if nothing remains');
  });

  it.each((['answered', 'failed', 'empty'] as const).flatMap((answer) => (['off', 'on'] as const).map((word) => ({ answer, word }))))('scopes an investigation and expands finding carries on the first follow-up answer, initial $answer, own calls $word (S256)', async ({ answer, word }) => {
    const h = bootHarness();
    const rule = 'If load is over 12, wait before a test run.';
    const literal = 'add receiving coverage before retiring standalone executions';
    const goal = `Investigate which prune rows can be built and how to split them (one task)\nConstraint: ${literal}\nConstraint: ${rule}\nDone when: receiving tests pass and standalone runs are retired`;
    const report = emptyReport({ summary: 'Rows A and C can be built; row B conflicts', notes: 'Split row A receiving coverage from row C standalone retirement.', findings: [...FINDINGS] });
    const initial = JSON.stringify({ tasks: [{ line: 'Investigate which prune rows can be built and how to split them', mode: 'investigate', carries: ['add receiving coverage before retiring standalone executions', 'receiving tests pass and standalone runs are retired'] }] });
    const split = JSON.stringify({ tasks: [{ line: 'Build row A receiving coverage', files: ['src/evals/sets/e44.jsonl'], carries: ['F1', literal, 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'], rules: [rule], adapter: null }, { line: 'Retire row C standalone executions after row A is reviewed and landed', depends_on: [0] }] });
    const first = answer === 'empty' ? '{"tasks":[]}' : initial;
    const source = replyingPlanner(h, { word, answers: answer === 'failed' ? [split] : [first, split], ...(answer === 'failed' ? { firstError: 'the planner could not answer' } : {}) });
    const { session: s, investigation } = await startInvestigation(h, source.planner, goal);
    try {
      const { taskId: investigationId, line: brief } = investigation;
      expect(brief).toContain("The goal's build constraints and Done when criteria apply to the follow-up build tasks");
      expect(brief).toContain('this investigation delivers a report');
      expect(brief).toContain('which rows or parts can be built, how to split them into build tasks');
      expect(brief).toContain("Code-changing requirements do not conflict with this investigation's no-code scope");
      expect(brief).toContain('a finding in the report, never a failed task');
      expect(brief).toContain('add receiving coverage before retiring standalone executions');
      expect(brief).toContain('receiving tests pass and standalone runs are retired');
      const specPrompts: string[] = [];
      const ask = (p: string) => {
        specPrompts.push(p);
        return Promise.resolve(ok(JSON.stringify({ accept: [{ when: 'this task is done', shall: 'receiving tests pass and standalone runs are retired' }], questions: [] })));
      };
      for (const rungs of [[], [{ name: 'cheapest', ask }]]) {
        const { spec } = await expandSpec(rungs, { line: brief, mode: 'investigate', size: { size: 'large', nothing: '' }, doneWhen: parseBriefLine(brief).doneWhen, checks: [], feedback: ['retire standalone executions'], lessons: [], card: '', nobodyAsked: true, ask: () => Promise.resolve([]) });
        const acceptance = [...spec.acceptance, ...spec.omissions].map((a) => a.shall);
        expect(acceptance).not.toContain('receiving tests pass and standalone runs are retired');
        expect(acceptance).not.toContain('retire standalone executions');
        expect(acceptance).toContainEqual(expect.stringMatching(/report.*receiving tests pass and standalone runs are retired/u));
        expect(acceptance).toContainEqual(expect.stringContaining('which rows or parts can be built, how to split them into build tasks'));
        expect(acceptance).toContainEqual(expect.stringContaining('conflicts as named findings'));
      }
      expect(specPrompts).toHaveLength(2);
      expect(specPrompts[0]).toContain("The goal's build constraints and Done when criteria apply to the follow-up build tasks");
      source.clear();
      h.store.updateTask(investigationId, { report: JSON.stringify(report) });
      reportDone(h, investigationId);
      await vi.waitFor(() => { expect(s.started).toHaveLength(2); });
      const prompt = source.called(1);
      expect(prompt).toContain(JSON.stringify(FINDINGS.map((f, i) => ({ id: `F${String(i + 1)}`, ...f }))));
      expect(prompt).toContain('Keep conflicting rows as findings and plan the buildable rows');
      const rows = h.store.tasks();
      if (!rows.ok) throw rows.error;
      const built = s.started[1];
      if (built === undefined) throw new Error('no build task was started');
      expect(rows.value.filter((r) => r.goalId !== null && r.operation !== 'answer').map((r) => [r.mode, r.dependsOn])).toEqual([['investigate', '[]'], ['implement', '[]'], ['implement', JSON.stringify([built.taskId])]]);
      expect(rows.value.find((r) => r.id === investigationId)?.report).toBe(JSON.stringify(report));
      expect(built.line).toContain('Build row A receiving coverage');
      expectExpandedFollowup(h, literal, rule);
      const carried = parseBriefLine(built.line);
      expect(carried.constraints).toContain(`how you work, never what you build: ${rule}`);
      expect(carried.doneWhen).toContain(`exactly as the goal says: ${literal}`);
      expect(carried.doneWhen).toContain(`exactly as the goal says: ${FINDING_TEXTS[2]}`);
    } finally {
      s.goals.stop();
    }
  });

  // Representative regression only: g211's supplied evidence records the text in #3149's output, not its input.
  it('keeps a landed investigation’s findings indexed when a later investigation has none', async () => {
    const store = freshStore();
    const goal = store.addGoal('Move the remaining files into their owning folders', 'Keep the placement rules');
    if (!goal.ok) throw goal.error;
    const claim = 'request-look.ts goes to hosts. worker-answer.ts goes to tasks.';
    const finding = { path: 'src/harness/request-look.ts', line: 1, severity: 'nit', claim } as const;
    const reports = [
      emptyReport({ findings: [finding] }),
      emptyReport(),
    ];
    const ids = reports.map((report) => {
      const task = store.addTask('Investigate the file placement', 'investigate');
      if (!task.ok) throw task.error;
      expect(fakeDone(store, task.value, { goalId: goal.value, report: JSON.stringify(report) })).toEqual(ok(undefined));
      return task.value;
    });
    const earlier = ids[0];
    if (earlier === undefined) throw new Error('no earlier investigation');
    for (const [state, reviewOf] of [['done', null], ['failed', null], ['done', earlier]] as const) {
      const excluded = store.addTask('An investigation that cannot supply findings', 'investigate');
      if (!excluded.ok) throw excluded.error;
      const patch = { goalId: goal.value, state, reviewOf, report: JSON.stringify(emptyReport({ findings: [{ ...finding, claim: 'Excluded placement rule' }] })) };
      expect(state === 'done' ? fakeDone(store, excluded.value, patch) : store.updateTask(excluded.value, patch)).toEqual(ok(undefined));
      if (state === 'failed' || reviewOf !== null) ids.push(excluded.value);
    }
    store.updateGoal(goal.value, { state: 'running', report: JSON.stringify({ followup: { plannedFrom: [earlier], pending: false, retry: false } }) });
    const rowOf = goalRowOf(store, goal.value);
    const once = vi.fn<Once>(() => Promise.resolve(ok(JSON.stringify({
      tasks: [{ line: 'Move the remaining files', carries: ['F1'] }],
    }))));
    const planner = createPlanner({ store, repo: '', once });
    const card = vi.fn<PlanCard>().mockResolvedValue(null);
    const planning = createGoalPlanning({
      store, bus: createBus(), planner, rowOf, repo: '', pin: () => ok('no pins'), start: vi.fn(),
      card, advance: vi.fn(), approve: () => Promise.resolve(), stateOf: (row) => row.state,
      rowsOf: (id) => { const rows = store.goalTasks(id); if (!rows.ok) throw rows.error; return rows.value; },
    });
    await planning.finish(rowOf(), new Set(ids));
    const prompt = once.mock.calls.flat().join('\n');
    expect(rowOf()).toHaveProperty('summary', expect.stringContaining('awaiting plan approval'));
    expect(once).toHaveBeenCalledTimes(1);
    expect(prompt).toContain(JSON.stringify({ id: 'F1', ...finding }));
    expect(prompt).toContain('carries names each by its ID alone');
    expect(prompt).not.toContain('Excluded placement rule');
    const expanded = { tasks: [{ carries: [`nit src/harness/request-look.ts:1 — ${claim}`] }] };
    expect(card.mock.calls[0]?.[2]).toMatchObject(expanded);
    expect(parsePlan(rowOf()?.plan)).toMatchObject(expanded);
  });

  // The owner, 2026-10-15: #250, #316 and #321 were each one task, and each ran 13 legs against the 12-leg cap.
  it('budgets each task to two thirds of this repo’s leg cap, beside the goal’s size and the evidence for it', async () => {
    let prompt = '';
    const planner = createPlanner({ once: (p) => { prompt = p; return Promise.resolve(ok(PLAN)); }, store: freshStore(), repo: '', legs: () => 6 });
    await planner('build an admin dashboard');
    expect(prompt).toContain('Each task must finish inside 4 of the 6 legs a task may take');
    expect(prompt).toMatch(/^Size: ~\d+ of 6 legs/mu);
    expect(prompt).toContain('assumed');
    expect(await asked('high')).toContain('inside 8 of the 12 legs');
  });

  it('keeps an ordered split ordered at high: each task waits on the one before it', async () => {
    const chain = '{"tasks":[{"line":"size the ceiling alert","mode":"implement","depends_on":[],"adapter":null},{"line":"add the fourth pane","mode":"implement","depends_on":[0],"adapter":null},{"line":"move the goal card","mode":"implement","depends_on":[1],"adapter":null}]}';
    expect((await planned('high', chain)).plan?.tasks.map((t) => t.depends_on)).toEqual([[], [0], [1]]);
  });

  it('keeps the order at xhigh and max too: no parts-at-once rule past high', async () => {
    expect(await asked('xhigh')).not.toContain('Plan for speed');
    expect(await asked('max')).not.toContain('Plan for speed');
  });

  // Task #445's probe: what changes from one goal to the next goes after what does not, so plans share a prefix.
  it('puts the project before the board, and the board before the goal and its size', async () => {
    const prompt = await asked('high');
    expect(prompt.indexOf('Project:\n')).toBeLessThan(prompt.indexOf('Already running:\n'));
    expect(prompt.indexOf('Already running:\n')).toBeLessThan(prompt.indexOf('Goal: build an admin dashboard'));
    expect(prompt.indexOf('Goal: ')).toBeLessThan(prompt.indexOf('Size: '));
  });

  // g165, 2026-10-22: ~7,606 tokens refused against 7,303; the rules and card consumed the changing-input room.
  it('plans g165-sized inputs with the stable card and the investigation intact', async () => {
    const store = freshStore();
    const card = 'Keep the planner and its queue in the harness.'.padEnd(1_997 * 4 - 2, ' Preserve the project decisions.');
    const board = 'Review the remaining import cycles.'.padEnd(708 * 4 - '#1 running: '.length, ' Keep the queued work in order.');
    const report = 'Investigation of the planner refusal:\n'.padEnd(2_303 * 4, ' Preserve the measured evidence.');
    const line = 'Plan the remaining work.\n'.padEnd((2_526 - 2_303) * 4, ' Keep every finding.\n') + report;
    const owner = 'Fix the planner budget without cutting any input.'.padEnd(1_242 * 4, ' Preserve the approved goal constraints.');
    const memory = store.insertMemory({ text: card, kind: 'project', source: 'test' });
    const task = store.addTask(board, 'review');
    if (!memory.ok || !task.ok) throw new Error('could not file planner context');
    store.updateTask(task.value, { state: 'running' });
    const once = vi.fn<Once>().mockResolvedValue(ok(PLAN));
    const made = await createPlanner({ once, store, repo: '' })(line, owner, { report });
    expect(made.ok && made.value).toEqual(parsePlan(PLAN));
    expect(once).toHaveBeenCalledTimes(1);
    const prompt = once.mock.calls[0]?.[0] ?? '';
    for (const words of [`Project:\n- ${card}`, `Already running:\n#${task.value} running: ${board}`, `Goal: ${line}`, `The owner's own words:\n${owner}`]) expect(prompt).toContain(words);
    expect(prompt).toContain('Each task must finish inside 8 of the 12 legs');
    expect(approxTokens(prompt)).toBeGreaterThan(ASIDE_INPUT.planner + approxTokens(report));
  });

  it('plans nothing on inputs over the aside’s budget — never a cut prompt — and says why', async () => {
    let calls = 0;
    const planner = createPlanner({ once: () => { calls += 1; return Promise.resolve(ok(PLAN)); }, store: freshStore(), repo: '' });
    // Eight characters a token is twice the estimate, so this is over the cap however it is counted.
    const made = await planner('build an admin dashboard', `own words ${'w'.repeat(ASIDE_INPUT.goal.cap * 8)}`);
    expect(made.ok ? 'planned' : made.error).toMatch(/^the goal was not planned: .*none of them is cut to fit: .*owner ~\d+/u);
    expect(calls).toBe(0);
    // g166 (2026-10-28): a brief of ~5,300 tokens was over the changing-input allowance on its own, and its /resume
    // could never plan it. The goal's own words are sent whole and get their own room; only the cap refuses them.
    const long = await planner(`build an admin dashboard: ${'keep every word the owner wrote. '.repeat(900)}`);
    expect([long.ok ? 'planned' : long.error, calls]).toEqual(['planned', 1]);
  });

  it.each([false, true].flatMap((ownCalls) => [
    { ownCalls, included: false },
    { ownCalls, included: true },
  ]))('refuses oversized inputs before a model call, own calls $ownCalls, report included $included', async ({ ownCalls, included }) => {
    const once = vi.fn<Once>().mockResolvedValue(ok(PLAN));
    const worker = vi.fn<WorkerAnswer>().mockResolvedValue(ok(PLAN));
    const planner = createPlanner({ once, worker, ownCalls: () => ownCalls, store: freshStore(), repo: '' });
    // Nothing lifts the cap: not the owner's words, not an investigation the goal carries.
    const reportTokens = included ? ASIDE_INPUT.goal.cap + 1 : ASIDE_INPUT.planner * 2;
    const report = 'Investigation:\n'.padEnd(reportTokens * 4, ' Keep all the evidence.');
    const line = included ? `Plan the remaining work:\n${report}` : 'build an admin dashboard';
    const owner = included ? '' : `own words ${'w'.repeat(ASIDE_INPUT.goal.cap * 8)}`;
    const made = await planner(line, owner, { report });
    expect(made.ok ? 'planned' : made.error).toMatch(included
      ? /^the goal was not planned: .*over its budget of 32000, and none of them is cut to fit: .*goal ~\d+/u
      : /^the goal was not planned: .*none of them is cut to fit: .*owner ~\d+/u);
    expect(once).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it.each(['off', 'on'] as const)('plans a no-finding follow-up with a 4,000-token investigation intact, while refusing other inputs over budget, own calls %s (S249)', async (word) => {
    const store = freshStore();
    const owner = 'Reach zero import cycles and zero client imports of harness/workers.'.padEnd(8_000, ' Preserve the approved goal constraints.');
    const goal = store.addGoal(owner, owner);
    const task = store.addTask('investigate the import cycles', 'investigate');
    if (!goal.ok || !task.ok) throw new Error('could not file investigation');
    const report = emptyReport({
      summary: 'Planned eight tasks to remove the import cycles',
      decisions: ['T1: move the shared types', 'T8: verify zero client imports'],
      notes: 'Preserve every intermediate step.'.padEnd(15_900, ' Detailed investigation finding.'),
    });
    store.updateGoal(goal.value, { state: 'running' });
    expect(fakeDone(store, task.value, { goalId: goal.value, report: JSON.stringify(report) })).toEqual(ok(undefined));
    const rowOf = goalRowOf(store, goal.value);
    const bus = createBus();
    const source = replyingPlanner({ store, bus }, { word, answers: [PLAN, PLAN] });
    const planner = vi.fn(source.planner);
    const card = vi.fn<PlanCard>().mockResolvedValue(null);
    const planning = createGoalPlanning({
      store, bus, planner, rowOf, repo: '', pin: () => ok('no pins'), start: vi.fn(),
      rowsOf: () => { const rows = store.tasks(); return rows.ok ? rows.value : []; },
      stateOf: (row) => row.state,
      card, approve: () => Promise.resolve(), advance: vi.fn(),
    });
    await planning.finish(rowOf(), new Set([task.value]));
    expect(card.mock.calls.map(([, , plan]) => plan)).toEqual([parsePlan(PLAN)]);
    expect(rowOf()?.summary).toContain('awaiting plan approval');
    const prompt = source.called(1);
    // Its worker's task names the goal it plans (`worker-answer.ts answerLine`), so /kill on the goal reaches it.
    const asks = store.tasks();
    expect(asks.ok && asks.value.some((r) => r.brief === `Read the code and plan goal ${goal.value}`)).toBe(word === 'on');
    expect(prompt).toContain(JSON.stringify({ summary: report.summary, decisions: report.decisions, findings: report.findings, notes: report.notes }));
    for (const words of [owner, `Already landed:\n#${task.value}: investigate the import cycles`, `Already filed for this goal:\n#${task.value} done: investigate the import cycles`]) expect(prompt).toContain(words);
    expect(approxTokens(prompt)).toBeGreaterThan(ASIDE_INPUT.planner);

    // The same full goal plans as a first plan too: the goal's own words are its own room (g166). Only the cap refuses.
    const followup = planner.mock.calls[0];
    if (followup === undefined) throw new Error('no follow-up was requested');
    const first = await planner(followup[0], owner);
    expect(first.ok ? 'planned' : first.error).toBe('planned');
    const oversized = await planner(`${'extra goal words '.repeat(8_000)}${followup[0]}`, owner, followup[2]);
    expect(oversized.ok ? 'planned' : oversized.error).toMatch(/over its budget of 32000, and none of them is cut to fit/u);
    source.called(2);
  });
});

// Dependable, part 15 (g215 review, 2026-10-29): what a task stopped at its cap left is filed once, and a task carrying
// it on that stops at its cap again is never filed again whole.
describe('a task stopped at its cap, handed on', () => {
  const CAPPED = `killed: ${String(KILL.maxLegs + 1)} legs: over the ${String(KILL.maxLegs)}-leg cap — its uncommitted work is kept as 0123abcd on its branch`;
  /** `accepted`: the capped task is the goal's accepted part, approved through the real door, so its remainder may be filed. */
  const cappedGoal = (brief: string, accepted = false) => {
    const store = freshStore();
    const goal = store.addGoal('add the auth middleware', 'add the auth middleware');
    if (!goal.ok) throw new Error('could not file the capped task');
    if (accepted) {
      const [task = ''] = approveGoal({ store, bus: createBus() }, goal.value, [brief]);
      expect(store.updateTask(task, { state: 'failed', summary: CAPPED }).ok).toBe(true);
    } else {
      const task = store.addTask(brief, 'implement');
      if (!task.ok) throw new Error('could not file the capped task');
      store.updateGoal(goal.value, { state: 'running' });
      store.updateTask(task.value, { goalId: goal.value, state: 'failed', summary: CAPPED });
    }
    const rowOf = goalRowOf(store, goal.value);
    const rows = () => { const all = store.tasks(); return all.ok ? all.value : []; };
    const planningWith = (planner: Planner) => createGoalPlanning({
      store, bus: createBus(), planner, rowOf, repo: '', pin: () => ok('no pins'), start: vi.fn(), rowsOf: rows, stateOf: (row) => row.state,
      card: vi.fn<PlanCard>().mockResolvedValue(null), approve: () => Promise.resolve(), advance: vi.fn(),
    });
    return { store, goalId: goal.value, rowOf, rows, planningWith };
  };

  it('is filed once while the planner answers, by a second pass or a second runner on the same store', async () => {
    const at = cappedGoal('add the session parser', true);
    const answers: ((plan: Plan) => void)[] = [];
    const planner = vi.fn<Planner>(() => new Promise((resolve) => { answers.push((plan) => { resolve(ok(plan)); }); }));
    const [one, two] = [at.planningWith(planner), at.planningWith(planner)];
    const passes = [one.handOn(at.rowOf()), one.handOn(at.rowOf()), two.handOn(at.rowOf())];
    await vi.waitFor(() => { expect(answers).toHaveLength(2); });
    for (const answer of answers) answer(parsePlan('{"tasks":[{"line":"add the token check"}]}') ?? { tasks: [] });
    await Promise.all(passes);
    expect(planner).toHaveBeenCalledTimes(2);
    expect(at.rows().map((r) => r.brief.split('\n')[0])).toEqual(['add the session parser', 'add the token check']);
  });

  // The failed row's checkout is given back, and its worker's claim let go, seconds after it failed (2026-11-24): the plan
  // asked for meanwhile was thrown away, though nothing of the task's ending had changed.
  it('files its rest though its checkout was given back and its claim let go while the planner answered', async () => {
    const at = cappedGoal('add the session parser', true);
    expect(at.store.updateTask('1', { worktree: '/checkout', ownerRevision: 1, ownerToken: 'held' }).ok).toBe(true);
    const planning = at.planningWith(() => {
      expect(at.store.updateTask('1', { worktree: '', ownerToken: '' }).ok).toBe(true);
      return Promise.resolve(ok(parsePlan('{"tasks":[{"line":"add the token check"}]}') ?? { tasks: [] }));
    });
    const again = await planning.handOn(at.rowOf());
    expect(at.rows().map((r) => r.brief.split('\n')[0])).toEqual(['add the session parser', 'add the token check']);
    expect(again).toBe(false);
  });

  it('carrying another on and capped again, with no smaller tasks planned, is not filed again whole: the goal waits', async () => {
    const at = cappedGoal('add the refresh path\n\nCarries on task #7, stopped at its cap (killed: 13 legs).');
    const planning = at.planningWith(() => Promise.resolve(err('the planner timed out')));
    await planning.handOn(at.rowOf());
    expect(at.rows()).toHaveLength(1);
    expect([at.rowOf()?.state, at.rowOf()?.summary]).toEqual(['awaiting', `remaining work: #1 stopped at its cap again and the planner did not answer (the planner timed out) — /resume ${at.goalId} to try again`]);
    expect(planning.resume(at.goalId)).toEqual(ok(`goal ${at.goalId} carries on: retrying its remaining-work plan`));
  });
});

// Proof run 20, 2026-09-30: the chat's rewrite of the owner's goal dropped its five numbered features, and the plan built
// an analytics page nobody asked for. The owner's own line is read and handed over beside the rewrite.
describe('the owner’s own words', () => {
  const OWNER = 'Build an admin dashboard. Features - (1) app shell, (4) Orders page with status tabs and a table';
  const filingContext = (h: ReturnType<typeof bootHarness>, tasks: typeof noTasks, turnLine: string) => ({
    ...toolCtx(process.cwd(), h), turnLine,
    file: (text: string, said: Parameters<typeof delegated>[2] = {}) => delegated({ ...h, cwd: process.cwd(), repo: process.cwd(), tasks, offer: () => Promise.resolve(err('no setup needed')) }, text, said),
  });
  const planningFrom = (turn: string) => {
    const h = bootHarness();
    const prompts: string[] = [];
    const s = goalRunnerOn(h, { planner: createPlanner({ store: h.store, repo: '', once: (prompt) => { prompts.push(prompt); return Promise.resolve(ok(PLAN)); } }), plan: null, answer: null });
    const tasks = ownedPlans({ ...noTasks, plan: s.goals.plan }, () => turn);
    const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('base'));
    return { h, prompts, ctx: filingContext(h, tasks, turn), stop: () => { git.mockRestore(); s.goals.stop(); h.store.close(); } };
  };
  const exampleGoal = (source: string, title: string, check: string, constraint: string) => {
    const refresh = 'A refresh preserves selection';
    const checks = source === 'unnumbered checks' ? `${check}\n\n${refresh}` : `1. ${check}\n\n2. ${refresh}`;
    const words = `${source === 'labelled goals' ? 'Goal: ' : ''}${title}.\nDone when:\n${checks}\nConstraint: ${constraint}`;
    const task = source === 'explicit briefs' ? words : source === 'paraphrased asks' ? title.replace('Build', 'Create') : title;
    const owner = source === 'paraphrased asks' ? task : words;
    const line = source === 'paraphrased asks' ? `${task}\nConstraint: ${constraint}\nDone when: ${check}\nDone when: ${refresh}` : words;
    return { task, doneWhen: source === 'unnumbered checks' ? [] : [check, refresh], constraints: [constraint], words, expected: { owner, line } };
  };

  it.each([
    ['yes', 'yes', 'Build the shell'],
    ['Build the shell.\nAlso, what is the queue status?', 'Build the shell.', 'Build the shell.'],
  ])('keeps a single-line goal and its supplied checks scoped to its brief: %s', async (turn, owner, words) => {
    const f = planningFrom(turn);
    const { h, prompts, ctx } = f;
    const input = 'Build the shell';
    const line = `${words}\nConstraint: Use the existing components\nDone when: The shell preserves selection`;
    try {
      const result = await delegate.invoke({ task: input, goal: true, constraints: ['Use the existing components'], doneWhen: ['The shell preserves selection'] }, ctx);
      expect(result.ok ? result.value : result.error).toContain('→ goal g1: planning');
      await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'goal.planned')).toHaveLength(1); });
      expect(h.store.goal('g1')).toMatchObject({ ok: true, value: { owner, line } });
      for (const type of ['goal.planning', 'goal.planned']) expect(h.seen.find((e) => e.type === type)).toMatchObject({ line });
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`Goal: ${line}`);
      if (owner === 'yes') expect(prompts[0]).toContain("The owner's own words:\nyes");
      expect(prompts[0]).not.toContain('queue status');
    } finally { f.stop(); }
  });

  it.each(['labelled goals', 'unlabelled goals', 'explicit briefs', 'paraphrased asks', 'unnumbered checks'] as const)('scopes two %s within a turn containing other chat', async (source) => {
    const examples = [
      exampleGoal(source, 'Build the shell', 'The shell preserves selection', 'Use the existing components'),
      exampleGoal(source, 'Build Orders', 'Orders retain their status', 'Use the existing table'),
    ];
    const turn = `Before filing, open it in the browser and report yesterday's status.\n\n${examples.map((e) => e.words).join('\n\n')}\n\nAlso, what is the current queue status?`;
    const f = planningFrom(turn);
    const { h, prompts, ctx } = f;
    try {
      for (const [i, example] of examples.entries()) {
        const result = await delegate.invoke({ task: example.task, goal: true, doneWhen: example.doneWhen, constraints: example.constraints }, ctx);
        expect(result.ok ? result.value : result.error).toContain(`→ goal g${String(i + 1)}: planning`);
      }
      await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'goal.planned')).toHaveLength(2); });
      for (const [i, { expected }] of examples.entries()) {
        const goalId = `g${String(i + 1)}`;
        expect(h.store.goal(goalId)).toMatchObject({ ok: true, value: expected });
        for (const type of ['goal.planning', 'goal.planned'] as const) expect(h.seen.find((e) => e.type === type && e.goalId === goalId)).toMatchObject({ line: expected.line });
        // The two goals plan side by side, each reading the repo before it asks, so their prompts come in either order.
        const prompt = prompts.find((p) => p.includes(`Goal: ${expected.line}`)) ?? '';
        expect(prompt).toContain(`Goal: ${expected.line}`);
        expect(prompt).not.toContain(i === 0 ? 'Orders retain their status' : 'The shell preserves selection');
        expect(prompt).not.toContain('yesterday');
        expect(prompt).not.toContain('current queue status');
      }
      expect(prompts).toHaveLength(2);
    } finally { f.stop(); }
  });

  it.each(['typed', 'fields'] as const)('retains a long structured goal through filing, disk reload and planned worker briefs (%s)', async (source) => {
    const shell = 'App shell specification:\n  Keep the sidebar collapsible at both terminal sizes.\n  A selected row keeps its label and count readable without adding a colour.\n  Expanding the sidebar restores the same project and task selection, rather than selecting the first row.\n  Keep the sidebar usable when the project contains no tasks, and show the existing empty state.\n  A status change updates its count and row together without moving the selected row away from the keyboard focus.\n  Preserve the current terminal layout, colours, motion and project-switch behaviour.';
    const orders = 'Orders specification:\n  Show pending, shipped and cancelled status tabs above the table.\n  Keep the current status and row selection when orders refresh.\n  The table shows the order identifier, customer, total and current status in aligned columns.\n  Selecting another status resets only the table selection and leaves the sidebar selection intact.\n  An empty status shows a useful empty state in the table area, with the status tabs still available.\n  A cancelled order remains visible under cancelled after a refresh, and an unknown status is reported rather than silently treated as pending.';
    const shared = 'Shared requirements:\n  Every page preserves keyboard focus while data changes.\n  Preserve  two spaces in this quoted contract: "status  count".\n  All specifications travel in the worker brief; no external specification file is required.\nDone when: retain the owner heading\nSpec:\nConstraint: preserve this quoted contract';
    const owner = `Build the shell and Orders page.\n\n${shell}\n\n${orders}\n\n${shared}\n\n## Done means\n1. The shell collapses and expands without losing selection.\n2. Orders retain their status through refresh.\n\n## Constraints\nPreserve the existing permissions and review flow.`;
    const goalLine = `${owner}\nConstraint: Use the existing components\nDone when: Every page remains usable`;
    const proveBriefs = (s: ReturnType<typeof goalRunnerOn>): void => {
      const rows = s.h.store.tasks();
      if (!rows.ok) throw rows.error;
      expect(rows.value).toHaveLength(2);
      for (const [i, row] of rows.value.entries()) {
        const specification = i === 0 ? shell : orders;
        expect(row.brief).toContain('Every page remains usable');
        const intent = parseBriefLine(row.brief);
        expect(intent.constraints).toContain('how you work, never what you build: Use the existing components');
        expect(intent.doneWhen).toContain(`exactly as the goal says: ${specification}`);
        expect(intent.doneWhen).toContain(`exactly as the goal says: ${shared}`);
        // The filed brief, whole; launching a goal's task then adds where its goal's files are (`goal-waits.ts`).
        expect(s.h.seen.find((e) => e.type === 'task.created' && e.taskId === row.id)).toMatchObject({ brief: row.brief.replace(`\n\n${GOAL_FILES_LINE}`, '') });
        expect(row.brief).toContain(GOAL_FILES_LINE);
        expect(s.started[i]).toMatchObject({ line: row.brief });
      }
    };
    const dir = mkdtempSync(join(tmpdir(), 'briefy-filing-'));
    const path = join(dir, 'store.sqlite');
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    const h = { ...bootHarness(), store: opened.value };
    const prompts: string[] = [];
    const once: Once = (prompt) => {
      prompts.push(prompt);
      return Promise.resolve(ok(JSON.stringify({ tasks: [
        { line: 'Build the shell', carries: [shell, shared, 'Every page remains usable'], rules: ['Use the existing components'] },
        { line: 'Build Orders', carries: [orders, shared, 'Every page remains usable'], rules: ['Use the existing components'] },
      ] })));
    };
    // Leave the first daemon in planning, then let a new runner plan from the row reloaded off disk.
    const first = goalRunnerOn(h, { planner: () => new Promise(() => undefined), plan: null, answer: null });
    let originalClosed = false;
    const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('base'));
    const tasks = ownedPlans({ ...noTasks, plan: first.goals.plan }, () => source === 'typed' ? owner : '');
    const ctx = filingContext(h, tasks, source === 'typed' ? owner : '');
    try {
      const result = await delegate.invoke({ task: source === 'typed' ? 'Build the shell and Orders page' : owner, goal: true, doneWhen: ['Every page remains usable'], constraints: ['Use the existing components'] }, ctx);
      expect(result.ok ? result.value : result.error).toContain('→ goal g1: planning');
      expect(h.store.goal('g1')).toMatchObject({ ok: true, value: { owner, line: goalLine, state: 'planning' } });
      first.goals.stop();
      h.store.close();
      originalClosed = true;
      const reloaded = openStore(path);
      if (!reloaded.ok) throw reloaded.error;
      const resumed = { ...h, store: reloaded.value };
      const planner = createPlanner({ store: resumed.store, repo: '', effort: () => 'high', once });
      const s = goalRunnerOn(resumed, { planner, plan: null, answer: 'y' });
      try {
        s.goals.resume();
        await vi.waitFor(() => { expect(s.started).toHaveLength(2); });
        expect(reloaded.value.goal('g1')).toMatchObject({ ok: true, value: { owner, line: goalLine } });
        proveBriefs(s);
        expect(h.seen.find((e) => e.type === 'goal.planning')).toMatchObject({ line: goalLine });
        expect(h.seen.find((e) => e.type === 'goal.planned')).toMatchObject({ line: goalLine });
      } finally { s.goals.stop(); reloaded.value.close(); }
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(owner);
      expect(prompts[0]).toContain('Use the existing components');
      expect(prompts[0]).toContain('Every page remains usable');
    } finally {
      git.mockRestore();
      first.goals.stop();
      if (!originalClosed) h.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  /** The prompt planning `goal` sends with `owner` as the words it was filed with, after these turns were typed here. */
  const plannedAfter = async (turns: readonly (readonly ['chat' | 'task' | 'command', string])[], goal: string, owner: string): Promise<string> => {
    const opened = openStore(':memory:');
    if (!opened.ok) throw opened.error;
    turns.forEach(([kind, input], i) => opened.value.appendEvent({ type: 'turn.started', turnId: `t${String(i)}`, kind, input, seq: i + 1, at: Date.now() - turns.length + i, repo: '/r' }));
    let prompt = '';
    const planner = createPlanner({ once: (p) => { prompt = p; return Promise.resolve(ok(PLAN)); }, store: opened.value, repo: '/r' });
    expect((await planner(goal, owner)).ok).toBe(true);
    return prompt;
  };

  it('are handed to the planner beside the chat’s line, with the rule that every part they name is a task', async () => {
    const prompt = await plannedAfter([], 'build a polished admin dashboard', OWNER);
    expect(prompt).toContain(`The owner's own words:\n${OWNER}`);
    expect(prompt).toContain('Every feature, page and part they name gets its task');
  });

  it('are carried once in a long follow-up, and kept separately when the line is only a summary', async () => {
    // S244: g114's owner was 5,463 characters; its expanded follow-up carried ~2,828 tokens.
    const owner = OWNER.padEnd(5_463, ' original owner words');
    const followup = `${owner}\n\nPlan only the work this goal still needs after this investigation.\n\nInvestigation report:\n`.padEnd(11_300, ' Investigation finding.');
    const prompt = await plannedAfter([], followup, owner);
    expect(prompt).toContain(`Goal: ${followup}`);
    expect(prompt.split(owner)).toHaveLength(2);
    expect(prompt).not.toContain("The owner's own words:\n");
    expect(approxTokens(prompt)).toBeLessThanOrEqual(ASIDE_INPUT.planner);
    const summary = await plannedAfter([], 'build a polished admin dashboard', owner);
    expect(summary).toContain(`The owner's own words:\n${owner}`);
  });

  // Phone live proof, 2026-10-01: a goal filed as a task turn was planned from the chat line before it. Task row 102: a
  // `/plan` typed after a question was planned as the question — the words were looked up by time, never handed over.
  it('are the words the goal was filed with, never a line typed before it', async () => {
    for (const kind of ['task', 'command'] as const) {
      const goal = 'make snake worth replaying: a high score, p pauses, and it speeds up';
      const prompt = await plannedAfter([['chat', 'how does the game decide the snake dies?'], [kind, kind === 'command' ? `/plan ${goal}` : goal]], goal, goal);
      expect(prompt).not.toContain('snake dies');
      expect(prompt).not.toContain('own words');
    }
  });

  it('are left out where there are none, or they are the line itself', async () => {
    for (const owner of ['', 'build a polished admin dashboard']) expect(await plannedAfter([['chat', OWNER]], 'build a polished admin dashboard', owner)).not.toContain('own words');
  });
});

// Proof run 5, 2026-09-26: "merged in order" planned as a chain, each page waiting on the last.
describe('a plan written as one chain', () => {
  const task = (depends: readonly number[]): Plan['tasks'][number] => ({ line: 'x', mode: 'implement', depends_on: [...depends], adapter: null });
  it('is said on the card below high, and runs as written (the owner, 2026-12-05)', async () => {
    const chain = { tasks: [task([]), task([0]), task([1]), task([2])] };
    expect(oneChain(chain)).toBe(true);
    const { plan } = await planned('low', JSON.stringify(chain));
    expect(plan?.tasks.map((t) => t.depends_on)).toEqual([[], [0], [1], [2]]);
    expect(plan?.notes).toEqual(['note: each task waits on the one before; parts that need only the first could run side by side']);
    expect((await planned('high', JSON.stringify(chain))).plan?.notes).toBeUndefined();
  });
  it('is no chain in any other shape', () => {
    expect(oneChain({ tasks: [task([]), task([0]), task([0]), task([1, 2])] })).toBe(false);
    expect(oneChain({ tasks: [task([]), task([0])] })).toBe(false);
  });
});

// S203: g36 was planned as one strict chain, #685→#691. Tasks 0-4 edited front.ts; task 5 (router.ts, floors.ts) and
// task 6 (stream.ts) shared nothing with any other and waited hours.
describe('a chain of tasks, only some of which need each other', () => {
  const t = (line: string, depends: readonly number[], files?: readonly string[], mode: Plan['tasks'][number]['mode'] = 'implement'): Plan['tasks'][number] => ({ line, mode, depends_on: [...depends], adapter: null, ...(files === undefined ? {} : { files: [...files] }) });
  const G36 = [t('pane quote', [], ['src/front.ts']), t('pane reload', [0], ['src/front.ts']), t('pane card', [1], ['src/front.ts', 'src/front.test.ts']), t('pane title', [2], ['./src/front.ts']), t('pane footer', [3], ['src/front.ts']), t('router floors', [4], ['src/core/router.ts', 'src/core/floors.ts']), t('worker stream', [5], ['src/workers/stream.ts'])];
  const depsOf = (plan: Plan): readonly (readonly number[])[] => plan.tasks.map((x) => x.depends_on);

  it('says the links no shared file explains on the card, on its first answer, and runs the chain as written', async () => {
    const { prompts, plan } = await planned('high', JSON.stringify({ tasks: G36 }));
    expect(prompts).toHaveLength(1);
    expect(plan?.notes).toEqual(['note: waits on another task and names nothing it takes from it — task 6 waits on task 5: router floors; task 7 waits on task 6: worker stream']);
    expect(depsOf(plan ?? { tasks: [] })).toEqual([[], [0], [1], [2], [3], [4], [5]]);
  });

  // #798 review: a link dropped for disjoint files lost a needed result — `files` holds what a task edits, not what it
  // reads — so 'make X, then use X' ran both at once at every effort.
  it('keeps every link the model wrote, on every word of the dial: a needed result shares no file', async () => {
    const used = JSON.stringify({ tasks: [t('add the Order type', [], ['src/order.ts']), t('build the cart on the Order type', [0], ['web/Cart.tsx']), t('check out from the cart', [1], ['web/Checkout.tsx'])] });
    for (const effort of ['low', 'high'] as const) {
      const { prompts, plan } = await planned(effort, used);
      expect(prompts).toHaveLength(1);
      expect(depsOf(plan ?? { tasks: [] })).toEqual([[], [0], [1]]);
    }
  });

  it('asks about no link whose later line says it comes after the earlier or names the result it uses', () => {
    const plan = { tasks: [t('make the api', [], ['api.ts']), t('document the api, which uses task 1’s result: its api.ts', [0], ['docs.md']), t('ship docs once task 2 is merged', [1], ['ship.ts'])] };
    expect(unneeded(plan)).toEqual([]);
    const findings = { tasks: [t('find the slow queries', [], ['notes.md']), t('index them; uses task 0’s findings', [0], ['schema.sql'])] };
    expect(unneeded(findings)).toEqual([]);
  });

  // S264, 2026-10-22: g125 chained eight eval transfers, each line saying it used the one before's result. None read
  // another's output; they shared only scripts/evals.sh, and #1323-#1325 waited 5-6 hours behind a held #1322.
  it('asks about a "uses task N\'s result" that names nothing it takes, where the tasks share only a registration file', () => {
    const moves = { tasks: [t('move E33 into vitest', [], ['scripts/evals.sh', 'src/evals/e33/run.ts']), t('move E34 into vitest; uses task 0\'s result', [0], ['scripts/evals.sh', 'src/evals/e34/run.ts']), t('move E35 into vitest; uses task 1\'s result', [1], ['scripts/evals.sh', 'src/evals/e35/run.ts'])] };
    // Briefy's own note numbers tasks as the card does, from 1; the line in it is as written.
    expect(unneeded(moves)).toEqual(['task 2 waits on task 1: move E34 into vitest; uses task 0\'s result', 'task 3 waits on task 2: move E35 into vitest; uses task 1\'s result']);
  });

  it('asks about no link where either task names no files or is not an implement task', () => {
    expect(unneeded({ tasks: [t('a', [], ['a.ts']), t('b', [0]), t('c', [1], ['c.ts'])] })).toEqual([]);
    expect(unneeded({ tasks: [t('a', [], ['a.ts']), t('review a', [0], ['b.ts'], 'review'), t('c', [1], ['c.ts'])] })).toEqual([]);
    expect(unneeded({ tasks: [t('a', [], ['a.ts']), t('b', [0], ['', ' ']), t('c', [1], ['a.ts'])] })).toEqual([]);
  });

  it('asks about no plan that is not one strict chain', () => {
    expect(unneeded({ tasks: [t('a', [], ['a.ts']), t('b', [0], ['b.ts']), t('c', [0, 1], ['c.ts'])] })).toEqual([]);
    expect(unneeded({ tasks: [t('skeleton', [], ['package.json']), t('page one', [0], ['one.tsx']), t('page two', [0], ['two.tsx'])] })).toEqual([]);
  });

  it('is told not to chain tasks that share nothing, and to say a result it needs in its line', async () => {
    const prompt = await asked('high');
    expect(prompt).toContain('Never chain tasks that share no file');
    expect(prompt).toContain('lists that task\'s index (0-based) in depends_on and says so in its line, naming the task by its number on the plan card, which counts from 1 (depends_on [0] reads "uses task 1\'s result")');
  });
});

// Task row 62, 2026-10-04: goal g10 (a React + Vite to-do list) was planned wide — a skeleton, three parts on it, then a
// last task on the three — and still lost ~19.5 of its ~45 minutes to conflicts: the list part and the inline-edit
// part both created `src/components/TodoItem.tsx`. Its plan's shape, with the files each task would have named.
describe('two tasks that name one file', () => {
  const G10 = JSON.stringify({
    tasks: [
      { line: 'scaffold the app, the store and a stub for each part', depends_on: [], files: ['package.json', 'src/App.tsx', 'src/store.ts', 'src/components/TodoForm.tsx', 'src/components/TodoList.tsx'] },
      { line: 'the create form', depends_on: [0], files: ['src/components/TodoForm.tsx', 'src/components/TodoForm.test.tsx'] },
      { line: 'the list with toggle and delete', depends_on: [0], files: ['src/components/TodoList.tsx', 'src/components/TodoItem.tsx', 'src/components/TodoList.test.tsx'] },
      { line: 'inline editing of a todo', depends_on: [0], files: ['./src/components/TodoItem.tsx', 'src/components/TodoItem.test.tsx'] },
      { line: 'persistence tests and styling', depends_on: [1, 2, 3], files: ['src/store.test.ts', 'src/App.css'] },
    ],
  });
  const depsOf = (plan: Plan | null): readonly (readonly number[])[] | undefined => plan?.tasks.map((t) => t.depends_on);

  it('never run at the same time: the later one waits for the earlier, on every word of the dial', async () => {
    for (const effort of ['low', 'medium', 'high'] as const) {
      const { plan } = await planned(effort, G10);
      // The edit part waits for the list part; the form part, which shares nothing with either, still runs beside them.
      expect(depsOf(plan)).toEqual([[], [0], [0], [0, 2], [1, 2, 3]]);
      expect(plan?.tasks[3]?.shares).toBe('src/components/TodoItem.tsx');
      // S264: the wait the file made is said apart from the planner's own, which wait on a result.
      expect(plan?.tasks[3]?.shares_on).toEqual([2]);
      expect(plan?.tasks[1]?.shares_on).toBeUndefined();
    }
  });

  it('leave a plan that names no files exactly as it was', () => {
    const plan = parsePlan('{"tasks":[{"line":"a"},{"line":"b"},{"line":"c","depends_on":[0]}]}') ?? { tasks: [] };
    expect(takeTurns(plan)).toBe(plan);
    // A task that names no files is never guessed at, whatever the others name.
    const half = parsePlan('{"tasks":[{"line":"a","files":["src/App.tsx"]},{"line":"b"}]}') ?? { tasks: [] };
    expect(takeTurns(half)).toBe(half);
  });

  it('keep the plan runnable: no edge where one already waits on the other, and none that closes a cycle', () => {
    // Task 0 waits on task 2 (the model may point forward); both name App.tsx — an edge 2 → 0 would be a cycle.
    const forward = parsePlan('{"tasks":[{"line":"a","depends_on":[2],"files":["src/App.tsx"]},{"line":"b","files":["b.ts"]},{"line":"c","files":["src/App.tsx"]}]}') ?? { tasks: [] };
    expect(takeTurns(forward)).toBe(forward);
  });

  it('a chain runs as the model wrote it at every word of the dial; free tasks wait only where a file is shared', async () => {
    const untold = JSON.stringify({ tasks: [{ line: 's', files: ['src/App.tsx'] }, { line: 'a', depends_on: [0], files: ['src/App.tsx', 'a.ts'] }, { line: 'b', depends_on: [1] }, { line: 'c', depends_on: [2], files: ['a.ts'] }] });
    expect(depsOf((await planned('low', untold)).plan)).toEqual([[], [0], [1], [2]]);
    const chain = JSON.stringify({ tasks: [{ line: 's', files: ['src/App.tsx'] }, { line: 'a', depends_on: [0], files: ['a.ts'] }, { line: 'b', depends_on: [1], files: ['b.ts'] }, { line: 'c', depends_on: [2], files: ['a.ts'] }] });
    expect(depsOf((await planned('high', chain)).plan)).toEqual([[], [0], [1], [2]]);
    // Free, c still waits on a, the one that shares a.ts.
    const freed = JSON.stringify({ tasks: [{ line: 's', files: ['src/App.tsx'] }, { line: 'a', files: ['a.ts'] }, { line: 'b', files: ['b.ts'] }, { line: 'c', files: ['a.ts'] }] });
    expect(depsOf((await planned('high', freed)).plan)).toEqual([[], [], [], [1]]);
  });

  it('are asked for: paths go in files, never in the line, and the skeleton makes every shared file', async () => {
    for (const effort of ['low', 'high'] as const) {
      const prompt = await asked(effort);
      expect(prompt).toContain('"files":[]');
      expect(prompt).toContain('files is the one place paths go');
    }
    expect(await asked('low')).toContain('a stub for each part');
  });
});

// The owner's plan, 2026-10-14, step 5 S2: the planner reads the code, on its arm (`BRIEFY_PLAN_MAP=1`).
describe('a planner that reads the code', () => {
  const APP = { 'app/App.tsx': 'export const App = () => null;\n', 'app/main.tsx': "import { App } from './App.js';\nApp();\n", 'README.md': '# shop\n' };
  const GUESSED = JSON.stringify({ tasks: [{ line: 'add the orders page', files: ['src/App.tsx', 'src/Orders.tsx'] }] });
  const RIGHT = JSON.stringify({ tasks: [{ line: 'add the orders page', files: ['app/App.tsx', 'app/Orders.tsx'] }] });

  /** Every prompt the planner sent for `answers`, in turn, on a repo with `files`, and the plan it ended with. */
  const plannedOn = async (answers: readonly string[]): Promise<{ readonly prompts: readonly string[]; readonly plan: Plan | null }> => {
    const repo = await fixtureRepo(APP, 'base');
    const prompts: string[] = [];
    const planner = createPlanner({ once: (p) => { prompts.push(p); return Promise.resolve(ok(answers[prompts.length - 1] ?? '{}')); }, store: freshStore(), repo });
    const made = await planner('add an orders page to the app');
    return { prompts, plan: made.ok ? made.value : null };
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('off its arm reads nothing: one call, no map, the plan as it came', async () => {
    const { prompts, plan } = await plannedOn([GUESSED]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('Repo map');
    expect(plan?.tasks[0]?.files).toEqual(['src/App.tsx', 'src/Orders.tsx']);
  });

  it('on it, plans beside the repo map, and says on the card where a planned file sits in a folder the repo does not use', async () => {
    vi.stubEnv('BRIEFY_PLAN_MAP', '1');
    const { prompts, plan } = await plannedOn([GUESSED, RIGHT]);
    expect(prompts[0]).toContain('Repo map — plan with these paths:');
    expect(prompts[0]).toContain('app/App.tsx');
    expect(prompts).toHaveLength(1);
    expect(plan?.notes).toEqual(['note: not where the repo has a file of that name — src/App.tsx — not in the repo; it has app/App.tsx']);
    expect(plan?.tasks[0]?.files).toEqual(['src/App.tsx', 'src/Orders.tsx']);
  });
});

// S200, 2026-10-17: g34's brief gave S41 with its file:line and quote, the plan's line paraphrased it, and #634's worker
// — who never reads the goal — stopped on "S41 and its review findings are unavailable". S149: "after X is reviewed and
// landed" was planned with no depends_on, so both started together (#483/#484). S145: a worker's load rule became an Accept.
describe('a plan that carries the goal', () => {
  const S41 = 'S41: src/ui/pane.ts:88 cuts the quote\n  "the review found the pane short" off at 40 chars.';
  const RULE = 'If load is over 12, wait before a test run.';
  const GOAL = `Fix S41 and S42.\n${S41}\nS42 after S41 is reviewed and landed. ${RULE}`;
  const task = (o: { readonly line: string; readonly carries?: readonly string[]; readonly depends?: readonly number[] }): object => ({ line: o.line, mode: 'implement', depends_on: o.depends ?? [], carries: o.carries ?? [], rules: [RULE], adapter: null });
  const carryCases = [
    { mismatch: 'rewording', carry: 'S41: the pane cuts quotes short' },
    { mismatch: 'trailing spaces', carry: S41.replace('\n', '  \n') },
    { mismatch: 'CRLF', carry: S41.replaceAll('\n', '\r\n') },
  ].flatMap((c) => (['off', 'on'] as const).map((word) => ({ ...c, word })));
  const followup = {
    report: `Investigation report:\n${JSON.stringify({ summary: 'F99 appears here but is not a finding ID.', decisions: ['Investigation-only decision'], notes: 'Investigation-only notes', findings: FINDINGS.map((f, i) => ({ id: `F${String(i + 1)}`, ...f })) })}`,
    findings: new Map(FINDING_TEXTS.map((text, i) => [`F${String(i + 1)}`, text])),
  };
  const invalidFindings = (['off', 'on'] as const).flatMap((word) => ['F99', 'Row B conflicts', 'Investigation-only decision', 'Investigation-only notes'].map((carry) => ({ word, carry })));

  /** Every prompt the planner sent for `answers`, in turn, on the goal at `effort`, and the plan it ended with. */
  const plannedFor = async (answers: readonly object[], effort: Effort = 'high', word: OwnCallsWord = 'off', context?: Parameters<Planner>[2]): Promise<{ readonly prompts: readonly string[]; readonly plan: Plan | null; readonly error: string }> => {
    const h = bootHarness();
    const source = replyingPlanner(h, { word, effort, answers: answers.map((a) => JSON.stringify(a)) });
    const made = await source.planner([GOAL, context?.report ?? ''].join('\n'), '', context);
    source.called(answers.length);
    return { prompts: source.prompts(), plan: made.ok ? made.value : null, error: made.ok ? '' : made.error };
  };

  /** The plan one answer ended with, taken on the first ask (one prompt) and with no error. */
  const firstAnswer = async (answer: object, word: OwnCallsWord = 'off'): Promise<Plan | null> => {
    const { prompts, plan, error } = await plannedFor([answer], 'high', word);
    expect(prompts).toHaveLength(1);
    expect(error).toBe('');
    return plan;
  };

  // #3868's supplied answer shape; its historical prompt/payload is not available in this checkout.
  it.each(['off', 'on'] as const)('keeps every carry #3868 wrote, card ones too, and says those not from the goal, planning %s', async (word) => {
    const h = bootHarness();
    const decision = 'decided: Retain #3694’s implementation and the predecessor’s proven findings. Git remains license-blocked; HEAD, ancestry, current main, and changes — why: 442b4d1 are unverified';
    h.store.insertMemory({ kind: 'decision', text: 'Retain #3694’s implementation and the predecessor’s proven findings. Git remains license-blocked; HEAD, ancestry, current main, and changes', why: '442b4d1 are unverified', repo: '', source: 'user', provenance: 'user' });
    const project = 'README: Briefy; top-level dirs: src, scripts; npm scripts: test, typecheck.';
    h.store.insertMemory({ kind: 'project', text: project, repo: '', source: 'repo', provenance: 'scan' });
    const scope = 'Scope: src/harness/planner.ts and its existing tests.';
    const specification = 'Specification:\n  Preserve the owner’s exact words and  quoted whitespace.';
    const acceptance = 'Acceptance: carry-only faults recover without /resume.';
    const goal = `Investigate and fix stranded planner goals.\n${scope}\n${specification}\n${acceptance}`;
    const note = 'Keep the existing retry budget.';
    const invented = ['Scope: edit the planner runtime and tests', 'Specification: preserve owner wording', 'Acceptance: resume automatically'];
    const report = emptyReport({ findings: FINDINGS.slice(0, 1) });
    const initial = JSON.stringify({ tasks: [{ line: 'Investigate stranded planner goals', mode: 'investigate' }] });
    const refused = JSON.stringify({ tasks: [{ line: 'Recover stranded planner goals', files: ['src/harness/planner.ts'], carries: [decision, project, 'F1', note, ...invented] }] });
    const source = replyingPlanner(h, { word, answers: [initial, refused] });
    const { session: s, investigation } = await startInvestigation(h, source.planner, goal);
    try {
      h.store.updateGoal('g1', { repo: '' });
      expect(tellGoal({ store: h.store, bus: h.bus, repo: '' }, 'g1', note).ok).toBe(true);
      h.store.updateTask(investigation.taskId, { report: JSON.stringify(report) });
      reportDone(h, investigation.taskId);
      await vi.waitFor(() => { expect(s.started).toHaveLength(2); });
      source.called(2);
      const prompt = source.prompts()[1] ?? '';
      expect(prompt).toContain(`Project:\n- ${decision}`);
      expect(prompt).toContain(`- ${project}`);
      expect(prompt).toContain(`Goal: ${goal}`);
      expect(prompt).toContain(note);
      expect(prompt).toContain(JSON.stringify({ id: 'F1', ...FINDINGS[0] }));
      const saved = h.store.goal('g1');
      if (!saved.ok) throw saved.error;
      expect(parsePlan(saved.value?.plan)?.tasks[0]?.carries).toEqual([decision, project, FINDING_TEXTS[0], note, ...invented]);
      const card = h.seen.findLast((e) => e.type === 'goal.planned');
      expect(card?.type === 'goal.planned' && card.note).toContain(`note: carried as written, not word for word from the goal — ${[decision, project, ...invented].map((p) => `task 1: ${p}`).join('; ')}`);
      const brief = s.started.flatMap((t) => parseBriefLine(t.line).doneWhen).join('\n');
      for (const passage of [decision, project, ...invented, note, FINDING_TEXTS[0]]) expect(brief).toContain(passage);
      expect(h.seen.filter((e) => e.type === 'goal.waiting')).toEqual([]);
    } finally { s.goals.stop(); }
  });

  // The owner, 2026-12-05: a carry that is not the goal word for word is the agent's, kept as written and said on the card.
  it.each(['Saved project metadata', 'metadata'].flatMap((carry) => (['off', 'on'] as const).map((word) => ({ carry, word }))))('keeps card-only carry "$carry" as written, with a note, own calls $word', async ({ carry, word }) => {
    const h = bootHarness();
    h.store.insertMemory({ kind: 'project', text: 'Saved project metadata', repo: '', source: 'repo', provenance: 'scan' });
    const invalid = JSON.stringify({ tasks: [task({ line: 'fix the pane quote cut-off', carries: [carry] })] });
    const source = replyingPlanner(h, { word, answers: [invalid] });
    try {
      const result = await source.planner(GOAL);
      source.called(1);
      expect(source.prompts()[0]).toContain('Saved project metadata');
      expect(result.ok && result.value.tasks[0]?.carries).toEqual([carry]);
      expect(result.ok && result.value.notes).toEqual([`note: carried as written, not word for word from the goal — task 1: ${carry}`]);
    } finally { h.store.close(); }
  });

  it.each(carryCases)('keeps $mismatch in a carry as written on the first answer, with a note, own calls $word', async ({ carry, word }) => {
    const reworded = { tasks: [task({ line: 'fix the pane quote cut-off', carries: [carry] })] };
    const plan = await firstAnswer(reworded, word);
    expect(plan?.tasks[0]).toMatchObject({ carries: [carry], rules: [RULE] });
    expect(plan?.notes).toEqual([`note: carried as written, not word for word from the goal — task 1: ${carry}`]);
  });

  // g305, 2026-12-04: a worker copied the goal word for word behind the prompt's own "Goal: " head; refused as reworded,
  // a second worker planned the whole goal again.
  it.each(['Goal: ', 'Owner: ', "The owner's own words: "].flatMap((label) => (['off', 'on'] as const).map((word) => ({ label, word }))))('takes a literal carry behind the "$label" source label on the first answer, own calls $word', async ({ label, word }) => {
    const labelled = { tasks: [task({ line: 'fix the pane quote cut-off', carries: [`${label}${S41}`] })] };
    const plan = await firstAnswer(labelled, word);
    expect(plan?.tasks[0]?.carries).toEqual([`${label}${S41}`]);
  });

  it.each(invalidFindings)('keeps an invalid finding carry "$carry" as written beside the valid ones, with a note, own calls $word', async ({ word, carry }) => {
    const invalid = { tasks: [task({ line: 'fix the pane quote cut-off', carries: [S41, 'F1', carry] })] };
    const { prompts, plan, error } = await plannedFor([invalid], 'high', word, followup);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('carries names each by its ID alone (F1, F2, …)');
    expect(prompts[0]).toContain(`Investigation context (carry indexed findings by ID):\n${followup.report}`);
    expect(prompts[0]).toContain("Its summary, decisions and notes are investigation context, not the goal's own words");
    expect(error).toBe('');
    expect(plan?.tasks[0]?.carries).toEqual([S41, FINDING_TEXTS[0], carry]);
    expect(plan?.tasks[0]?.rules).toEqual([RULE]);
    expect(plan?.notes).toEqual([`note: carried as written, not word for word from the goal — task 1: ${carry === 'F99' ? 'unknown investigation finding F99' : carry}`]);
  });

  it.each(['off', 'on'] as const)('keeps finding-shaped literals and handoff notes without a structured finding context, own calls %s', async (word) => {
    const handed = 'Handoff notes:\n  Keep the owner’s quoted "status  count".';
    const literal = { tasks: [task({ line: 'fix the pane quote cut-off', carries: ['F99', S41, handed] })] };
    const { prompts, plan } = await plannedFor([literal], 'high', word, { report: `${followup.report}\n${handed}` });
    expect(prompts).toHaveLength(1);
    expect(plan?.tasks[0]?.carries).toEqual(['F99', S41, handed]);
    expect(plan?.tasks[0]?.rules).toEqual([RULE]);
  });

  it('takes a plan that says a task comes after another and waits on none on its first answer, saying both on the card', async () => {
    const loose = { tasks: [task({ line: 'fix the pane quote cut-off', carries: ['planner-authored specification'] }), task({ line: 'fix S42 after S41 is reviewed and landed' })] };
    const plan = await firstAnswer(loose);
    expect(plan?.tasks.map((t) => t.depends_on)).toEqual([[], []]);
    expect(plan?.notes).toEqual([
      'note: carried as written, not word for word from the goal — task 1: planner-authored specification',
      'note: says it comes after another task, with no depends_on — task 2: fix S42 after S41 is reviewed and landed',
    ]);
  });

  it('asks for the goal’s findings word for word, its worker rules apart, and the order it states', async () => {
    const prompt = await asked('high');
    // A plan with no investigation report has no finding IDs: told of them, g206's first plan (2026-10-28) carried "F1",
    // was refused three times and ran as one task.
    expect(prompt).not.toContain('F1, F2');
    expect(prompt).toContain('carries copies, word for word, every finding (with its file:line and its quotes)');
    expect(prompt).toContain('Include every specification this task builds and all applicable shared requirements, including constraints and acceptance checks.');
    expect(prompt).toContain('original line breaks, indentation and quoted whitespace');
    expect(prompt).toContain('The Goal and owner sections supply the words carries may copy.');
    expect(prompt).toContain('The Project card, planning rules, repo map, size and already-running board are context, never goal words.');
    expect(prompt).toContain('never put them in the line or in carries');
    expect(prompt).toContain('"after X is reviewed and landed", "uses X\'s result"');
    expect(prompt).toContain('"carries":[],"rules":[]');
  });

  // g166 (2026-10-28): task 0 said "after the diff answer landed" of the app, was asked which task it came after — there
  // is none before it — and the goal waited on a person.
  it('takes a plan with no stated order on its first answer, both tasks free to start together', async () => {
    const free = { tasks: [task({ line: 'fix the pane quote cut-off, redrawn after the diff answer landed', carries: [S41] }), task({ line: 'tidy the pane test names' })] };
    const { prompts, plan } = await plannedFor([free]);
    expect(prompts).toHaveLength(1);
    expect(plan?.tasks.map((t) => t.depends_on)).toEqual([[], []]);
  });

  it('says no chain whose lines state the order, below high', () => {
    const t = (line: string, depends: readonly number[]): Plan['tasks'][number] => ({ line, mode: 'implement', depends_on: [...depends], adapter: null });
    expect(oneChain({ tasks: [t('fix S41', []), t('fix S42 after S41 is reviewed and landed', [0]), t('fix S43 once S42 lands', [1])] })).toBe(false);
    expect(oneChain({ tasks: [t('fix S41', []), t('fix S42', [0]), t('fix S43, which uses task 1’s result', [1])] })).toBe(false);
    expect(oneChain({ tasks: [t('fix S41', []), t('fix S42', [0]), t('fix S43', [1])] })).toBe(true);
  });
});
