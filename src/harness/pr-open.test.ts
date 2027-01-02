import { recordExistingGoalParts } from './accepted-goal-fixture.js';
// Row 1, steps 1–2: `/pr` targets the right base, keeps the PR on the task, and a second `/pr` updates it.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { useKeptOut } from '../core/secrets.js';
import { createBus } from '../core/events.js';
import { CUT_OFF, whyCut } from '../core/cut-off.js';
import { err, ok } from '../core/result.js';
import { answering, bareOrigin, branchOf, commitMore, git, readyTask, type Ready } from './task-fixture.js';
import { PR_DROPPED, prTask, rearmWaitingPrs, sayPr } from './pr-open.js';
import { PR_WAITS } from './pr-offline.js';
import { tempDir, until } from '../workers/fixture.js';
import { freshStore, markCutOff, markRemoved } from './fixture.js';
import { openDb } from '../memory/db.js';
import { taskIn } from '../memory/store.js';
import type { Gh } from './gh.js';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { publicationService } from './pr-publication-fixture.js';
import { pushedOnlyHeadline } from './pr-publication-remote.js';
import { goalDelivery, goalRequest, keepGoalCompletion } from '../memory/goal-completion.js';

const URL = 'https://github.com/o/r/pull/7';
const WAIT_MS = 10_000;

/** A `gh` that answers like GitHub and remembers every call. */
const fakeGh = (open = '[]'): { readonly gh: Gh; readonly calls: string[][] } => publicationService({ open, url: URL });

/** A ready task whose repo has a bare `origin` to push to. */
const withOrigin = async (): Promise<Ready> => {
  const r = await readyTask();
  bareOrigin(r.repo);
  return r;
};

/** A fixture that rewrites the task's commit has it verified again, as a worker's own later commit is. */
/** The worker commits again, and its branch moves past the commit its evidence verified. */
const movedPast = (r: Ready): void => {
  commitMore(r.path);
  git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, git(r.path, ['rev-parse', 'HEAD']).trim()]);
};
/** `/pr` of a branch moved past the commit its evidence verified: refused, origin's branch as it was. */
const refusedPastEvidence = async (r: Ready, gh: Gh): Promise<void> => {
  const held = git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]), was = git(r.repo, ['rev-parse', branchOf(r)]).trim();
  movedPast(r);
  const said = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
  expect([said.ok ? '' : said.error, git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])]).toEqual([expect.stringContaining('not the commit its completion evidence verified'), held]);
  git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, was]);
};
const reverified = (r: Ready, summary?: string): void => {
  expect(fakeDone(r.store, r.id, summary === undefined ? {} : { summary }).ok).toBe(true);
  const task = r.store.task(r.id);
  if (!task.ok) throw task.error;
  const goalId = task.value?.goalId;
  if (goalId !== null && goalId !== undefined) rejudged(r, goalId);
};

/** The goal judged again where its branch stands, as a recheck does: new evidence for the commit and request it has now. */
const rejudged = (r: Ready, goalId: string): void => {
  const goal = r.store.goal(goalId);
  if (!goal.ok || goal.value === null) throw new Error('fixture');
  expect(r.store.updateGoal(goalId, { state: 'running' }).ok).toBe(true);
  expect(fakeGoalDone(r.store, goalId, goal.value.summary).ok).toBe(true);
};

/** The task's completed work integrated on its goal's branch. */
const inGoal = async (r: Ready): Promise<string> => {
  const goal = r.store.addGoal('ship the whole change');
  if (!goal.ok) throw goal.error;
  expect(r.store.updateGoal(goal.value, { state: 'running', branch: branchOf(r), repo: r.repo }).ok).toBe(true);
  expect(r.store.updateTask(r.id, { goalId: goal.value }).ok).toBe(true);
  expect(fakeDone(r.store, r.id).ok).toBe(true);
  await recordExistingGoalParts({ store: r.store, bus: createBus() }, goal.value);
  expect(fakeGoalDone(r.store, goal.value, '').ok).toBe(true);
  return goal.value;
};

/** A publisher using the same opener for a standalone task or the integrated goal. */
const publisher = async (kind = 'standalone', remote = '[]') => {
  const r = await withOrigin();
  const id = kind === 'goal' ? await inGoal(r) : r.id;
  const summary = `Updated ${kind === 'goal' ? `goal ${id}` : `task #${id}`}; the goal branch checks pass.`;
  if (kind === 'goal') r.store.updateGoal(id, { summary });
  else r.store.updateTask(id, { summary });
  if (kind === 'goal') expect(fakeGoalDone(r.store, id, summary).ok).toBe(true);
  const { gh, calls } = fakeGh(remote);
  return { r, id, calls, d: { store: r.store, bus: createBus(), gh } };
};


/** `/pr` on a task, with GitHub always answering the network probe; and whether its PR (#7) is kept, within the wait. */
const prOnNet = (r: Ready, gh: Gh): ReturnType<typeof prTask> => prTask({ store: r.store, bus: createBus(), gh, net: { probe: () => Promise.resolve(true), everyMs: 5 } }, r.repo, r.id);
const keptSeven = (r: Ready): Promise<boolean> => until(() => { const kept = r.store.prOf(r.id); return kept.ok && kept.value?.number === 7; }, WAIT_MS);
/** The PR kept, made by one `gh pr create`. */
const openedOnce = async (r: Ready, calls: readonly string[][]): Promise<void> => {
  expect(await keptSeven(r)).toBe(true);
  expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
};

describe('/pr', () => {
  it('exposes an invalid recorded PR state before permissions, push or GitHub, preserving the raw row', async () => {
    const r = await withOrigin();
    const path = join(await tempDir(), 'invalid-pr.sqlite');
    const store = freshStore(path);
    const raw = openDb(path);
    const { gh, calls } = fakeGh();
    const { bus, asker, cards } = answering('allow');
    try {
      expect(store.ensureTask(r.id, 'add a file', 'implement').ok).toBe(true);
      expect(fakeDone(store, r.id, { branch: branchOf(r), repo: r.repo }).ok).toBe(true);
      raw.prepare('INSERT INTO prs (work_id, repo, state) VALUES (?, ?, ?)').run(r.id, r.repo, 'future-state');
      const before = store.prOf(r.id);
      const saved = await prTask({ store, bus, asker, gh }, r.repo, r.id);
      expect(saved.ok).toBe(false);
      if (!saved.ok) expect(saved.error).toContain('invalid recorded PR state: future-state');
      expect(store.prOf(r.id)).toEqual(before);
      expect([cards, calls]).toEqual([[], []]);
      expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])).toBe('');
    } finally { raw.close(); store.close(); r.store.close(); }
  });

  it('reports the remote PR and save refusal instead of announcing an unrecorded opening', async () => {
    const r = await withOrigin();
    const { gh } = fakeGh();
    const bus = createBus();
    const said: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') said.push(e.detail); });
    const saved = vi.spyOn(r.store, 'keepPr').mockReturnValueOnce(err(new Error('write refused')));
    try {
      expect(await prTask({ store: r.store, bus, gh }, r.repo, r.id)).toEqual(err(`PR #7 exists at ${URL}, but could not be saved: write refused`));
      expect(said.some((line) => line.startsWith('opened PR'))).toBe(false);
      expect(r.store.prOf(r.id)).toEqual(ok(null));
    } finally { saved.mockRestore(); r.store.close(); }
  });

  it('refuses a goal member before permissions, push or GitHub, even when it already has a PR', async () => {
    const r = await withOrigin();
    git(r.repo, ['config', 'briefy.queue', 'off']);
    const goalId = await inGoal(r);
    r.store.insertMemory({ kind: 'rule', text: 'ask me before push', source: 'test' });
    const { asker, bus, cards } = answering('allow');
    const { gh, calls } = fakeGh();
    const d = { store: r.store, bus, asker, gh };
    const why = `add a file belongs to ship the whole change — /pr ${goalId} publishes its branch`;
    expect(await prTask(d, r.repo, r.id)).toEqual({ ok: false, error: why });
    r.store.keepPr(r.id, { repo: r.repo, number: 7, url: URL, branch: branchOf(r), base: 'main', state: 'open' });
    expect(await prTask(d, r.repo, r.id)).toEqual({ ok: false, error: why });
    expect(cards).toEqual([]);
    expect(calls).toEqual([]);
    expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])).toBe('');
  });

  // A worker's own commit reaches its branch with no card: what the push would publish is read for secrets first.
  it('pushes nothing that adds a secret Briefy knows, whoever committed it', async () => {
    const value = 'kept-out-fixture-value-0123456789';
    useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
    onTestFinished(() => { useKeptOut([]); });
    const { r, d, calls } = await publisher();
    writeFileSync(join(r.path, 'config.yml'), `password: ${value}\n`);
    git(r.path, ['add', 'config.yml']);
    git(r.path, ['commit', '-q', '-m', 'Wire the config']);
    git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, git(r.path, ['rev-parse', 'HEAD']).trim()]);
    reverified(r);
    const said = await prTask(d, r.repo, r.id);
    expect([said.ok ? '' : said.error, calls.filter((c) => c[1] === 'create').length, git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])]).toEqual([
      expect.stringMatching(/config\.yml in [0-9a-f]+ holds a secret Briefy knows/u), 0, '',
    ]);
  });

  it('requires recorded completion and fresh verification before publishing a changed artifact', async () => {
    const { r, d, calls } = await publisher();
    const open = r.store.addTask('still being written', 'implement');
    if (!open.ok) throw open.error;
    git(r.repo, ['branch', 'feat/unfinished', branchOf(r)]);
    expect(r.store.updateTask(open.value, { branch: 'feat/unfinished', repo: r.repo }).ok).toBe(true);
    const unverified = await prTask(d, r.repo, open.value);
    expect(unverified.ok ? '' : unverified.error).toContain('completion evidence is missing');
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(0);
    movedPast(r);
    const stale = await prTask(d, r.repo, r.id);
    expect(stale.ok ? '' : stale.error).toContain('not the commit its completion evidence verified');
    expect([calls.filter((c) => c[1] === 'create').length, git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])]).toEqual([0, '']);
    reverified(r);
    expect((await prTask(d, r.repo, r.id)).ok).toBe(true);
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
  });

  const remoteTip = (r: Ready): string => git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]).split(/\s/u)[0] ?? '';
  const made = (calls: readonly string[][]): number => calls.filter((c) => c[1] === 'create').length;
  const refusal = async (p: Awaited<ReturnType<typeof publisher>>): Promise<string> => {
    const said = await prTask(p.d, p.r.repo, p.id);
    return said.ok ? '' : said.error;
  };

  /** No external publication occurred while the goal's evidence was held. */
  const unpublishedGoal = (p: Awaited<ReturnType<typeof publisher>>): void => {
    expect([made(p.calls), remoteTip(p.r)]).toEqual([0, '']);
  };
  const rejudgeAndPublish = async (p: Awaited<ReturnType<typeof publisher>>): Promise<void> => {
    rejudged(p.r, p.id);
    expect(await refusal(p)).toBe('');
  };
  /** A goal with its checkout attached, before a test records the judgment it wants to exercise. */
  const checkoutGoal = async () => {
    const p = await publisher('goal');
    expect(p.r.store.updateGoal(p.id, { worktree: p.r.path }).ok).toBe(true);
    return p;
  };

  it('publishes a goal only at the commit its newest judgment verified, and again once a recheck judged the new one', async () => {
    const p = await publisher('goal');
    commitMore(p.r.path);
    expect(await refusal(p)).toContain('the goal publication artifact differs from its completion evidence');
    unpublishedGoal(p);
    await rejudgeAndPublish(p);
    const tip = git(p.r.path, ['rev-parse', 'HEAD']).trim();
    expect([made(p.calls), remoteTip(p.r)]).toEqual([1, tip]);
    expect(p.r.store.prOf(p.id)).toMatchObject({ value: { pushed: tip } });
  });

  it('keeps a goal publishable when its checkout is given back, and holds it when its request changes', async () => {
    const p = await checkoutGoal();
    rejudged(p.r, p.id);
    expect(p.r.store.updateGoal(p.id, { worktree: '' }).ok).toBe(true);
    expect(p.r.store.updateTask(p.r.id, { brief: 'a different request' }).ok).toBe(true);
    expect(await refusal(p)).toMatch(/^accepted part goal-parts:[0-9a-f]{64}:1 has no current completion evidence or explicit owner waiver$/u);
    unpublishedGoal(p);
    expect(p.r.store.updateTask(p.r.id, { brief: 'add a file' }).ok).toBe(true);
    expect(await refusal(p)).toBe('');
    expect(made(p.calls)).toBe(1);
  });

  it('holds an unjudged goal commit even when mutable PR progress claims it was pushed', async () => {
    const p = await publisher('goal');
    expect(await refusal(p)).toBe('');
    commitMore(p.r.path);
    const first = remoteTip(p.r);
    expect(await refusal(p)).toContain('the goal publication artifact differs from its completion evidence');
    expect(remoteTip(p.r)).toBe(first);
    const repaired = git(p.r.path, ['rev-parse', 'HEAD']).trim();
    expect(p.r.store.keepPr(p.id, { pushed: repaired }).ok).toBe(true);
    expect(await refusal(p)).toContain('the goal publication artifact differs from its completion evidence');
    expect([made(p.calls), remoteTip(p.r)]).toEqual([1, first]);
    // Restore the accurate remote progress; only a fresh complete judgment authorizes the new artifact.
    expect(p.r.store.keepPr(p.id, { pushed: first }).ok).toBe(true);
    await rejudgeAndPublish(p);
    expect([made(p.calls), remoteTip(p.r)]).toEqual([1, repaired]);
  });

  /** A goal's newest judgment written as the scheduler writes one: its receipt, then the `goal.done` that names it. */
  const judged = (p: Awaited<ReturnType<typeof publisher>>, as: { readonly state: 'done' | 'failed'; readonly failed: number; readonly judgment: { readonly verdict: 'met'; readonly gap: string } | null; readonly bound: boolean }): void => {
    const read = p.r.store.goal(p.id);
    if (!read.ok || read.value === null) throw new Error('fixture');
    const row = read.value, report = row.report ?? '', { state, failed } = as;
    const revision = { head: git(p.r.path, ['rev-parse', 'HEAD']).trim(), tree: git(p.r.path, ['rev-parse', 'HEAD^{tree}']).trim() };
    expect(p.r.store.updateGoal(p.id, { state: 'running' }).ok).toBe(true);
    const delivery = as.bound ? { delivery: goalDelivery(p.r.store, row) } : {};
    const kept = keepGoalCompletion(p.r.store, row, { request: goalRequest(p.r.store, row), ...delivery, revision, state, done: 0, failed, notes: 0, report, summary: row.summary, checks: { passed: true, text: 'synthetic goal checks' }, judgment: as.judgment });
    if (!kept.ok) throw kept.error;
    expect(p.r.store.writeRowEvent({ kind: 'goal', id: p.id, patch: { state, summary: row.summary, report } }, { type: 'goal.done', goalId: p.id, state, summary: row.summary, done: 0, failed, notes: 0, completion: kept.value, repo: p.r.repo, at: Date.now() }, () => undefined).ok).toBe(true);
  };

  it.each([
    ['a legacy full-request proof invalidated by cleanup', { state: 'done', failed: 0, judgment: { verdict: 'met', gap: '' }, bound: false }, 'goal completion evidence no longer matches its outcome'],
    ['a failed judgment', { state: 'failed', failed: 1, judgment: null, bound: true }, 'planned work is not complete'],
  ] as const)('holds %s until a fresh complete judgment verifies the goal', async (_name, as, why) => {
    const p = await checkoutGoal();
    judged(p, as);
    expect(p.r.store.updateGoal(p.id, { worktree: '' }).ok).toBe(true);
    expect(await refusal(p)).toContain(why);
    unpublishedGoal(p);
    await rejudgeAndPublish(p);
    expect([made(p.calls), remoteTip(p.r)]).toEqual([1, git(p.r.path, ['rev-parse', 'HEAD']).trim()]);
  });

  it.each(['full-auto', 'auto-edits'])('never rearms a goal member or work with a known PR on %s', async (dial) => {
    const r = await withOrigin();
    await inGoal(r);
    r.store.updateTask(r.id, { lastAction: PR_WAITS });
    const known = r.store.addTask('already published', 'implement');
    if (!known.ok) throw known.error;
    r.store.updateTask(known.value, { branch: branchOf(r), repo: r.repo, lastAction: PR_WAITS });
    r.store.keepPr(known.value, { repo: r.repo, number: 7, url: URL, branch: branchOf(r), base: 'main', state: 'open' });
    const { gh, calls } = fakeGh();
    expect(rearmWaitingPrs({ store: r.store, bus: createBus(), gh }, r.repo, { dial })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each([
    ['standalone', 'Preserve review feedback', 'Preserve review feedback'],
    ['goal', 'Preserve review feedback', 'Preserve review feedback'],
    ['standalone', 'Add BENCH_LOOP=lean to E162 declarations, metrics and sample summaries', 'Add lean loop selection to the race bench'],
    ['goal', 'Add BENCH_LOOP=lean to E162 declarations, metrics and sample summaries', 'Add lean loop selection to the race bench'],
    ['goal', '', 'Add lean loop selection to the race bench'],
  ])('serializes %s opens with summary "%s" and keeps subsequent updates', async (kind, summary, title) => {
    const { r, id, d, calls } = await publisher(kind);
    const said = kind === 'standalone' ? summary : 'A child task summary';
    r.store.updateTask(r.id, { brief: 'Build on main', summary: said });
    if (kind === 'goal') r.store.updateGoal(id, { summary });
    const checked = (): void => { reverified(r, said); };
    git(r.path, ['commit', '-q', '--amend', '-m', 'Add lean loop selection to the race bench']);
    checked();
    // The checkout's latest commit is unrelated to the work branch; its subject must never become the PR title.
    git(r.repo, ['commit', '-q', '--allow-empty', '-m', 'An unrelated base change']);
    git(r.repo, ['push', '-q', 'origin', branchOf(r)]);
    const results = await Promise.all([prTask(d, r.repo, id), prTask(d, r.repo, id)]);
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
    const made = calls.find((c) => c[1] === 'create') ?? [];
    expect(made[made.indexOf('--title') + 1]).toBe(title);
    expect(results.map((result) => result.ok ? result.value.split(' ')[0] : result.error)).toEqual(['opened', 'updated']);
    const initialPr = r.store.prOf(id), first = git(r.path, ['rev-parse', 'HEAD']).trim();
    expect(initialPr).toMatchObject({ ok: true, value: { number: 7, url: URL, state: 'open', pushed: first } });
    // The same work again changes nothing on GitHub: its text is already this work's.
    const replay = await prTask(d, r.repo, id);
    expect(replay.ok ? replay.value.split(' ')[0] : replay.error).toBe('updated');
    expect(r.store.prOf(id)).toEqual(initialPr);
    expect(calls.filter((call) => call[1] === 'create' || call[1] === 'edit')).toHaveLength(1);
    commitMore(r.path);
    checked();
    const updated = await prTask(d, r.repo, id);
    expect(updated.ok ? updated.value : updated.error).toContain(`updated PR #7 for ${kind === 'goal' ? 'ship the whole change' : 'Build on main'}`);
    // The new commit is pushed; the PR's text already says this work's words, so nothing is edited.
    const bodies = calls.filter((c) => c[1] === 'create' || c[1] === 'edit').map((c) => c[c.indexOf('--body') + 1]);
    expect(bodies).toHaveLength(1);
    expect(git(r.path, ['rev-parse', 'HEAD']).trim()).not.toBe(first);
    for (const body of bodies) expect(body?.split('\n\n')[0]).toBe(summary || 'ship the whole change');
    expect(r.store.prOf(id)).toMatchObject({ ok: true, value: { workId: id, branch: branchOf(r), pushed: git(r.path, ['rev-parse', 'HEAD']).trim() } });
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
  });

  it('reports unreadable branch history before creating a PR', async () => {
    const { r, id, d, calls } = await publisher();
    r.store.updateTask(id, { landsOn: 'missing-title-base' });
    const result = await prTask(d, r.repo, id);
    expect(result.ok ? result.value : result.error).toContain('could not read PR title commits:');
    expect(calls.filter((c) => c[1] === 'create')).toEqual([]);
    expect(r.store.prOf(id)).toEqual(ok(null));
  });

  // A `/pr` in an outage must not end at "gh pr create failed … error connecting to api.github.com" with nothing trying
  // again.
  it.each([false, true])('retries a network wait, rechecking goal membership (joined: %s)', async (joined) => {
    const r = await withOrigin();
    const { gh: answers, calls } = fakeGh();
    let down = true;
    const gh: Gh = (cwd, args) => (down && args[1] === 'list' ? Promise.resolve({ ok: false, error: 'error connecting to api.github.com' } as const) : answers(cwd, args));
    const net = { probe: (): Promise<boolean> => Promise.resolve(!down), everyMs: 5 };
    const first = await prTask({ store: r.store, bus: createBus(), gh, net }, r.repo, r.id);
    expect(first.ok ? first.value : first.error).toContain('waits for the network');
    const goalId = joined ? await inGoal(r) : null;
    down = false;
    if (goalId === null) await openedOnce(r, calls);
    else {
      expect(await until(() => {
        const row = r.store.task(r.id);
        return row.ok && row.value?.lastAction === `the PR did not open — add a file belongs to ship the whole change — /pr ${goalId} publishes its branch`;
      }, WAIT_MS)).toBe(true);
      expect(calls.filter((c) => c[1] === 'create')).toEqual([]);
      expect(r.store.prOf(r.id)).toEqual(ok(null));
    }
  });

  /** What origin has of the task's branch: a line once it was pushed. */
  const pushedTo = (r: Ready): string => git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]).trim();

  it('publishes nothing for a phone cut off while its PR waited for the network, says so on the row, and opens the user’s own', async () => {
    const [theirs, own] = [await withOrigin(), await withOrigin()], phone = new AbortController();
    let down = true;
    const net = { probe: (): Promise<boolean> => Promise.resolve(!down), everyMs: 5 };
    const asked = async (r: Ready, signal?: AbortSignal): Promise<readonly string[][]> => {
      const { gh: answers, calls } = fakeGh(), viewed: string[] = [];
      // The first `repo view` finds origin on GitHub; the network goes at the second, before the branch is pushed.
      const gh: Gh = (cwd, args) => {
        if (args[0] === 'repo') viewed.push(args.join(' '));
        return down && viewed.length > 1 ? Promise.resolve(err('error connecting to api.github.com')) : answers(cwd, args);
      };
      expect(await prTask({ store: r.store, bus: createBus(), gh, net, off: whyCut(signal) }, r.repo, r.id)).toEqual(ok(PR_WAITS));
      return calls;
    };
    const [theirCalls, ownCalls] = [await asked(theirs, phone.signal), await asked(own)];
    phone.abort();
    const row = (): string | undefined => {
      const read = theirs.store.task(theirs.id);
      return read.ok ? read.value?.lastAction : undefined;
    };
    expect(await until(() => row() === `the PR did not open — ${CUT_OFF}`, WAIT_MS)).toBe(true);
    down = false;
    await openedOnce(own, ownCalls);
    expect([pushedTo(theirs), theirCalls.filter((c) => c[1] === 'create'), pushedTo(own) === '']).toEqual(['', [], false]);
  });

  /** `/pr` of a phone that is cut off as GitHub is asked what `at` names: its answer, and what was sent. */
  const cutAsAsked = async (at: (args: readonly string[]) => boolean) => {
    const r = await withOrigin(), phone = new AbortController(), { gh: answers, calls } = fakeGh();
    const gh: Gh = (cwd, args) => {
      if (at(args)) phone.abort();
      return answers(cwd, args);
    };
    const said = await prTask({ store: r.store, bus: createBus(), gh, off: whyCut(phone.signal) }, r.repo, r.id);
    return { said, calls, branch: branchOf(r), pushed: pushedTo(r), row: taskIn(r.store, r.id)?.lastAction };
  };

  it('pushes nothing for a phone cut off after its turn came, while GitHub was asked', async () => {
    const { said, calls, pushed } = await cutAsAsked(() => true);
    expect(said).toEqual(err(CUT_OFF));
    expect([calls.length > 0, pushed]).toEqual([true, '']);
  });

  it('opens no pull request for a phone cut off after its branch was pushed, and says that it was, on the row too', async () => {
    const { said, calls, branch, pushed, row } = await cutAsAsked((args) => args[1] === 'list'), words = `${branch} is pushed; no pull request is recorded: ${CUT_OFF}`;
    expect([said, row]).toEqual([err(words), words]);
    expect([calls.filter((c) => c[1] === 'create'), pushed === '']).toEqual([[], false]);
  });

  it.each([
    ['as GitHub fails that call', { listing: true, probe: false }, 'cannot read the open pull requests of'],
    ['before the second try', { listing: false, probe: true }, CUT_OFF],
    ['in the wait for the network', { listing: false, probe: false }, CUT_OFF],
  ] as const)('names the pushed branch in every end of a call whose phone is cut off %s', async (_when, cuts, why) => {
    const r = await withOrigin(), phone = new AbortController(), { gh: answers, calls } = fakeGh(), start = `${branchOf(r)} is pushed; no pull request is recorded: ${why}`;
    const gh: Gh = (cwd, args) => {
      if (args[1] !== 'list') return answers(cwd, args);
      if (cuts.listing) phone.abort();
      return Promise.resolve(err('error connecting to api.github.com'));
    };
    const net = { probe: (): Promise<boolean> => { if (cuts.probe) phone.abort(); return Promise.resolve(cuts.probe); }, everyMs: 5 };
    const said = await prTask({ store: r.store, bus: createBus(), gh, net, off: whyCut(phone.signal) }, r.repo, r.id);
    if (cuts.listing || cuts.probe) expect(said.ok ? said.value : said.error).toContain(start);
    else expect(said).toEqual(ok(PR_WAITS));
    phone.abort();
    expect(await until(() => taskIn(r.store, r.id)?.lastAction.startsWith(start) === true, WAIT_MS)).toBe(true);
    expect([pushedTo(r) === '', calls.filter((c) => c[1] === 'create')]).toEqual([false, []]);
  });

  it.each([
    ['the branch has', (r: Ready): string => `its text was not updated: ${CUT_OFF} · ${branchOf(r)} is pushed`],
    ['the work has', (_r: Ready, sha: string): string => `pushed ${sha.slice(0, 8)} to PR #7, but its text was not updated: ${CUT_OFF}`],
  ] as const)('keeps the text of an open pull request %s for a phone cut off after the push, and says that it was pushed, on the row too', async (whose, words) => {
    const r = await withOrigin(), { gh, calls } = fakeGh(whose === 'the branch has' ? JSON.stringify([{ number: 7, url: URL, baseRefName: 'main' }]) : '[]');
    const d = { store: r.store, bus: createBus(), gh };
    if (whose === 'the work has') {
      expect((await prTask(d, r.repo, r.id)).ok).toBe(true);
      commitMore(r.path);
      reverified(r, 'Added the file, and one more.');
    }
    const sha = git(r.repo, ['rev-parse', branchOf(r)]).trim();
    const said = await prTask({ ...d, off: () => (pushedTo(r).startsWith(sha) ? CUT_OFF : null) }, r.repo, r.id);
    expect(said.ok ? said.value : said.error).toContain(words(r, sha));
    expect(taskIn(r.store, r.id)?.lastAction).toContain(words(r, sha));
    expect([pushedTo(r).startsWith(sha), calls.filter((c) => c[1] === 'edit')]).toEqual([true, []]);
  });

  /** A task whose PR waited for the network when the daemon stopped: its row saying so. */
  const waitedAtBoot = async (listed: string) => {
    const r = await withOrigin();
    const { gh, calls } = fakeGh(listed);
    const d = { store: r.store, bus: createBus(), gh, net: { probe: () => Promise.resolve(true), everyMs: 5 } };
    r.store.updateTask(r.id, { lastAction: PR_WAITS });
    return { r, d, calls };
  };

  // Front-door E4: the wait lived in the daemon's memory, so a restart left the row saying the PR "opens by itself" and
  // nothing tried again. The next boot takes it up through the same door, once.
  it.each([false, true])('takes up a network wait at boot once, adopting a remote PR when present (%s)', async (adopt) => {
    const { r, d, calls } = await waitedAtBoot(adopt ? JSON.stringify([{ number: 7, url: URL, baseRefName: 'main' }]) : '[]');
    // Off full-auto nothing opens on silence: the row says the one command that does.
    expect(rearmWaitingPrs(d, r.repo, { dial: 'auto-edits' })).toEqual([r.id]);
    const row = r.store.task(r.id);
    expect([calls.length, row.ok ? row.value?.lastAction : '']).toEqual([0, `${PR_DROPPED} — /pr ${r.id} opens it`]);
    r.store.updateTask(r.id, { lastAction: PR_WAITS });
    expect(rearmWaitingPrs(d, r.repo, { dial: 'full-auto' })).toEqual([r.id]);
    expect(rearmWaitingPrs(d, r.repo, { dial: 'full-auto' })).toEqual([r.id]);
    expect(await keptSeven(r)).toBe(true);
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(adopt ? 0 : 1);
  });

  it.each([
    ['a cut-off phone’s', markCutOff, 'a phone that was cut off started it'],
    ['work the user took off the board', markRemoved, 'you removed it from the board'],
  ] as const)('leaves a network wait of %s at boot, says so, and opens it on the user’s /pr', async (_whose, mark, words) => {
    const { r, d, calls } = await waitedAtBoot('[]'), said = (): string => { const row = r.store.task(r.id); return row.ok ? row.value?.lastAction ?? '' : ''; };
    mark(r.store, r.id);
    expect(rearmWaitingPrs(d, r.repo, { dial: 'full-auto' })).toEqual([r.id]);
    expect(await until(() => said().includes(words), WAIT_MS)).toBe(true);
    expect([calls.filter((c) => c[1] === 'create'), pushedTo(r)]).toEqual([[], '']);
    expect((await prTask(d, r.repo, r.id)).ok).toBe(true);
    await openedOnce(r, calls);
  });

  // With the jail off the workers ran unconfined: the PR a restart would open unasked is held, and its row says why.
  it('holds a network wait it would take up unasked while the jail is off, and says so', async () => {
    const { r, d, calls } = await waitedAtBoot('[]');
    vi.stubEnv('BRIEFY_JAIL', 'off');
    try {
      expect(rearmWaitingPrs(d, r.repo, { dial: 'full-auto' })).toEqual([r.id]);
      expect(await until(() => { const row = r.store.task(r.id); return row.ok && (row.value?.lastAction ?? '').includes('not published — nothing was pushed on its own: the jail is off (BRIEFY_JAIL=off)'); }, WAIT_MS)).toBe(true);
      expect([calls.length, r.store.prOf(r.id)]).toEqual([0, ok(null)]);
    } finally { vi.unstubAllEnvs(); }
  });

  // Proof run 15: a push's refusal is said on a line of its own, where its `error:` says only "failed to push some refs".
  it('a push the remote refuses says why, and is not tried again', async () => {
    const r = await withOrigin();
    // The branch is already on the remote with other work: git refuses, on a line of its own.
    const branch = branchOf(r);
    git(r.path, ['commit', '-q', '--allow-empty', '-m', 'elsewhere']);
    git(r.path, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    git(r.path, ['reset', '-q', '--hard', 'HEAD~1']);
    git(r.path, ['commit', '-q', '--allow-empty', '-m', 'here']);
    reverified(r);
    const refused = fakeGh();
    const said = await prOnNet(r, refused.gh);
    expect(said.ok ? '' : said.error).toMatch(/^push failed: ! \[rejected\]/u);
    expect(refused.calls.filter((c) => c[1] === 'create')).toHaveLength(0);
  });

  // Goals g197, g199 and g205 (2026-10-29): the repo's pre-push hook said why on its own lines and only git's "failed to
  // push some refs" was kept, so a refused merge was read as six merges racing for a night.
  it('a push the repo’s own pre-push hook refuses says the hook’s words', async () => {
    const r = await withOrigin();
    const hooks = join(git(r.repo, ['rev-parse', '--absolute-git-dir']).trim(), 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-push'), "#!/bin/sh\nprintf 'blocked (R18): a probe refuses this push\\n' >&2\nexit 1\n");
    chmodSync(join(hooks, 'pre-push'), 0o755);
    git(r.repo, ['config', 'core.hooksPath', hooks]);
    const said = await prOnNet(r, fakeGh().gh);
    expect(said.ok ? '' : said.error).toBe('push failed: blocked (R18): a probe refuses this push');
  });

  it('opens against the branch checked out, keeps the PR, and a second /pr updates it', async () => {
    const r = await withOrigin();
    const { gh, calls } = fakeGh();
    const current = git(r.repo, ['symbolic-ref', '--short', 'HEAD']).trim();
    const first = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(first.ok ? first.value : first.error).toContain(`opened PR #7 → ${current}`);
    expect(calls.find((c) => c[1] === 'create')).toEqual(expect.arrayContaining(['--base', current]));
    const kept = r.store.prOf(r.id);
    expect(kept.ok ? kept.value : null).toMatchObject({ number: 7, url: URL, base: current, state: 'open' });
    // The worker commits again; until that commit is verified the second `/pr` pushes nothing.
    commitMore(r.path);
    const held = git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]);
    const unverified = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(unverified.ok ? '' : unverified.error).toContain('not the commit its completion evidence verified');
    expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`])).toBe(held);
    expect(r.store.prOf(r.id)).toEqual(kept);
    // Verified, the second `/pr` pushes and says it updated — no second create.
    reverified(r);
    const second = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(second.ok ? second.value : second.error).toContain('updated PR #7');
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
    const after = r.store.prOf(r.id);
    expect(after.ok ? after.value?.pushed : '').toBe(git(r.path, ['rev-parse', 'HEAD']).trim());
    expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]).split(/\s/u)[0]).toBe(after.ok ? after.value?.pushed : '');
  });

  it.each([{ commit: true }, { commit: false }])('hands a stopped PR back on a typed /pr (a new commit: $commit), never unasked or once closed', async ({ commit }) => {
    const { r, id, calls, d } = await publisher();
    expect((await prTask(d, r.repo, id)).ok).toBe(true);
    const row = () => { const read = r.store.prOf(id); return read.ok ? read.value : null; };
    expect(r.store.keepPr(id, { state: 'stopped', fromStates: ['open'], seen: ['kept'], tries: { 'ci:test': 1 } }).ok).toBe(true);
    if (commit) { commitMore(r.path); reverified(r); }
    const held = row();
    const unasked = await prTask({ ...d, unattended: true }, r.repo, id);
    expect(unasked.ok ? '' : unasked.error).toContain('stopped');
    expect(row()).toEqual(held);
    const said = await prTask(d, r.repo, id);
    expect(said.ok ? said.value : said.error).toContain('updated PR #7');
    expect(row()).toMatchObject({ state: 'open', pushed: git(r.path, ['rev-parse', 'HEAD']).trim(), seen: ['kept'], tries: { 'ci:test': 1 } });
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
    expect(r.store.keepPr(id, { state: 'closed', fromStates: ['open'] }).ok).toBe(true);
    expect((await prTask(d, r.repo, id)).ok).toBe(false);
  });

  it.each(['local', 'remote-tracking', 'remote'])('targets branch.<name>.base when it exists on %s', async (location) => {
    const r = await withOrigin();
    if (location === 'local') git(r.repo, ['update-ref', 'refs/heads/dev', 'HEAD']);
    else git(r.repo, ['push', '-q', 'origin', 'HEAD:refs/heads/dev']);
    if (location === 'remote') git(r.repo, ['update-ref', '-d', 'refs/remotes/origin/dev']);
    git(r.repo, ['config', `branch.${branchOf(r)}.base`, 'dev']);
    r.store.updateTask(r.id, { summary: 'Add BENCH_LOOP=lean to E162 declarations, metrics and sample summaries' });
    git(r.path, ['commit', '-q', '--amend', '-m', 'Add lean loop selection to the race bench']);
    reverified(r, 'Add BENCH_LOOP=lean to E162 declarations, metrics and sample summaries');
    const { gh, calls } = fakeGh();
    const result = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(result.ok ? result.value : result.error).toContain('opened PR #7');
    expect(calls.find((c) => c[1] === 'create')).toEqual(expect.arrayContaining(['--base', 'dev', '--title', 'Add lean loop selection to the race bench']));
    expect(git(r.repo, ['for-each-ref', '--format=%(refname)', 'refs/heads/dev']).trim()).toBe(location === 'local' ? 'refs/heads/dev' : '');
  });

  it('refuses a detached checkout: a PR needs a base', async () => {
    const r = await withOrigin();
    git(r.repo, ['checkout', '-q', '--detach']);
    const { gh } = fakeGh();
    const said = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(said.ok ? '' : said.error).toContain('on no branch');
  });

  // The 17-job matrix, 2026-11-30: origin was a bare repo in another folder; /pr said "cannot resolve the captured
  // publication target" and pushed nothing, where the plain agent pushed the branch.
  it('pushes the branch where origin is a folder, and says no pull request is possible there', async () => {
    const r = await withOrigin();
    const calls: string[][] = [];
    const gh: Gh = (_cwd, args) => { calls.push([...args]); return Promise.resolve(err('none of the git remotes configured for this repository point to a known GitHub host')); };
    const origin = git(r.repo, ['remote', 'get-url', '--push', 'origin']).trim();
    // Work its evidence did not verify is not pushed here either: the same check as GitHub's.
    await refusedPastEvidence(r, gh);
    const said = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, r.id);
    expect(said).toEqual(ok(`pushed ${branchOf(r)} to origin (${origin}) — no pull request: origin is a folder on this computer, not a GitHub repository`));
    expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]).split(/\s/u)[0]).toBe(git(r.repo, ['rev-parse', branchOf(r)]).trim());
    expect([calls.filter((c) => c[0] === 'repo').length, calls.filter((c) => c[1] === 'create').length, r.store.prOf(r.id)]).toEqual([2, 0, ok(null)]);
    // What the act's own row says of it, read off the same answer: the push, never "Opened the pull request".
    expect(said.ok && pushedOnlyHeadline(said.value)).toBe(`pushed ${branchOf(r)} to origin; no pull request: origin is a folder on this computer`);
  });

  it('names branchless work and reports unknown work without a bare id', async () => {
    const r = await withOrigin();
    const id = await inGoal(r);
    r.store.updateGoal(id, { branch: '' });
    const { gh, calls } = fakeGh();
    const d = { store: r.store, bus: createBus(), gh };
    expect(await prTask(d, r.repo, id)).toEqual({ ok: false, error: 'ship the whole change has no work yet' });
    expect(await prTask(d, r.repo, 'g999')).toEqual({ ok: false, error: 'no goal g999' });
    expect(calls).toEqual([]);
  });

  it.each(['standalone', 'goal'])('adopts a PR the %s branch already has instead of creating another', async (kind) => {
    const { r, id, d, calls } = await publisher(kind, JSON.stringify([{ number: 9, url: 'https://github.com/o/r/pull/9', baseRefName: 'main' }]));
    const said = await prTask(d, r.repo, id);
    expect(said.ok ? said.value : said.error).toContain(`adopted PR #9 → main for ${kind === 'goal' ? 'ship the whole change' : 'add a file'}`);
    expect(r.store.prOf(id)).toMatchObject({ ok: true, value: { number: 9, branch: branchOf(r), base: 'main' } });
    expect(calls.some((c) => c[1] === 'create')).toBe(false);
    const edited = calls.find((c) => c[1] === 'edit');
    expect(edited?.[edited.indexOf('--body') + 1]).toContain(`Updated ${kind === 'goal' ? 'ship the whole change' : 'add a file'}; the goal branch checks pass.`);
  });

  it('updates an existing standalone PR under a rule that forbids opening new PRs', async () => {
    const { r, d, calls } = await publisher();
    const opened = await prTask(d, r.repo, r.id);
    expect(opened.ok ? opened.value : opened.error).toContain('opened PR #7');
    r.store.insertMemory({ kind: 'rule', text: 'never open a pull request', source: 'test' });
    commitMore(r.path);
    reverified(r);
    const updated = await prTask(d, r.repo, r.id);
    expect(updated.ok ? updated.value : updated.error).toContain('updated PR #7');
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
    expect(r.store.prOf(r.id)).toMatchObject({ ok: true, value: { pushed: git(r.path, ['rev-parse', 'HEAD']).trim() } });
  });

  it('says each PR notice once until the PR changes, however often the watch reads it', () => {
    const store = freshStore(), bus = createBus(), said: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'pr') said.push(e.detail); });
    const id = store.addTask('add a file', 'implement');
    if (!id.ok) throw id.error;
    store.keepPr(id.value, { repo: '/r', number: 7, url: URL, branch: 'b', base: 'main', state: 'open', pushed: 'a'.repeat(40) });
    for (let tick = 0; tick < 52; tick += 1) sayPr({ store, bus }, id.value, 'PR #7: could not keep CI evidence');
    // A restart is no news: what was said is the store's, not one process's.
    const restarted = createBus();
    restarted.subscribe((e) => { if (e.type === 'task.alert') said.push(`again: ${e.detail}`); });
    sayPr({ store, bus: restarted }, id.value, 'PR #7: could not keep CI evidence');
    sayPr({ store, bus }, id.value, 'PR #7: GitHub status updated');
    sayPr({ store, bus }, id.value, 'PR #7: could not keep CI evidence');
    store.keepPr(id.value, { pushed: 'b'.repeat(40) });
    sayPr({ store, bus }, id.value, 'PR #7: could not keep CI evidence');
    expect(said).toEqual(['PR #7: could not keep CI evidence', 'PR #7: GitHub status updated', 'PR #7: could not keep CI evidence']);
  });
});

// GitHub opens no pull request of a branch that holds no commit its base lacks, so that one is refused before anything
// is pushed; everything GitHub would open, and an open PR's update, goes on as before.
describe('/pr of a branch with no commit its base lacks', () => {
  /** origin's main made `at` and fetched, so the repo's own `origin/main` says it. */
  const originMainAt = (r: Ready, at: string): void => {
    git(r.repo, ['push', '-q', '--force', 'origin', `${at}:refs/heads/main`]);
    git(r.repo, ['fetch', '-q', 'origin']);
  };
  /** `/pr`, what it said, whether its branch reached origin, and GitHub's calls past the question of where origin is. */
  const asked = async (r: Ready, id = r.id, { gh, calls } = fakeGh()) => {
    const said = await prTask({ store: r.store, bus: createBus(), gh }, r.repo, id);
    return { said: said.ok ? said.value : said.error, pushed: git(r.repo, ['ls-remote', 'origin', `refs/heads/${branchOf(r)}`]).trim() !== '', asked: calls.filter((c) => c[0] !== 'repo').map((c) => c.slice(0, 2)) };
  };
  /** The whole refusal: one sentence true of work on the base, work a revert took back, a goal, and work with no commit of its own. */
  const nothingSaid = (id: string, work = 'add a file'): string => `${work} has no commit that origin/main lacks, as last fetched, so GitHub would open no PR for it, and nothing was pushed — every commit on it is on main already; where a revert there took them back, a revert of that revert opens one · \`git fetch\` first if main has changed on origin since, then /pr ${id}`;

  // `^Z` takes a merge back with a revert on the branch it landed on (`results.ts`); pushed, that is what origin holds.
  it.each<{ readonly what: string; readonly set: (r: Ready) => void }>([
    { what: 'whose commits are on the base already', set: (r: Ready) => { originMainAt(r, branchOf(r)); } },
    { what: 'whose merge a revert on the base took back', set: (r: Ready) => {
      git(r.repo, ['merge', '-q', '--no-ff', '--no-edit', branchOf(r)]);
      git(r.repo, ['revert', '--no-edit', '-m', '1', 'HEAD']);
      originMainAt(r, 'main');
    } },
    { what: 'with no commit of its own', set: (r: Ready) => {
      git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, 'main']);
      originMainAt(r, 'main');
    } },
  ])('refuses work $what, with nothing pushed and no PR asked for, in one sentence true of each', async ({ set }) => {
    const r = await withOrigin();
    set(r);
    const { said, pushed, asked: calls } = await asked(r);
    expect([said, pushed, calls]).toEqual([nothingSaid(r.id), false, []]);
  });

  it('refuses a goal whose branch the base already holds, through the same door', async () => {
    const { r, id } = await publisher('goal');
    originMainAt(r, branchOf(r));
    const { said, pushed, asked: calls } = await asked(r, id);
    expect([said, pushed, calls]).toEqual([nothingSaid(id, 'ship the whole change'), false, []]);
  });

  // Each of these GitHub opens, or the PR stands already: what is not certain to be refused there is not refused here.
  it.each<{ readonly what: string; readonly set: (r: Ready) => void | Promise<void> }>([
    { what: 'a base that moved on', set: (r: Ready) => { git(r.repo, ['commit', '-q', '--allow-empty', '-m', 'main moves on']); originMainAt(r, 'main'); } },
    { what: 'a merge only in the local base', set: (r: Ready) => { originMainAt(r, 'main'); git(r.repo, ['merge', '-q', '--no-ff', '--no-edit', branchOf(r)]); } },
    { what: 'a base never fetched', set: (r: Ready) => { originMainAt(r, branchOf(r)); git(r.repo, ['update-ref', '-d', 'refs/remotes/origin/main']); } },
    { what: 'an origin that pushes elsewhere than it fetches from', set: async (r: Ready) => {
      originMainAt(r, branchOf(r));
      const elsewhere = await tempDir();
      git(elsewhere, ['init', '-q', '--bare', '-b', 'main']);
      git(r.repo, ['config', 'remote.origin.pushurl', elsewhere]);
    } },
    { what: 'an empty commit on work the base holds', set: (r: Ready) => {
      originMainAt(r, branchOf(r));
      git(r.path, ['commit', '-q', '--allow-empty', '-m', 'start the checks']);
      git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, git(r.path, ['rev-parse', 'HEAD']).trim()]);
      reverified(r);
    } },
  ])('opens the PR for $what', async ({ set }) => {
    const r = await withOrigin();
    await set(r);
    const { said, asked: calls } = await asked(r);
    expect([said, calls.filter(([, verb]) => verb === 'create')]).toEqual([expect.stringContaining('opened PR #7'), [['pr', 'create']]]);
  });

  it('updates an open PR whose work the base holds since, as before', async () => {
    const r = await withOrigin(), github = fakeGh();
    expect((await asked(r, r.id, github)).said).toContain('opened PR #7');
    originMainAt(r, branchOf(r));
    expect((await asked(r, r.id, github)).said).toContain('updated PR #7');
  });
});
