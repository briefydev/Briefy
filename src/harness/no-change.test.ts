// #153 (2026-10-07): "Hello", typed into the `+` box, was compiled, handed to a worker that rightly committed nothing,
// and failed the verifier. The worker explains the no-change intent; the verifier refuses the empty branch, and
// recourse ends the task done as its report said, the summary's first line quoted in a note.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Store } from '../memory/store.js';
import { WITHDRAWN } from './ask.js';
import { adapterOf, mustBoot, NO_AUTH, rowOf } from '../evals/kit.js';
import { newestVerdict, verdictGate } from './nothing-ran.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { commitAll, fixtureRepo, gitSync, GREEN, RED_TEST, redRepo } from '../workers/fixture.js';
import { emptyReport, type Report } from '../workers/report.js';
import { UNGATED } from '../core/words.js';
import { ok } from '../core/result.js';
import type { JudgeModel } from './arbiter.js';

/** A worker that keeps every line it is sent, calls `heard`, and reports at once. */
const recording = (sent: string[], heard: () => void): WorkerAdapter =>
  adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    heard();
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: emptyReport({ summary: 'nothing to do here: the line is a greeting and asks for no repo change' }) });
  }, undefined, false);

/** What a worker's turn does in its checkout on its `round`th send, as the report it gives. */
type Work = (cwd: string, round: number) => Promise<Partial<Report>>;
/** A worker that keeps every line it is sent and reports what `work` did. */
const working = (sent: string[], work: Work): WorkerAdapter =>
  adapterOf((o) => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    yield { type: 'output', output: emptyReport(await work(o.cwd, sent.push(input))) };
  }, undefined, false);
/** `path` written and committed, as the change a report names. */
const committed = async (cwd: string, path: string, text: string): Promise<Report['changes']> => {
  await writeFile(join(cwd, path), text);
  commitAll(cwd, path);
  return [{ path, kind: 'modified', note: 'changed' }];
};
/** Reports done with no change, and makes the red test pass once the verifier sends its report back. */
const fixesWhenSentBack: Work = async (cwd, round) => (round === 1 ? { summary: 'done: the sum test passes' } : { summary: 'fixed the expectation', changes: await committed(cwd, RED_TEST, GREEN) });
/** Commits a note beside the red test each time it is sent, and reports that change. */
const notesBeside: Work = async (cwd, round) => ({ summary: 'done: the sum test passes', changes: await committed(cwd, 'note.txt', `${String(round)}\n`) });

/** A merge that brings a branch in and leaves every file as it stood. */
const mergesOnly: Work = (cwd) => {
  gitSync(cwd, ['merge', '-q', '--no-ff', '-m', 'take the branch in', gitSync(cwd, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'its own commit'])]);
  return Promise.resolve({ summary: 'merged the branch' });
};
/** Commits a lock file alone, which no count of a change shows. */
const locksOnly: Work = async (cwd) => ({ summary: 'updated the lock file', changes: await committed(cwd, 'package-lock.json', '{}\n') });

/** `goal`: task 1 filed as the one part of a running goal. `work`: what its worker does; absent, it reports no change.
 *  `asked`: the judge's model's answer to whether the task asked for a check red before it began to pass; absent, no.
 *  `mustPass`: the declared checks task 1 is filed to turn green. `counted`: its row is read once its change was counted. */
type Held = { readonly goal?: true; readonly work?: Work; readonly asked?: boolean; readonly mustPass?: readonly string[]; readonly counted?: true };

/** Where `held` says so, task 1 filed first as the one part of a running goal of `line`. */
const asGoalPart = (store: Pick<Store, 'addGoal' | 'updateGoal' | 'ensureTask' | 'updateTask'>, line: string, held: Held | undefined): void => {
  if (held?.goal !== true) return;
  const goal = store.addGoal(line, line);
  if (!goal.ok) throw goal.error;
  store.updateGoal(goal.value, { state: 'running' });
  store.ensureTask('1', line, 'implement');
  store.updateTask('1', { goalId: goal.value });
};

/** Waits for task 1's change to be counted, where the test reads the count. */
const counted = async (b: Parameters<typeof rowOf>[0], held?: Held): Promise<void> => {
  if (held?.counted === true) await vi.waitFor(() => { expect(rowOf(b, '1')?.change).toBeDefined(); }, { timeout: 10_000 });
};

/** `line` run as task 1 in `repo` (absent, one that declares no check): what the worker was sent, where the row ended and what was said on it. */
const ranWith = async (line: string, held?: Held, repo?: Promise<string>): Promise<{ readonly sent: readonly string[]; readonly state: string; readonly summary: string; readonly brief: string; readonly failedChecks: readonly string[]; /** What its verdict says no check vouched for. */ readonly gate: string | null; readonly files: number | undefined; readonly unchanged: boolean; readonly notes: readonly string[]; readonly cards: readonly string[]; readonly judged: number }> => {
  const cwd = await (repo ?? fixtureRepo({ 'a.txt': 'a\n' }, 'base'));
  const sent: string[] = [], notes: string[] = [], cards: string[] = [];
  let judged = 0;
  const judgeModel: JudgeModel = () => () => { judged += 1; return Promise.resolve(ok(JSON.stringify({ asked: held?.asked ?? false }))); };
  const b = await mustBoot({ adapters: [held?.work === undefined ? recording(sent, () => undefined) : working(sent, held.work)], cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold', judgeModel });
  const failedChecks: string[] = [];
  b.bus.subscribe((e) => { if (e.type === 'task.verified') failedChecks.push(...e.checks.filter((c) => !c.ok).map((c) => c.evidence)); if (e.type === 'task.alert') notes.push(e.detail); });
  // A card nobody would answer is answered as a task that was stopped while it stood.
  b.bus.subscribe((e) => { if (e.type === 'question.asked') { cards.push(e.text); b.asker.answer(e.questionId, WITHDRAWN); } });
  if (b.runner === null) throw new Error('this boot has no runner');
  asGoalPart(b.store, line, held);
  if (held?.mustPass !== undefined) b.store.addTaskFrom({ kind: 'delegated', ref: 't1' }, line, 'implement', { mustPass: held.mustPass });
  await b.runner.run('1', line, 'implement');
  await counted(b, held);
  const row = rowOf(b, '1'), gate = verdictGate(newestVerdict(b.store, '1'));
  await b.stop();
  if (row === null) throw new Error('the run left no task row');
  return { sent, state: row.state, summary: row.summary, brief: row.brief, failedChecks, gate, files: row.change?.files, unchanged: row.unchanged === true, notes, cards, judged };
};

describe('a line that asks for no change', () => {
  it('starts on its floor spec, then ends an honest no-change report done after verifier refusal', async () => {
    const out = await ranWith('Hello');
    // The floor is the spec, kept before the worker starts: no spec is asked of it, and no second turn either.
    expect(out.sent.slice(1).map((line) => line.split('\n')[0])).toEqual([]);
    expect(out.sent.length).toBeGreaterThan(0);
    expect(out.sent[0]).toContain('Spec:\n');
    expect(out.sent[0]).not.toMatch(/^(?:Size|Legs): /mu);
    expect(out.brief).toContain('Size: small');
    expect(out.sent[0]).not.toContain('write your own short spec');
    expect(out.state).toBe('done');
    expect(out.summary).toBe('nothing to do here: the line is a greeting and asks for no repo change');
    expect(out.failedChecks).toContainEqual(expect.stringContaining('nothing was committed'));
    // No red check was passed over: the report said there was nothing to commit, and there was not.
    expect(out.gate).toBe(UNGATED);
  });

  // A change no count shows is still work to merge: only a branch the verdict found empty has nothing in it.
  it.each([
    ['an empty branch', undefined, true],
    ['a lock file alone', locksOnly, false],
    ['a merge that changes no file', mergesOnly, false],
  ] as const)('says a finished task changed nothing only of an empty branch: %s', async (_name, work, unchanged) => {
    const out = await ranWith('Hello', { counted: true, ...(work === undefined ? {} : { work }) });
    expect([out.state, out.files, out.unchanged]).toEqual(['done', 0, unchanged]);
  }, 60_000);

  // The owner, 2026-12-05: a filed task is never dropped as "nothing to change"; it runs, with a note.
  // The plan's second review (S5): a dropped row is no state a goal settles in, so a goal's part dropped here left its
  // goal waiting for good with no reason said.
  it.each([
    ['reaches its worker all the same: the row is never dropped for it', undefined],
    ['never drops a goal’s part that asks for no change: it goes to its worker like any part of the plan', { goal: true }],
  ] as const)('%s', async (_name, held) => {
    const { sent, state, summary } = await ranWith('Hello', held);
    expect([sent.length > 0, state === 'dropped', summary.startsWith('nothing to change in')]).toEqual([true, false, false]);
  }, 30_000);

  // A worker that changes nothing and reports done proves nothing by saying so: the declared checks run on the tree as it
  // stands. A red one the task asked to pass is the task's to turn green, so the report goes back, and the worker that
  // still changes nothing ends failed on that check. The judge's model is asked that once.
  it('sends a no-change report back where a check the task asked to pass is red, and never ends it done', async () => {
    const out = await ranWith('make the sum test pass', { asked: true }, redRepo('named'));
    expect(out.state).toBe('failed');
    expect(out.judged).toBe(1);
    expect(out.summary).toContain('verifier: committed, test failed');
    expect(out.sent).toHaveLength(2);
    expect(out.sent[1]).toContain('- test: $ node --test sum.test.mjs');
  }, 60_000);

  it('takes the work of a worker that turns the check it was asked to pass green once its no-change report came back', async () => {
    const out = await ranWith('make the sum test pass', { work: fixesWhenSentBack, asked: true }, redRepo('fixed'));
    expect([out.state, out.sent.length, out.summary]).toEqual(['done', 2, 'fixed the expectation']);
    expect(out.sent[1]).toContain('The verifier rejected the report');
  }, 60_000);

  // A red declared check holds: with no change and a check red as before the task, the task waits on the person's card,
  // on the dial a folder starts on too, and no further worker round is spent.
  it('holds a no-change report for the person where a check the task did not ask to pass is red, and never ends it done', async () => {
    const out = await ranWith('Hello', undefined, redRepo('unnamed'));
    expect(out.judged).toBe(1);
    expect(out.cards).toEqual(['finished with no change — test failed the same way before this task began']);
    expect([out.state === 'done', out.sent.length]).toEqual([false, 1]);
    expect(out.summary).toContain('held: finished with no change — test failed the same way before this task began');
  }, 60_000);

  it('names the checks that passed on the unchanged tree in the note', async () => {
    const green = fixtureRepo({ 'a.txt': 'a\n', '.briefy.json': JSON.stringify({ checks: [{ name: 'present', run: 'test -f a.txt' }] }) }, 'base');
    const out = await ranWith('Hello', undefined, green);
    expect([out.state, out.cards]).toEqual(['done', []]);
    expect(out.notes).toContain('nothing to do here: “nothing to do here: the line is a greeting and asks for no repo change” — finished with no change; present passed on the unchanged tree');
  }, 60_000);

  it('a short line that asks for work still goes to its worker', async () => {
    const { sent, state } = await ranWith('add hello.txt');
    expect(sent.length).toBeGreaterThan(0);
    expect(state).not.toBe('dropped');
  }, 30_000);

});

// A check red before the task began is set apart from the work, unless the judge's model says the task asked for it to
// pass. Then work that leaves it red goes back, and ends failed on that check when it comes back the same.
describe('work that leaves a check red that was red before the task began', () => {
  it('is taken, said still red as before, where the task did not ask for the check to pass', async () => {
    const out = await ranWith('add a note', { work: notesBeside }, redRepo('beside'));
    expect([out.state, out.sent.length, out.judged]).toEqual(['done', 1, 1]);
    expect(out.notes).toContainEqual(expect.stringContaining('the verifier: test failed the same way before this task began'));
  }, 60_000);

  it('goes back, and ends failed on the check, where the task asked for it to pass, the judge asked once', async () => {
    const out = await ranWith('make the sum test pass', { work: notesBeside, asked: true }, redRepo('asked'));
    expect([out.state, out.sent.length, out.judged]).toEqual(['failed', 2, 1]);
    expect(out.summary).toContain('verifier: test failed — the same check refused it twice with the same output');
    expect(out.notes.filter((n) => n.includes('before this task began'))).toEqual(['test failed the same way before this task began, and the task asked for it to pass — the worker’s to answer']);
  }, 60_000);

  it('goes back, and ends failed on the check, where the task was filed to turn it green, and no judge is asked', async () => {
    const out = await ranWith('make the sum test pass', { work: notesBeside, mustPass: ['test'] }, redRepo('filed'));
    expect([out.state, out.sent.length, out.judged]).toEqual(['failed', 2, 0]);
  }, 60_000);
});
