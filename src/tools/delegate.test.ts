// A typed line of several pieces is one goal (proof run 16, 2026-09-26): filed as a lone task, its first piece
// shipped and the rest never did. Wave 7: the chat lists the pieces in `tasks`, and two or more are a goal's linked
// tasks; a line that numbers pieces the chat did not list is one task, and its ack says so.
import { approveGoal } from '../harness/accepted-goal-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { delegate } from './delegate.js';
import { toolCtx } from './fixture.js';
import { bootHarness, goalRunnerOn, noTasks, reportDone } from '../harness/fixture.js';
import { delegated } from '../harness/delegated.js';
import { type Mode, parseBriefLine } from '../core/intent.js';
import { err, ok } from '../core/result.js';
import * as worktree from '../workers/worktree.js';
import * as checks from '../harness/checks.js';
import * as integration from '../harness/integrate.js';
import * as credit from '../harness/credit.js';
import * as messages from '../harness/merge-way.js';
import { taskIn, taskRows } from '../memory/store.js';
import { branchedRepo, gitSync } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

/** What the filing door hears from each call, each made on its typed line. */
const doorHears = async (calls: readonly (readonly [Parameters<typeof delegate.invoke>[0], string])[]) => {
  const ctx = toolCtx();
  const file = vi.fn(ctx.file);
  for (const [input, turnLine] of calls) await delegate.invoke(input, { ...ctx, file, turnLine });
  return file.mock.calls.map((call) => call[1]);
};

/** The owner's own line from the proof runs, as typed. */
const DASHBOARD = 'Build an admin dashboard. Features - (1) app shell with a collapsible sidebar, (2) Overview page with 4 KPI cards, (3) Users page with a table, (4) Orders page with status tabs, (5) Settings page with a profile form. Ship it as separate pull requests, one per feature with the shell first, and merge each PR into main before starting the next one.';
const brief = { task: 'Build only the app shell', doneWhen: [], constraints: [] };
const startedIds = (s: ReturnType<typeof goalRunnerOn>): readonly string[] => s.started.map((r) => r.taskId);

/** What the tool says of a line: the front adds the door and the turn. */
type Asked = Omit<Parameters<typeof delegated>[2], 'origin'>;
/** The door as the front fills it for the chat's turn t1. */
const fromChat = (options: Asked): Parameters<typeof delegated>[2] => ({ origin: { kind: 'delegated', ref: 't1' }, ...options });
const filingOn = (h: ReturnType<typeof bootHarness>, join: typeof noTasks.join, repo = process.cwd()) =>
  (task: string, options: Asked = {}): Promise<string> =>
    delegated({ ...h, cwd: repo, repo, tasks: { ...noTasks, join }, offer: () => Promise.resolve(err('no setup needed')) }, task, fromChat(options));

/** A real filing door on this checkout whose contract does not parse, so the task it files is parked, never started. */
const parkedFiling = (h: ReturnType<typeof bootHarness>): { readonly file: (task: string, options?: Asked) => Promise<string>; readonly restore: () => void } => {
  const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('base'));
  const contract = vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ source: 'malformed', checks: [], note: 'Leave this filed task parked' });
  const file = (task: string, options: Asked = {}): Promise<string> => delegated({ ...h, cwd: process.cwd(), repo: process.cwd(), tasks: noTasks, offer: () => Promise.resolve(err('no setup needed')) }, task, fromChat(options));
  return { file, restore: () => { contract.mockRestore(); git.mockRestore(); h.store.close(); } };
};

/** `line` filed through the delegate with nothing else said, as one implement task; `then` reads the harness it filed into. */
const filedOne = async (line: string, then: (h: ReturnType<typeof bootHarness>) => void): Promise<void> => {
  const h = bootHarness();
  const { file, restore } = parkedFiling(h);
  try {
    const result = await delegate.invoke({ task: line, doneWhen: [], constraints: [] }, { ...toolCtx(process.cwd(), h), turnLine: line, file });
    expect(result.ok ? result.value : result.error).toContain('→ implement #1');
    then(h);
  } finally { restore(); }
};

const said = async (line: string, o: { readonly mode?: Mode | undefined } = {}): Promise<string> => {
  const filed = await delegate.invoke({ ...brief, ...o }, { ...toolCtx(), turnLine: line });
  return filed.ok ? String(filed.value) : `refused: ${filed.error}`;
};

describe('the pieces the chat lists go out as one goal', () => {
  onHost('starts a dependent chat task with its prerequisite files after a real goal merge', async () => {
    const source = 'export const renewBatch = () => "renewed";\n';
    const { repo, base } = await branchedRepo({ files: { 'README.md': 'shared work\n' }, branch: 'task/store', then: { 'src/store-prs.ts': source } });
    gitSync(repo, ['checkout', '-q', '-b', 'goal/shared']);
    const h = bootHarness();
    const goal = h.store.addGoal('Renew batches before using their store');
    if (!goal.ok) throw goal.error;
    h.store.updateGoal(goal.value, { state: 'running', branch: 'goal/shared', worktree: repo, base });
    approveGoal(h, goal.value, ['the accepted work']);
    let release = (): void => { throw new Error('landing not ready'); };
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const realLand = integration.landBranch;
    const landing = vi.spyOn(integration, 'landBranch').mockImplementation(async (...args) => { await waiting; return realLand(...args); });
    const s = goalRunnerOn(h, { plan: null, answer: null, repo });
    const ctx = { ...toolCtx(repo, h), file: filingOn(h, s.goals.join, repo) };
    try {
      expect((await delegate.invoke({ task: 'Add batch renewal', onGoal: goal.value }, ctx)).ok).toBe(true);
      await vi.waitFor(() => { expect(startedIds(s)).toEqual(['1', '2']); });
      h.store.updateTask('2', { state: 'running', workerId: 'writer', branch: 'task/store', base });
      expect((await delegate.invoke({ task: 'Use batch renewal in the intent table', depends_on: ['2'] }, ctx)).ok).toBe(true);
      reportDone(h, '2');
      await vi.waitFor(() => { expect(landing).toHaveBeenCalledTimes(1); });
      expect(taskIn(h.store, '3')).toMatchObject({ dependsOn: '["2"]', state: 'queued' });
      expect(gitSync(repo, ['ls-tree', 'goal/shared', '--', 'src/store-prs.ts'])).toBe('');
      expect(startedIds(s)).toEqual(['1', '2']);
      release();
      await vi.waitFor(() => { expect(s.started[2]).toMatchObject({ taskId: '3', opts: { from: 'goal/shared' } }); });
      const from = s.started[2]?.opts?.from ?? '';
      expect(gitSync(repo, ['show', `${from}:src/store-prs.ts`])).toBe(source.trim());
      expect(h.seen.filter((e) => e.type === 'goal.landed')).toMatchObject([{ taskId: '2', outcome: 'landed' }]);
    } finally { release(); s.goals.stop(); landing.mockRestore(); h.store.close(); }
  });

  it('stores chat dependencies and queues B until A lands on their shared branch', async () => {
    const h = bootHarness();
    h.store.addGoal('Batch renewal, then the merge-intent table using that store');
    h.store.updateGoal('g1', { state: 'running', branch: 'goal/shared', worktree: '/stand-in-goal', base: 'base' });
    approveGoal(h, 'g1', ['the accepted work']);
    const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('base'));
    let landed = false;
    let release = (): void => { throw new Error('merge has not started'); };
    const merged = new Promise<void>((resolve) => { release = resolve; });
    const ancestor = vi.spyOn(integration, 'isLanded').mockImplementation((_goal, branch) => Promise.resolve(branch === 'task/a' && landed));
    const land = vi.spyOn(integration, 'landBranch').mockImplementation(async () => {
      await merged;
      landed = true;
      return ok({ kind: 'landed' });
    });
    const credited = vi.spyOn(credit, 'creditedWhereTaken').mockImplementation((_o, message) => Promise.resolve({ message, omitted: '' }));
    const worded = vi.spyOn(messages, 'worded').mockImplementation((_git, _repo, o) => Promise.resolve(ok({ message: o.message, dropped: [], why: '' })));
    const s = goalRunnerOn(h, { plan: null, answer: null });
    const file = filingOn(h, s.goals.join);
    const ctx = { ...toolCtx(process.cwd(), h), file, turnLine: 'Batch renewal, then the table using that store' };
    try {
      const first = await delegate.invoke({ task: 'Add batch renewal in store-prs.ts', onGoal: 'g1', mode: 'implement' }, ctx);
      expect(first.ok && first.value).toContain('→ implement #2 on goal g1');
      await vi.waitFor(() => { expect(startedIds(s)).toEqual(['1', '2']); });
      h.store.updateTask('2', { state: 'running', workerId: 'w1', branch: 'task/a' });
      const second = await delegate.invoke({ task: 'Build the merge-intent table using task #2’s store', depends_on: ['2'], mode: 'implement' }, ctx);
      expect(second.ok && second.value).toContain('→ implement #3 on goal g1');
      await vi.waitFor(() => { expect(taskIn(h.store, '3')).toMatchObject({ goalId: 'g1', dependsOn: '["2"]', state: 'queued', lastAction: 'after #2' }); });
      expect(startedIds(s)).toEqual(['1', '2']);
      reportDone(h, '2');
      await vi.waitFor(() => { expect(land).toHaveBeenCalledTimes(1); });
      expect(startedIds(s)).toEqual(['1', '2']);
      expect(h.seen.filter((e) => e.type === 'goal.landed')).toEqual([]);
      release();
      await vi.waitFor(() => { expect(startedIds(s)).toEqual(['1', '2', '3']); });
      expect(h.seen.filter((e) => e.type === 'goal.landed')).toMatchObject([{ goalId: 'g1', taskId: '2', outcome: 'landed' }]);
      expect(s.started[2]).toMatchObject({ opts: { from: 'goal/shared' } });
      expect(s.started[2]?.line).toContain('task #2: 2 landed');
    } finally {
      release(); s.goals.stop(); git.mockRestore(); ancestor.mockRestore(); land.mockRestore(); credited.mockRestore(); worded.mockRestore(); h.store.close();
    }
  });

  it('refuses unusable chat prerequisites without filing or starting a task', async () => {
    const h = bootHarness();
    h.store.addGoal('shared work');
    h.store.updateGoal('g1', { state: 'running', branch: 'goal/shared' });
    approveGoal(h, 'g1', ['the accepted work']);
    const s = goalRunnerOn(h, { plan: null, answer: null });
    const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('base'));
    const file = filingOn(h, s.goals.join);
    try {
      const ctx = { ...toolCtx(process.cwd(), h), file };
      const malformed = await delegate.invoke({ task: 'Use earlier work', depends_on: [0] }, ctx);
      expect(malformed.ok).toBe(false);
      const absent = await delegate.invoke({ task: 'Use earlier work', depends_on: ['999'] }, ctx);
      expect(absent.ok && absent.value).toBe('not filed: no prerequisite task #999');
      h.store.addTask('standalone work', 'implement');
      const alone = await delegate.invoke({ task: 'Use earlier work', depends_on: ['2'] }, ctx);
      expect(alone.ok && alone.value).toContain('has no shared goal branch');
      h.store.updateTask('2', { goalId: 'g2' });
      const foreign = await delegate.invoke({ task: 'Use earlier work', onGoal: 'g1', depends_on: ['2'] }, ctx);
      expect(foreign.ok && foreign.value).toContain('belongs to g2, not g1');
      expect(s.goals.join('g1', 'Use earlier work', 'implement', ['999'])).toEqual(err('no prerequisite task #999'));
      h.store.updateTask('2', { goalId: 'g1' });
      const broken = vi.spyOn(h.store, 'updateTask').mockReturnValueOnce(err(new Error('cannot save dependency')));
      try {
        expect(s.goals.join('g1', 'Use earlier work', 'implement', ['2'])).toEqual(err('cannot save dependency'));
      } finally { broken.mockRestore(); }
      expect(taskRows(h.store).map((r) => r.brief.split('\n')[0])).toEqual(['the accepted work', 'standalone work']);
      expect(s.started).toEqual([]);
    } finally { s.goals.stop(); git.mockRestore(); h.store.close(); }
  });

  // The owner, 2026-12-05: never a refusal. Wave 7: Briefy plans nothing itself — pieces the chat did not list are one
  // task: the chat lists them, or files a call each.
  it('files a line that numbers pieces none were listed for as one task, and says nothing of its own about the list', async () => {
    for (const mode of [undefined, 'implement'] as const) {
      const ctx = { ...toolCtx(), turnLine: DASHBOARD };
      const file = vi.spyOn(ctx, 'file');
      const got = await delegate.invoke({ ...brief, ...(mode === undefined ? {} : { mode }) }, ctx);
      expect(got.ok && String(got.value)).toBe(`→ implement #1: Build only the app shell`);
      expect(file.mock.calls[0]?.[1]?.plan).toBeUndefined();
    }
  });

  // Wave 7 (the owner's plan, "One-task requests run as a plain task"): two or more listed pieces are a goal's linked
  // tasks, each started once what it builds on has landed; one listed piece is a plain task, with no goal.
  it('hands two or more listed pieces to the filing door as linked tasks, and one as a plain task with no goal', async () => {
    const ctx = toolCtx();
    const file = vi.fn(ctx.file);
    const line = 'add a cache, then make the client use it';
    await delegate.invoke({ task: line, tasks: [{ task: 'add the cache' }, { task: 'make the client use it', after: [1] }] }, { ...ctx, file, turnLine: line });
    await delegate.invoke({ task: 'add the cache', tasks: [{ task: 'add the cache' }] }, { ...ctx, file, turnLine: 'add the cache' });
    expect(file.mock.calls[0]?.[1]?.plan?.tasks.map((t) => [t.line, t.mode, t.depends_on])).toEqual([['add the cache', 'implement', []], ['make the client use it', 'implement', [0]]]);
    expect(file.mock.calls[1]?.[1]?.plan).toBeUndefined();
  });

  it('keeps the title the chat gives a piece apart from its brief, and none where it gives none', async () => {
    const ctx = toolCtx();
    const file = vi.fn(ctx.file);
    const line = 'port the lexer and the parser';
    await delegate.invoke({ task: line, tasks: [{ task: 'port the lexer', title: 'Lexer' }, { task: 'port the parser' }] }, { ...ctx, file, turnLine: line });
    expect(file.mock.calls[0]?.[1]?.plan?.tasks.map((t) => [t.line, t.title])).toEqual([['port the lexer', 'Lexer'], ['port the parser', undefined]]);
  });

  it('runs a one-task request as a plain task: no goal row and no plan card', async () => {
    const h = bootHarness();
    const { file, restore } = parkedFiling(h);
    try {
      const got = await delegate.invoke({ task: 'add the cache', tasks: [{ task: 'add the cache' }] }, { ...toolCtx(process.cwd(), h), turnLine: 'add the cache', file });
      expect(got.ok ? got.value : got.error).toContain('→ implement #1');
      const goals = h.store.goals();
      expect([goals.ok && goals.value, taskRows(h.store).map((r) => [r.goalId, r.brief.split('\n')[0]])]).toEqual([[], [[null, 'add the cache']]]);
      expect(h.seen.some((e) => e.type.startsWith('goal.'))).toBe(false);
    } finally { restore(); }
  });

  const landedShipping = 'the landed request said "(1) a shell, (2) a users page; separate pull requests, one per feature".';
  it.each([
    ['investigate', 'One task, investigate only the already-landed fix described as "one PR per planned work (g276)": (1) inspect the guard, (2) report the cause.'],
    ['investigate', `Investigate the landed changes; ${landedShipping}`],
    ['review', `Review the landed changes; ${landedShipping}`],
    ['run', `Run the tests; ${landedShipping}`],
  ] as const)('files %s work quoting shipping wording: %s', async (mode, line) => {
    const ctx = { ...toolCtx(), turnLine: line };
    const file = vi.spyOn(ctx, 'file');
    const got = await delegate.invoke({ task: line, mode }, ctx);
    expect(got.ok).toBe(true);
    expect(file).toHaveBeenCalledExactlyOnceWith(line, { mode, owner: line, spec: { doneWhen: [], constraints: [] } });
  });

  it.each([
    ['(1) fix the parser', '(2) keep the guard', '(3) preserve the brief', '(4) add regression coverage'],
    ['1) fix the parser', '2) keep the guard', '3) preserve the brief', '4) add regression coverage'],
    ['1. fix the parser', '2. keep the guard', '3. preserve the brief', '4. add regression coverage'],
  ])('files numbered parts of one change as chosen: %s', async (task, ...constraints) => {
    const input = { task, constraints, doneWhen: ['The single fix works'] };
    const line = [task, ...constraints].join('\n');
    const ctx = toolCtx();
    const file = vi.fn(ctx.file);
    const got = await delegate.invoke(input, { ...ctx, file, turnLine: line });
    expect(got.ok).toBe(true);
    expect(file).toHaveBeenCalledTimes(1);
    expect(file).toHaveBeenCalledWith(task, { owner: line, spec: { doneWhen: input.doneWhen, constraints } });
  });

  // Piece 5 of the cards step: the chat names where the work belongs, and the filing door hears it.
  it('hands the project it names to the filing door, and nothing where it names none', async () => {
    // The chat names a new project's folder itself: the name rides to the door as it gave it.
    const said = await doorHears([[{ task: 'cut a reel for Rosie', project: 'new' }, 'cut a reel for Rosie'], [{ task: 'cut a reel' }, 'cut a reel'], [{ task: 'cut the wedding film', project: 'new: Wedding film' }, 'cut the wedding film']]);
    expect(said.map((s) => s?.project)).toEqual(['new', undefined, 'new: Wedding film']);
  });

  it('hands the full review the user asked for to the filing door, on the task and on every part of a goal', async () => {
    const said = await doorHears([
      [{ task: 'add the cache', review: 'full' }, 'add the cache and have someone review it properly'],
      [{ task: 'add a cache, then use it', review: 'full', tasks: [{ task: 'add the cache' }, { task: 'use it', after: [1] }] }, 'add a cache, then use it; review it properly'],
      [{ task: 'add the cache' }, 'add the cache'],
    ]);
    expect(said.map((s) => [s?.review, s?.plan?.review])).toEqual([['full', undefined], ['full', 'full'], [undefined, undefined]]);
  });

  it('hands the separate commits the user asked for to the filing door, on the task and on the goal', async () => {
    const said = await doorHears([
      [{ task: 'add the cache', commits: 'separate' }, 'add the cache, separate commits please'],
      [{ task: 'add a cache, then use it', commits: 'separate', tasks: [{ task: 'add the cache' }, { task: 'use it', after: [1] }] }, 'add a cache, then use it, in separate commits'],
      [{ task: 'add the cache' }, 'add the cache'],
    ]);
    expect(said.map((s) => [s?.commits, s?.plan?.commits])).toEqual([['separate', undefined], ['separate', 'separate'], [undefined, undefined]]);
  });

  // What the person typed is the task, whole: a heading, a header, a YAML key or a list is never read out of it as a
  // done-when or a constraint. Those are the delegate's own fields.
  it.each([
    'Fix the filing parser\nDone when:\n1. A task is filed once\n2. Every acceptance check reaches its worker',
    'Fix the filing parser\n## Done means\n- A task is filed once\nAcceptance criteria:\n* every check reaches its worker',
    'Fix the client so it sends these headers:\nAccept: application/json\nContent-Type: application/json\nthen retry on 500',
    'Put this in ci.yml:\ntasks:\n  - name: build\n    run: make\nconstraints:\n  - os: linux\ngoal: ship',
    'Add a cookie banner\nAccept\nReject\nbuttons, side by side',
    'In the solver module\nconstraints: are stored in a Set, change it to a Map\nand update the tests',
    'Write this:\n\n    goal: 1\n\tall:\r\n    constraints: none\n\nand test it',
  ])('files a typed brief of several lines as one task, whole: %j', async (typed) => {
    await filedOne(typed, (h) => {
      const rows = h.store.tasks();
      if (!rows.ok) throw rows.error;
      expect(rows.value).toHaveLength(1);
      expect(parseBriefLine(rows.value[0]?.brief ?? '')).toEqual({ task: typed, constraints: [], doneWhen: [] });
      expect(h.seen.find((e) => e.type === 'task.created')).toMatchObject({ brief: rows.value[0]?.brief, compiled: { task: typed, constraints: [], doneWhen: [] } });
    });
  });

  it('hands the checks it names to the filing door, on the task or on the piece that turns them green, and refuses them anywhere else', async () => {
    const [alone, goal, none] = await doorHears([
      [{ ...brief, checks: ['test'] }, 'make the tests pass'],
      [{ ...brief, tasks: [{ task: 'fix the tests', checks: ['test'] }, { task: 'then the docs' }] }, 'fix the tests, then the docs'],
      [brief, 'add a shell'],
    ]);
    expect([alone?.checks, alone?.spec?.doneWhen]).toEqual([['test'], ['the project’s declared check `test` passes']]);
    expect([goal?.checks, goal?.plan?.tasks.map((t) => t.checks)]).toEqual([undefined, [['test'], undefined]]);
    expect([none?.checks, none?.spec?.doneWhen]).toEqual([undefined, []]);
    expect(await doorHears([
      [{ ...brief, checks: ['test'], tasks: [{ task: 'a' }, { task: 'b' }] }, 'a, then b'],
      [{ ...brief, checks: ['test'], mode: 'investigate' }, 'why is it red'],
    ])).toEqual([]);
  });

  it('files the delegate’s fields as the done-when and constraints, each as given, beside a task kept whole', async () => {
    const h = bootHarness();
    const { file, restore } = parkedFiling(h);
    const task = 'Send the request with:\nAccept: text/html';
    try {
      await delegate.invoke({ task, doneWhen: ['* matches every path', '1. the body is printed'], constraints: ['Goal: 2-1 stays in the ticker'] }, { ...toolCtx(process.cwd(), h), turnLine: task, file });
      const rows = h.store.tasks();
      expect(parseBriefLine(rows.ok ? rows.value[0]?.brief ?? '' : '')).toEqual({ task, doneWhen: ['* matches every path', '1. the body is printed'], constraints: ['Goal: 2-1 stays in the ticker'] });
    } finally { restore(); }
  });

  // The owner's plan, wave 4: a call that names no mode files implement, whatever its words say, and its brief is the
  // task as given — no template line and no done-when Briefy writes for it.
  it('files a call with no mode as implement, its brief the task as given with no line added', async () => {
    const line = 'Review the error paths and investigate why the parser drops a field';
    await filedOne(line, (h) => { expect(taskRows(h.store).map((r) => [r.mode, r.brief])).toEqual([['implement', line]]); });
  });

  it('files a single piece of work as a task, and never counts a version or a lone number as a list', async () => {
    expect(await said('fix the empty state on the Users page')).toBe('→ implement #1: Build only the app shell');
    expect(await said('bump node to 24.1 and fix step 3. of the wizard')).toBe('→ implement #1: Build only the app shell');
    // An event turn carries no typed line: nothing is read into it.
    expect(await said('')).toBe('→ implement #1: Build only the app shell');
  });
});
