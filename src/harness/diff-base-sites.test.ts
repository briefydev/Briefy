// The readers of a task's diff, run where they read it (the review of #212): the verifier, after a fresh session too,
// and a room's `/done`. Each one used to read from the lease, and a test that called `diffBase` by hand stayed green
// with any of them put back; these go through the reader itself, so one put back fails here.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustBoot, NO_AUTH, observed, toolEvent, untilEvent, type Observed } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { seedStore } from '../memory/fixture.js';
import type { SpawnOptions, WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { commitFiles, gitIn, headSha, tempRepo } from '../workers/fixture.js';
import { emptyReport, reportIn, type Report } from '../workers/report.js';
import { board, roomDoneAt } from './task-fixture.js';
import { DECLARATION, declarationText } from './checks.js';
import { sweptOnto } from './landed.js';
import { reclaimSpent } from './reclaim.js';
import { turnLedger } from './room-ledger.js';

const TURN_MS = 800;

/** `main` moves on with a file of its own, and the task's checkout merges it in — what #203 did before it reported. */
const mergeMain = async (repo: string, cwd: string): Promise<void> => {
  await commitFiles(repo, { 'front-state.ts': 'main\n' }, 'main moves on');
  gitIn(cwd, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', 'main']);
};

/** The report of a worker that wrote `mine.ts`. */
const WROTE_MINE: WorkerEvent = { type: 'output', output: emptyReport({ summary: 'wrote mine.ts', changes: [{ path: 'mine.ts', kind: 'added', note: '' }] }) };

/** A scripted worker whose every turn is `send`, in the checkout it was spawned in. */
const adapterOf = (send: (o: SpawnOptions, input: string, signal?: AbortSignal) => AsyncGenerator<WorkerEvent>): WorkerAdapter => {
  const nothing = (): Promise<void> => Promise.resolve();
  return { capability: SCRIPTED, spawn: (o) => ({ id: o.workerId, capability: SCRIPTED, send: (input, signal) => send(o, input, signal), interrupt: nothing, close: nothing }) };
};

/** A daemon on one scripted worker over `repo`, with no review, and everything it says from here on heard. */
const booted = async (adapter: WorkerAdapter, repo: string, seam: { readonly turnMs?: number } = {}): Promise<Observed> => {
  const b = await mustBoot({ adapters: [adapter], ...seam, cwd: repo, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  await b.tasks.setReviewMode('off');
  return observed(b);
};

/** A fresh repo on `main` that declares a check, so code its tasks write is held to one rather than sent back for none. */
const declaredRepo = async (): Promise<string> => {
  const repo = await tempRepo();
  await commitFiles(repo, { [DECLARATION]: declarationText([{ name: 'ran', run: 'true' }]) }, 'checks');
  return repo;
};

/** A daemon on one scripted worker over a fresh repo on `main`, everything it said heard, and task 1 started. */
const started = async (adapter: (repo: string) => WorkerAdapter, seam: { readonly turnMs?: number } = {}) => {
  const repo = await declaredRepo();
  const { b, seen } = await booted(adapter(repo), repo, seam);
  if (b.runner === null) throw new Error('this boot has no runner');
  return { b, seen, running: b.runner.run('1', 'write mine.ts', 'implement') };
};

/** Task 1 stopped with `row`, then resumed with `told`: resolves once it has ended. */
const resumedToEnd = async (b: Observed['b'], row: Parameters<Observed['b']['store']['updateTask']>[1], told?: string): Promise<void> => {
  b.store.ensureTask('1', 'write mine.ts', 'implement');
  b.store.updateTask('1', { landsOn: 'main', ...row });
  const over = untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed');
  expect((await b.tasks.resume('1', told)).ok).toBe(true);
  await over;
};

/** `feat/mine-ts` with one commit past `main`, and the checkout on a branch cut from its tip, so a resume's lease starts there. */
const committedBefore = async (repo: string): Promise<{ readonly branch: string; readonly base: string }> => {
  const base = headSha(repo), branch = 'feat/mine-ts';
  gitIn(repo, ['checkout', '-qb', branch]);
  await commitFiles(repo, { 'mine.ts': 'mine\n' }, 'the task');
  gitIn(repo, ['checkout', '-qb', 'dev']);
  return { branch, base };
};

describe('the verifier reads a task’s diff from where its branch left main', () => {
  // #203: "report omits front-state.ts, spend.ts" — main's files, charged to a task that had merged main in.
  it('holds a task that merged main in to its own files, not main’s', async () => {
    const s = await started((repo) =>
      adapterOf(async function* send(o) {
        await commitFiles(o.cwd, { 'mine.ts': 'mine\n' }, 'the task');
        await mergeMain(repo, o.cwd);
        yield toolEvent('Edit', { file_path: 'mine.ts' });
        yield WROTE_MINE;
      }),
    );
    const outcome = await s.running;
    await s.b.stop();
    const verdicts = s.seen.flatMap((e) => (e.type === 'task.verified' ? [e] : []));
    expect(verdicts.length).toBeGreaterThan(0);
    expect(verdicts.flatMap((v) => v.checks.map((c) => c.evidence)).filter((said) => said.includes('front-state.ts'))).toEqual([]);
    expect(outcome.ok).toBe(true);
  }, 60_000);
});

// Live drive, 2026-12-15: a task that stopped on a question with nothing committed had its empty branch cleared away, and
// `/resume 2 <the answer>` failed on it: "fatal: not a valid object name: 'feat/function-discount'".
describe('a task stopped with nothing committed, its empty branch cleared from the list', () => {
  it('has its branch back and works on when it is resumed with the answer', async () => {
    const repo = await declaredRepo(), branch = 'feat/mine-ts';
    gitIn(repo, ['branch', branch]);
    const { b } = await booted(adapterOf(async function* send(o) {
      yield toolEvent('Edit', { file_path: 'mine.ts' });
      await commitFiles(o.cwd, { 'mine.ts': 'mine\n' }, 'the task');
      yield WROTE_MINE;
    }), repo);
    b.store.ensureTask('1', 'write mine.ts', 'implement');
    b.store.updateTask('1', { state: 'failed', branch, worktree: '', repo, landsOn: 'main', base: headSha(repo), summary: 'conflict: which name?' });
    await reclaimSpent(b.store, repo);
    expect(gitIn(repo, ['branch', '--list', branch])).toBe('');
    const over = untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed');
    expect((await b.tasks.resume('1', 'call it mine')).ok).toBe(true);
    await over;
    expect(board(b.store, '1')?.summary).toBe('wrote mine.ts');
    expect(gitIn(repo, ['log', '-1', '--format=%s', branch])).toBe('the task');
    await b.stop();
  }, 60_000);
});

describe('a silent leg’s fresh session hands the verifier a task’s diff from where its branch left main', () => {
  // #202's resume: the checkout is taken up again on the task's own branch, and its lease reads its base against the
  // checkout the developer is on — here one cut from the task's tip, so the lease's base is the task's HEAD. Read from
  // that lease, the commit the task already had was nothing, and a leg that ran past its clock failed as a worker that
  // wrote nothing; now that leg goes on from its checkout and the verifier reads the commit.
  it('hands the work a resumed task committed to the verifier when its clock runs out', async () => {
    const repo = await tempRepo();
    const had = await committedBefore(repo);
    let turns = 0;
    const worker = adapterOf(async function* send(_o, _input, signal) {
      turns += 1;
      if (turns > 1) { yield WROTE_MINE; return; }
      yield { type: 'text', text: 'Inspecting the committed work.' };
      await new Promise<void>((resolve) => {
        if (signal !== undefined) signal.addEventListener('abort', () => { resolve(); }, { once: true });
      });
    });
    const { b, seen } = await booted(worker, repo, { turnMs: TURN_MS });
    await resumedToEnd(b, { state: 'paused', ...had, summary: 'paused by a restart — /resume 1' });
    await b.stop();
    expect(seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : [])).filter((said) => said.includes('no checkpoint came'))).toEqual([]);
    expect(seen.some((e) => e.type === 'task.verified')).toBe(true);
  }, 60_000);
});

describe('a resumed task’s report names the files its branch changed since it left main', () => {
  /** Task 1 resumed on a branch that already has a commit, its lease based at that commit: what `turn` does and reports. */
  const resumed = async (turn: (cwd: string, forkedAt: string) => WorkerEvent): Promise<{ readonly state: string | undefined; readonly summary: string | undefined; readonly report: Report | null; readonly alerts: readonly string[] }> => {
    const repo = await declaredRepo(), had = await committedBefore(repo);
    const { b, seen } = await booted(adapterOf(async function* send(o) { yield await Promise.resolve(turn(o.cwd, had.base)); }), repo);
    await resumedToEnd(b, { state: 'failed', ...had, summary: 'its check failed' }, 'take it out if it is not needed');
    const row = board(b.store, '1');
    const ended = { state: row?.state, summary: row?.summary, report: reportIn(row?.report ?? null) };
    await b.stop();
    return { ...ended, alerts: seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : [])) };
  };

  it('ends with its reason where the work was taken back out and the report claims no change', async () => {
    const { state, summary, alerts } = await resumed((cwd, forkedAt) => {
      gitIn(cwd, ['reset', '-q', '--hard', forkedAt]);
      return { type: 'output', output: emptyReport({ summary: 'No change is needed' }) };
    });
    expect([state, summary]).toEqual(['done', 'No change is needed']);
    expect(alerts.filter((said) => said.startsWith('nothing to do here'))).toEqual(['nothing to do here: “No change is needed” — finished with no change; ran passed on the unchanged tree']);
  }, 60_000);

  it('names the work it had before the resume', async () => {
    const { report } = await resumed(() => WROTE_MINE);
    expect([report?.changes.map((c) => [c.path, c.kind, c.added]), report?.unheld]).toEqual([[['mine.ts', 'added', 1]], undefined]);
  }, 60_000);
});

describe('a room’s /done reads its diff from where its branch left main', () => {
  // #202: a resume leased the checkout at the task's own HEAD, and its row's base was moved there with it.
  it('checks a room resumed on a branch with commits against those commits', async () => {
    const cwd = await tempRepo();
    gitIn(cwd, ['checkout', '-qb', 'fix/room']);
    await commitFiles(cwd, { 'a.ts': 'a\n', 'b.ts': 'b\n' }, 'the room’s work');
    const resumedAt = headSha(cwd);
    const { done } = await roomDoneAt({ store: seedStore([]), repo: cwd, branch: 'fix/room', base: resumedAt, brief: 'write a.ts and b.ts', claimed: 'wrote a.ts and b.ts' });
    expect(done.ok ? done.value.changed.map((c) => c.file) : done.error).toEqual(['a.ts', 'b.ts']);
  });
});

describe('a task’s row records a base from its own repo when it starts', () => {
  const writes = async function* send(o: SpawnOptions): AsyncGenerator<WorkerEvent> {
    await commitFiles(o.cwd, { 'mine.ts': 'mine\n' }, 'the task');
    yield WROTE_MINE;
  };
  /** Task 1 started over a fresh repo, with main one commit on, whose row already names the base `planted` picks, and
   *  `branch` where an earlier run left it one that has taken main in: the base its row holds once it has run, its state
   *  after a look for work that landed, and the repo's first commit and its HEAD the run was cut from. */
  const startedOn = async (planted: (first: string) => Promise<string>, { branch, send = writes }: { readonly branch?: string; readonly send?: typeof writes } = {}): Promise<{ readonly recorded: string | null | undefined; readonly state: string | undefined; readonly first: string; readonly cut: string }> => {
    const repo = await declaredRepo();
    const first = headSha(repo);
    await commitFiles(repo, { 'old.ts': 'old\n' }, 'main moves on');
    if (branch !== undefined) gitIn(repo, ['branch', branch, 'main']);
    const { b } = await booted(adapterOf(send), repo);
    if (b.runner === null) throw new Error('this boot has no runner');
    b.store.ensureTask('1', 'write mine.ts', 'implement');
    b.store.updateTask('1', { base: await planted(first), landsOn: 'main', ...(branch === undefined ? {} : { branch }) });
    await b.runner.run('1', 'write mine.ts', 'implement');
    expect((await sweptOnto({ store: b.store, bus: b.bus, repo }, '')).ok).toBe(true);
    const row = board(b.store, '1');
    await b.stop();
    return { recorded: row?.base, state: row?.state, first, cut: headSha(repo) };
  };

  // S85, and five-repos (b5dd194b): a row id another repo's task held first kept that repo's base, a commit this checkout
  // does not have, and every reader of the row's base read the task's work from it.
  it('drops a base from another repo for the one its checkout was cut from', async () => {
    const { recorded, cut } = await startedOn(async () => {
      // A commit of its own: two fresh repos made in the same second share their first commit's SHA.
      const other = await tempRepo();
      await commitFiles(other, { 'theirs.ts': 'theirs\n' }, 'another repo’s task');
      return headSha(other);
    });
    expect(recorded).toBe(cut);
  }, 60_000);

  // The fork point is recorded once (`tasks.ts begin`): a base of its own repo's, behind main, stays.
  it('keeps a base of its own repo’s that its checkout descends from', async () => {
    const { recorded, first } = await startedOn((at) => Promise.resolve(at), { branch: 'feat/mine-ts' });
    expect(recorded).toBe(first);
  }, 60_000);

  it('records the commit its branch was cut from where main moved on after it was filed', async () => {
    const { recorded, state, cut } = await startedOn((at) => Promise.resolve(at));
    expect([recorded, state]).toEqual([cut, 'done']);
  }, 60_000);

  it('ends done, never merged, where it changed nothing and main moved on after it was filed', async () => {
    const { recorded, state, cut } = await startedOn((at) => Promise.resolve(at), {
      send: async function* send() { yield await Promise.resolve({ type: 'output', output: emptyReport({ summary: 'No change is needed' }) } as const); },
    });
    expect([recorded, state]).toEqual([cut, 'done']);
  }, 60_000);
});

/** A repo with a room's branch checked out, and the commit it forked from. */
const onRoomBranch = async (): Promise<{ readonly cwd: string; readonly base: string }> => {
  const cwd = await tempRepo();
  const base = headSha(cwd);
  gitIn(cwd, ['checkout', '-qb', 'fix/room']);
  return { cwd, base };
};

describe('a room’s /done reports a headline, not its CLI’s story', () => {
  // The review of task #331: the room's `task.done` sent the CLI's words whole, and without `needs`, where a worker's
  // is a headline with the story kept in `notes` for the trace.
  it('cuts a story to its headline, keeps the whole in notes, and says what needs you on task.done', async () => {
    const { cwd, base } = await onRoomBranch();
    await commitFiles(cwd, { 'a.ts': 'a\n' }, 'the room’s work');
    const story = 'I wrote a.ts in 3f9a2c1d. Then I read the route and checked it twice.';
    const { done, emitted } = await roomDoneAt({ store: seedStore([]), repo: cwd, branch: 'fix/room', base, brief: 'write a.ts', claimed: story });
    expect(done.ok ? { summary: done.value.report.summary, notes: done.value.report.notes } : done.error).toEqual({ summary: 'I wrote a.ts.', notes: story });
    expect(emitted.flatMap((e) => (e.type === 'task.done' ? [{ summary: e.summary, needs: e.needs }] : []))).toEqual([{ summary: 'I wrote a.ts.', needs: [] }]);
  });

  // Walk 7: a question asked after the work ("where did my changelog go?") made the card's `claimed:` that answer.
  it('says what the newest turn that changed a file said, not a later reply that changed nothing', async () => {
    const { cwd, base } = await onRoomBranch();
    const ledger = turnLedger({ path: cwd, branch: 'fix/room', repo: cwd });
    await ledger.asked('add a changelog');
    writeFileSync(join(cwd, 'CHANGELOG.md'), '# changes\n');
    await ledger.ended(() => 'Added CHANGELOG.md listing the commands.');
    await ledger.asked('where did my changelog go?');
    await ledger.ended(() => 'It is still here, uncommitted.');
    const { done } = await roomDoneAt({ store: seedStore([]), repo: cwd, branch: 'fix/room', base, brief: 'add a changelog', claimed: 'It is still here, uncommitted.' });
    expect(done.ok ? done.value.report.summary : done.error).toBe('Added CHANGELOG.md listing the commands.');
  });
});
