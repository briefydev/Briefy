// User flow: merging — a goal's task branches land in dependency order and a conflict becomes one fix task.
// E29 — integration (A2, §11l step 3): three task branches, one seeded conflict. The goal branch takes them in
// dependency order, a dependent starts from it (so it sees its predecessor's code, not only its summary), the
// conflict becomes exactly one fix task, and the goal reports once. Git is the judge; the workers are scripted.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlan } from '../../core/goal.js';
import { FIX_MARKER } from '../../harness/integrate.js';
import { isDocsTask } from '../../harness/goal-docs.js';
import { diffOf } from '../../harness/branch-diff.js';
import type { SpawnOptions } from '../../workers/adapter.js';
import type { GoalRow, TaskRow } from '../../memory/store.js';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { GOAL_MET, OK_COLUMN, allPass, askedOf, bootPlanned, mustBoot, oneActAdapter, playGoal, ratio, readIn, reportWith, runEval, sampleOf, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = {
  readonly landedFirst: boolean;
  readonly inherited: boolean;
  readonly conflicts: number;
  readonly fixTasks: number;
  readonly bothInGoal: boolean;
  readonly goalState: string;
  readonly diffPaths: number;
};

const PLAN = JSON.stringify({
  tasks: [
    { line: 'write one into a.txt', depends_on: [] },
    { line: 'write two into a.txt', depends_on: [] },
    { line: 'add c.txt naming what a.txt says', depends_on: [0] },
  ],
});

const CHECKS = 6;
const ORDER_CHECKS = 2;
const SHA = 7;
const SUMMARY_CHARS = 90;
const A = 'a.txt';
const C = 'c.txt';

const read = (dir: string, file: string): string => readIn(dir, file).trim();

const act = (o: SpawnOptions, brief: string): WorkerEvent => {
  const asked = askedOf(brief);
  if (asked.includes(FIX_MARKER)) {
    const branch = /git merge ([^\s`]+)/u.exec(asked)?.[1] ?? '';
    // A worker resolving a conflict does exactly what a developer would: merge, resolve, commit.
    try {
      execFileSync('git', ['-C', o.cwd, 'merge', '--no-commit', branch], { stdio: 'ignore' });
    } catch {
      writeFileSync(join(o.cwd, A), 'one and two\n');
    }
    writeFileSync(join(o.cwd, A), 'one and two\n');
    execFileSync('git', ['-C', o.cwd, 'add', A]);
    execFileSync('git', ['-C', o.cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'resolve the conflict']);
    return reportWith(`resolved ${branch} into the goal branch`, [A]);
  }
  if (isDocsTask(asked)) {
    // The goal's one docs task (task row 37): it writes the shared docs, which no task of the goal touched.
    writeFileSync(join(o.cwd, 'README.md'), '# greeting\n');
    commitAll(o.cwd, 'the docs, once for the goal');
    return reportWith('wrote the README once for the goal', ['README.md']);
  }
  if (asked.includes('add c.txt')) {
    // The proof that a dependent inherits code and not only a summary: its checkout already holds task #1's work.
    const seen = read(o.cwd, A);
    writeFileSync(join(o.cwd, C), `a.txt said: ${seen}\n`);
    commitAll(o.cwd, 'note what a.txt says');
    return reportWith(`saw a.txt as "${seen}"`, [C]);
  }
  const text = asked.includes('write one') ? 'one' : 'two';
  writeFileSync(join(o.cwd, A), `${text}\n`);
  commitAll(o.cwd, `write ${text}`);
  return reportWith(`wrote ${text}`, [A]);
};

const scripted: WorkerAdapter = oneActAdapter(act);

type Run = Metrics & { readonly note: string };

type Judged = { readonly seen: readonly string[]; readonly tasks: readonly TaskRow[]; readonly goalPath: string; readonly state: string; readonly diff: string };

/** Every claim this eval makes, read off git and the board — no timing, no prose. */
const judge = (j: Judged): Metrics => ({
  landedFirst: j.seen.indexOf('started:3') > 0 && j.seen.slice(0, j.seen.indexOf('started:3')).some((e) => e.startsWith('landed:1:')),
  // Whichever of the two racing tasks conflicted, the dependent must start with its predecessor's work in hand.
  inherited: j.tasks.find((t) => t.id === '3')?.summary.includes('saw a.txt as "one') === true,
  conflicts: j.seen.filter((e) => e.endsWith(':conflict')).length,
  fixTasks: j.tasks.filter((t) => t.brief.includes(FIX_MARKER)).length,
  bothInGoal: read(j.goalPath, A) === 'one and two' && read(j.goalPath, C) !== '',
  goalState: j.state,
  diffPaths: j.diff.split('\n').filter((l) => l.startsWith('diff --git')).length,
});

type Booted = Awaited<ReturnType<typeof mustBoot>>;

const boardOf = (b: Booted): { readonly tasks: readonly TaskRow[]; readonly goal: GoalRow | undefined } => {
  const rows = b.store.tasks();
  const goals = b.store.goals();
  return { tasks: rows.ok ? rows.value : [], goal: goals.ok ? goals.value[0] : undefined };
};

/** What the run looked like, for the eval's own output: the order, every row, and the goal branch. */
const describe = (seen: readonly string[], tasks: readonly TaskRow[], goal: GoalRow | undefined): string => {
  const rows = tasks.map((t) => `#${t.id} ${t.state} base=${(t.base ?? '-').slice(0, SHA)} ${t.branch ?? '-'} :: ${t.summary.replace(/\n/gu, ' ').slice(0, SUMMARY_CHARS)}`);
  return `${seen.join(' · ')}\n  ${rows.join('\n  ')}\n  goal=${goal?.branch ?? '-'} base=${(goal?.base ?? '-').slice(0, SHA)}`;
};

const exercise = async (): Promise<Run> => {
  const repo = await fixtureRepo({ [A]: 'base\n' }, 'base');
  // A goal ends done only once a reviewer finds it met (S248); here that reviewer is scripted, as the workers are.
  const b = await bootPlanned(repo, [scripted], parsePlan(PLAN) ?? { tasks: [] }, [GOAL_MET]);
  const seen = await playGoal(b, 'change the greeting twice and note it');
  const { tasks, goal } = boardOf(b);
  const diff = await diffOf(b.store, repo, goal?.id ?? 'g1');
  const goalPath = goal?.worktree ?? '';
  const metrics = judge({ seen, tasks, goalPath, state: goal?.state ?? '?', diff: diff.ok ? diff.value : '' });
  write(`  goal tree: a.txt=${JSON.stringify(read(goalPath, A))} c.txt=${JSON.stringify(read(goalPath, C))}`);
  const note = describe(seen, tasks, goal);
  await b.stop();
  return { ...metrics, note };
};

await runEval<Metrics>({
  id: 'e29',
  casesPath: 'src/evals/sets/e29.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'order', label: 'landed before the dependent started', align: 'right' },
    { key: 'conflict', label: 'conflict → one fix task → both in the goal', align: 'right' },
  ],
  footer: 'gate: a dependent starts from the goal branch with its predecessor\'s code · a conflicting branch is one fix task · the goal branch holds every task\'s work and reports once',
  run: async () => {
    const r = await exercise();
    const passed = [r.landedFirst, r.inherited, r.conflicts === 1, r.fixTasks === 1, r.bothInGoal, r.goalState === 'done'];
    const okAll = passed.every(Boolean);
    write(`  goal ${okAll ? 'ok ' : 'BAD'} order=${String(r.landedFirst)} inherited=${String(r.inherited)} conflicts=${String(r.conflicts)} fixTasks=${String(r.fixTasks)} bothInGoal=${String(r.bothInGoal)} state=${r.goalState} diff=${String(r.diffPaths)} files`);
    write(`  events: ${r.note}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e29', candidate: 'integration', caseId: 'e29-01', ok: okAll, metrics: r })];
    return [allPass('integration', samples, { order: ratio([r.landedFirst, r.inherited].filter(Boolean).length, ORDER_CHECKS), conflict: ratio(passed.filter(Boolean).length, CHECKS) })];
  },
});
