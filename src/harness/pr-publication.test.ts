import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { join } from 'node:path';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { freshStore, judgeSaying } from './fixture.js';
import { createAsker, UNASKED } from './ask.js';
import { afterRefusal } from './recourse.js';
import type { Recourse } from './arbiter.js';
import type { ReadBase } from './base-red.js';
import type { Verification } from './verify.js';
import { emptyReport } from '../workers/report.js';
import { bareOrigin, branchOf, commitMore, git, readyTask } from './task-fixture.js';
import { fakeDone } from './completion-fixture.js';
import { existingGoalDone } from './accepted-goal-fixture.js';
import { completionRequest, keepCompletion } from '../memory/task-completion.js';
import { prTask } from './pr-open.js';
import { publicationService } from './pr-publication-fixture.js';
import type { Gh } from './gh.js';

const rig = async () => {
  const r = await readyTask(), dbPath = join(await tempDir(), 'publication.sqlite');
  bareOrigin(r.repo);
  const branch = branchOf(r), store = freshStore(dbPath);
  expect(store.ensureTask(r.id, 'add a file', 'implement').ok).toBe(true);
  expect(fakeDone(store, r.id, { branch, repo: r.repo, worktree: r.path, base: git(r.path, ['rev-parse', 'HEAD~1']).trim(), summary: 'did it' }).ok).toBe(true);
  r.store.close();
  onTestFinished(() => { store.close(); });
  const service = publicationService();
  const d = { store, bus: createBus(), gh: service.gh };
  return { ...r, store, dbPath, branch, service, d };
};
const creations = (calls: readonly string[][]): readonly string[][] => calls.filter((call) => call[1] === 'create');
const edits = (calls: readonly string[][]): readonly string[][] => calls.filter((call) => call[1] === 'edit');
type Rig = Awaited<ReturnType<typeof rig>>;
/** Why `/pr` did not publish, '' where it did. */
const refusal = async (h: Rig, gh: Gh = h.service.gh, id = h.id): Promise<string> => {
  const said = await prTask({ ...h.d, gh }, h.repo, id);
  return said.ok ? '' : said.error;
};
const expectPublication = async (h: Rig, outcome: { readonly succeeded: boolean }, gh: Gh = h.service.gh, id = h.id): Promise<void> => {
  expect((await refusal(h, gh, id)) === '').toBe(outcome.succeeded);
};
const remoteTip = (h: Rig): string => git(h.repo, ['ls-remote', 'origin', `refs/heads/${h.branch}`]).trim().split(/\s/u)[0] ?? '';
const noRemoteBranch = (h: Rig): void => { expect(remoteTip(h)).toBe(''); };
/** Nothing left this machine, and nothing was kept that a later `/pr` could stumble on. */
const untouched = (h: Rig): void => {
  expect(creations(h.service.calls)).toHaveLength(0);
  noRemoteBranch(h);
  expect(h.store.prOf(h.id)).toEqual(ok(null));
};
/** `/pr` goes through, and GitHub was asked for one PR in all. */
const opensOne = async (h: Rig): Promise<void> => {
  expect(await refusal(h)).toBe('');
  expect(creations(h.service.calls)).toHaveLength(1);
};
/** GitHub's own answer to each call, handed back as `say` has it. */
const answeredBy = (h: Rig, say: (args: readonly string[], result: Awaited<ReturnType<Gh>>) => Awaited<ReturnType<Gh>>): Gh =>
  async (cwd, args, options) => say(args, await h.service.gh(cwd, args, options));
const publishedRig = async (): Promise<Rig> => {
  const h = await rig();
  await expectPublication(h, { succeeded: true });
  return h;
};
/** The newest completion receipt the task's own done event names. */
const receiptOf = (h: Rig, id: string): string => {
  const done = h.store.events(id, 1, ['task.done']), event = done.ok ? done.value[0] : undefined;
  if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('missing completion');
  return event.completion.receipt;
};
/** A later commit on the task's branch, which no completion verified. */
const moved = (h: Rig): string => {
  commitMore(h.path);
  const tip = git(h.path, ['rev-parse', 'HEAD']).trim();
  git(h.repo, ['update-ref', `refs/heads/${h.branch}`, tip]);
  return tip;
};

describe('the first publication', () => {
  it('opens one PR at the very commit its completion verified', async () => {
    const h = await publishedRig(), sha = remoteTip(h);
    expect(creations(h.service.calls)).toHaveLength(1);
    expect(h.store.findReceipt(receiptOf(h, h.id))).toMatchObject({ value: { name: 'task-completion', head: sha } });
    expect(h.store.prOf(h.id)).toMatchObject({ value: { number: 7, state: 'open', pushed: sha } });
  });

  it('refuses to publish a commit made after its completion evidence, before any push or create', async () => {
    const h = await rig();
    moved(h);
    expect(await refusal(h)).toContain('not the commit its completion evidence verified');
    untouched(h);
  });

  it('refuses evidence recorded before the user steered the request, and goes through once it is verified again', async () => {
    const h = await rig();
    expect(h.store.writeRowEvent({ kind: 'task', id: h.id, patch: {} }, { type: 'task.told', taskId: h.id, text: 'also cover the empty case', repo: h.repo, at: Date.now() }, () => undefined).ok).toBe(true);
    const why = await refusal(h);
    expect(why).toContain('completion evidence no longer matches its request, report or revision');
    expect(why).toContain(`/resume ${h.id}`);
    untouched(h);
    expect(fakeDone(h.store, h.id).ok).toBe(true);
    expect(await refusal(h)).toBe('');
  });

  it('accepts the verified commit of a fix taken into the task branch', async () => {
    const h = await rig(), fix = '2', fixBranch = 'fix/task-2';
    expect(h.store.ensureTask(fix, 'fix what the review found', 'implement').ok).toBe(true);
    const tip = moved(h);
    git(h.repo, ['branch', fixBranch, tip]);
    expect(fakeDone(h.store, fix, { reviewOf: h.id, branch: fixBranch, repo: h.repo, summary: 'fixed it' }).ok).toBe(true);
    expect(await refusal(h)).toBe('');
    expect([remoteTip(h), creations(h.service.calls).length]).toEqual([tip, 1]);
  });

  it('publishes from a detached checkout when the task explicitly names its landing base', async () => {
    const h = await rig();
    expect(h.store.updateTask(h.id, { landsOn: 'main' }).ok).toBe(true);
    git(h.repo, ['checkout', '--quiet', '--detach']);
    await expectPublication(h, { succeeded: true });
    expect(h.store.prOf(h.id)).toMatchObject({ value: { base: 'main', state: 'open' } });
  });

  // 2026-12-16: the repo's own hook refused a push, and the record of that push refused every `/pr` after it.
  it('leaves nothing behind where the push was refused: the next /pr goes through', async () => {
    const h = await rig(), hooks = join(await tempDir(), 'hooks'), hook = join(hooks, 'pre-push');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho 'the check is red' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    git(h.repo, ['config', 'core.hooksPath', hooks]);
    const before = h.store.task(h.id);
    expect(await refusal(h)).toBe('push failed: the check is red');
    untouched(h);
    expect(before.ok && before.value?.lastAction).toBe((() => { const now = h.store.task(h.id); return now.ok && now.value?.lastAction; })());
    rmSync(hook);
    await opensOne(h);
  });

  it('says GitHub’s own words where it refused the PR, and the next /pr opens it', async () => {
    const h = await rig();
    const gh: Gh = (cwd, args, options) => args[1] === 'create' ? Promise.resolve(err('GraphQL: must be a collaborator')) : h.service.gh(cwd, args, options);
    expect(await refusal(h, gh)).toBe('the pull request was not opened: GraphQL: must be a collaborator');
    expect(h.store.prOf(h.id)).toEqual(ok(null));
    expect(await refusal(h)).toBe('');
  });

  it('takes up the PR GitHub made where its answer was lost, at once or on the next /pr', async () => {
    for (const listLost of [false, true]) {
      const h = await rig();
      let made = false;
      const gh = answeredBy(h, (args, result) => {
        if (args[1] === 'create') { made = true; return err('response unavailable'); }
        return listLost && made && args[1] === 'list' ? err('response unavailable') : result;
      });
      expect((await refusal(h, gh)) === '').toBe(!listLost);
      if (listLost) expect(await refusal(h)).toBe('');
      expect(creations(h.service.calls)).toHaveLength(1);
      expect(h.store.prOf(h.id)).toMatchObject({ value: { number: 7, state: 'open', pushed: remoteTip(h) } });
    }
  });

  it('takes the same PR up where its row could not be saved the first time', async () => {
    const h = await rig(), keep = vi.spyOn(h.store, 'keepPr').mockReturnValueOnce(err(new Error('PR row unavailable')));
    try { expect(await refusal(h)).toContain('could not be saved: PR row unavailable'); } finally { keep.mockRestore(); }
    await opensOne(h);
  });

  it('never pushes to an address that holds a password, nor says it', async () => {
    const h = await rig();
    git(h.repo, ['config', 'remote.origin.pushurl', 'https://fixture-user:fixture-password@github.com/o/r.git']);
    const why = await refusal(h);
    expect([why.length > 0, why.includes('fixture-password')]).toEqual([true, false]);
    git(h.repo, ['config', '--unset', 'remote.origin.pushurl']);
    untouched(h);
  });
});

describe('a second publication of the same work', () => {
  /** An open PR whose branch then moved to a newly verified commit. */
  const updating = async () => {
    const h = await publishedRig(), prior = h.store.prOf(h.id);
    const sha = moved(h);
    expect(fakeDone(h.store, h.id, { summary: 'updated verified artifact' }).ok).toBe(true);
    return { ...h, prior, sha };
  };

  it('keeps the video players an earlier Briefy put in the body', async () => {
    const h = await publishedRig();
    const players = '<!-- briefy:video -->\n\nplayers\n\n<!-- /briefy:video -->';
    expect((await h.service.gh(h.repo, ['pr', 'edit', '7', '--body', `x ${players} y`])).ok).toBe(true);
    const before = h.service.calls.length;
    await expectPublication(h, { succeeded: true });
    const edit = edits(h.service.calls.slice(before))[0] ?? [];
    expect(edit[edit.indexOf('--body') + 1]).toContain(players);
  });

  it('says the push stands where only the PR’s text was refused, and the next /pr writes it', async () => {
    const h = await updating();
    const gh: Gh = (cwd, args, options) => args[1] === 'edit' ? Promise.resolve(err('body write refused')) : h.service.gh(cwd, args, options);
    expect(await refusal(h, gh)).toBe(`pushed ${h.sha.slice(0, 8)} to PR #7, but its text was not updated: body write refused`);
    expect([remoteTip(h), h.store.prOf(h.id)]).toMatchObject([h.sha, { value: { pushed: h.sha } }]);
    expect(await refusal(h)).toBe('');
    expect([edits(h.service.calls).length, creations(h.service.calls).length]).toEqual([1, 1]);
  });

  it.each(['closed', 'merged', 'another repository', 'another base'] as const)('pushes nothing where the PR on GitHub is %s', async (change) => {
    const h = await updating(), tip = remoteTip(h);
    const gh = answeredBy(h, (args, result) => {
      if (!result.ok || args[0] !== 'api') return result;
      const swap = { closed: ['"state":"open"', '"state":"closed"'], merged: ['"state":"open","merged_at":null', `"state":"closed","merged_at":"2026-01-01T00:00:00Z","merge_commit_sha":"${'f'.repeat(40)}"`], 'another repository': ['"full_name":"o/r"', '"full_name":"other/r"'], 'another base': ['"ref":"main"', '"ref":"other"'] }[change];
      expect(result.value).toContain(swap[0]);
      return ok(result.value.replace(swap[0] ?? '', swap[1] ?? ''));
    });
    expect(await refusal(h, gh)).toMatch(change === 'closed' || change === 'merged' ? new RegExp(`^PR #7 is ${change} on GitHub`, 'u') : /is not the one Briefy kept/u);
    expect([remoteTip(h), edits(h.service.calls).length, h.store.prOf(h.id)]).toEqual([tip, 0, h.prior]);
  });
});

const taskDone = (h: Rig) => {
  const done = h.store.events(h.id, 1, ['task.done']), event = done.ok ? done.value[0] : undefined;
  if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('missing completion');
  return { ...event, completion: event.completion };
};
const taskReceipt = (h: Rig, event: ReturnType<typeof taskDone>) => {
  const receipt = h.store.findReceipt(event.completion.receipt);
  if (!receipt.ok || receipt.value === null) throw new Error('missing receipt');
  return receipt.value;
};
const completionTask = (h: Rig) => {
  const row = h.store.task(h.id);
  if (!row.ok || row.value === null) throw new Error('missing task');
  const task = row.value;
  if (task.report === null || task.workerId === null) throw new Error('missing completion inputs');
  return { ...task, report: task.report, workerId: task.workerId };
};
const goalDone = (h: Rig, id: string) => {
  const done = h.store.goalDone(id), event = done.ok ? done.value : null;
  if (event?.type !== 'goal.done' || event.completion === undefined) throw new Error('missing goal completion');
  return { ...event, completion: event.completion };
};
const corruptGoalReceipt = (h: Rig, key: string): void => {
  const receipt = h.store.findReceipt(key);
  if (!receipt.ok || receipt.value === null) throw new Error('missing goal receipt');
  expect(h.store.keepReceipt({ ...receipt.value, tree: 'f'.repeat(40) }).ok).toBe(true);
};

/** The legacy event still exists, but explicitly carries no completion authority. */
const omitCompletion = (h: Rig, event: ReturnType<typeof taskDone> | ReturnType<typeof goalDone>): void => {
  const { completion, ...legacy } = event;
  expect(completion).toBeDefined();
  expect(h.store.appendEvent({ ...legacy, seq: h.store.lastSeq() + 1 }).ok).toBe(true);
};

const completedGoal = async () => {
  const h = await rig(), made = h.store.addGoal('ship the complete change', 'preserve the selected CLI and route');
  if (!made.ok) throw made.error;
  const id = made.value;
  expect(h.store.updateGoal(id, { state: 'running', repo: h.repo, branch: h.branch, worktree: h.path }).ok).toBe(true);
  expect(h.store.updateTask(h.id, { goalId: id }).ok).toBe(true);
  await existingGoalDone({ store: h.store, bus: createBus() }, id, 'complete change');
  return { h, id };
};

/** The task finished again on `verification`, through the evidence door: the receipt its done event names. */
const completedAs = (h: Rig, disposition: 'accepted' | 'ungated', verification: Verification): string => {
  const { seq, repo, ...pending } = taskDone(h), task = completionTask(h);
  expect(seq).toBeGreaterThan(0);
  const proof = keepCompletion(h.store, task, { request: completionRequest(h.store, task), report: task.report, workerId: task.workerId, head: pending.completion.head, tree: pending.completion.tree, disposition, verification: { ...verification, checks: [...verification.checks] } });
  if (!proof.ok) throw proof.error;
  expect(h.store.writeRowEvent({ kind: 'task', id: h.id, patch: { state: 'done' } }, { ...pending, ...(repo === undefined ? {} : { repo }), completion: proof.value }, () => undefined).ok).toBe(true);
  return proof.value.receipt;
};
const publishedBody = async (h: Rig): Promise<string> => {
  await expectPublication(h, { succeeded: true });
  const create = creations(h.service.calls)[0];
  return create?.[create.indexOf('--body') + 1] ?? '';
};
const NOT_RECORDED = 'accepted; who accepted is not recorded; checks did not pass.';
const ASKS: Recourse = { kind: 'ask' };
const TAKES: Recourse = { kind: 'accept', why: 'a flaky check' };
const LINT = { name: 'lint', ok: false, evidence: 'no-unused-vars' };
const TEST = { name: 'test', ok: false, evidence: 'FAIL sum.test.mjs', failing: ['sum.test.mjs'] };
const LINTED: Verification = { passed: false, checks: [LINT] };
const LATE: Verification = { passed: false, timedOut: true, checks: [{ name: 'test', ok: true, scoped: true, evidence: 'ok' }, { name: 'lint', ok: false, timedOut: true, evidence: 'timed out' }] };
type Accepting = { readonly v: Verification; readonly says: readonly Recourse[]; readonly answer?: string; readonly by?: 'owner'; readonly nobody?: true };
const redBefore: ReadBase = (_id, red) => Promise.resolve({ branch: 'main', red: red.filter((c) => c.name === 'test').map((c) => ({ name: c.name, run: 'node --test', tests: 1 })), since: [] });
/** A refused report taken by the product's own recourse, its events kept, and the task finished on it. */
const acceptRefused = async (h: Rig, o: Accepting): Promise<void> => {
  const bus = createBus((e) => h.store.nextSeq(e)), asker = createAsker(bus), words = [...o.says];
  bus.subscribe((e) => { if (e.type === 'question.asked') asker.answer(e.questionId, o.answer ?? 'accept', o.by); });
  const { judge } = judgeSaying({ recourse: () => words.shift() ?? { kind: 'kill', why: 'nothing left to say' } });
  bus.emit({ type: 'task.verified', taskId: h.id, passed: false, checks: o.v.checks.map((c) => ({ name: c.name, ok: c.ok, evidence: c.evidence, rule: '' })) });
  const next = await afterRefusal({ store: h.store, bus, asker, repo: h.repo, judge, onBase: redBefore, ...(o.nobody === undefined ? {} : { nobodyAsked: () => true }) }, { taskId: h.id, line: 'add a file' }, { v: o.v, report: emptyReport({ summary: 'did it', confidence: 1 }) }, { retries: 0, refused: '' });
  expect('outcome' in next && next.outcome.ok).toBe(true);
  completedAs(h, 'accepted', o.v);
};

describe('who accepted a red check, as the pull request says it', () => {
  const BY_JUDGE = 'accepted by Briefy: its judge took the report; checks did not pass.';
  const BY_OWNER = 'accepted by the owner; checks did not pass.';
  it.each<readonly [string, Accepting, string]>([
    ['the owner, on its card', { v: LINTED, says: [ASKS], by: 'owner' }, BY_OWNER],
    ['the owner, on a timed-out check’s card', { v: LATE, says: [], by: 'owner' }, BY_OWNER],
    ['a card answered with no name kept', { v: LINTED, says: [ASKS] }, NOT_RECORDED],
    ['the judge', { v: LINTED, says: [TAKES] }, BY_JUDGE],
    ['the judge, the dial having taken the card', { v: LINTED, says: [ASKS, TAKES], answer: UNASKED }, BY_JUDGE],
    ['a judge that only says the owner did', { v: LINTED, says: [{ kind: 'accept', why: 'the owner accepted it' }] }, NOT_RECORDED],
    ['the starting commit, red the same way', { v: { passed: false, checks: [TEST] }, says: [] }, 'accepted by Briefy: its failing tests failed the same way before the task began; checks did not pass.'],
    ['full-auto, on a timed-out check', { v: LATE, says: [], nobody: true }, 'accepted by Briefy: its scoped checks passed; checks did not pass.'],
    ['the owner, beside tests red before the task', { v: { passed: false, checks: [TEST, LINT] }, says: [ASKS], by: 'owner' }, 'accepted by the owner; checks did not pass.'],
  ])('%s', async (_who, accepting, words) => {
    const h = await rig();
    await acceptRefused(h, accepting);
    expect(await publishedBody(h)).toContain(`Completion evidence: ${words}`);
  });

  it('reads only the round that finished the task, not a card answered before it', async () => {
    const h = await rig();
    await acceptRefused(h, { v: LINTED, says: [ASKS], by: 'owner' });
    await acceptRefused(h, { v: LINTED, says: [TAKES] });
    expect(await publishedBody(h)).toContain(`Completion evidence: ${BY_JUDGE}`);
  });
});

describe('complete publication proof validation', () => {
  it.each(['header', 'body', 'rebound', 'missing'] as const)('refuses %s task evidence rather than trusting a mutable receipt header', async (change) => {
    const h = await rig(), event = taskDone(h), receipt = taskReceipt(h, event);
    if (change === 'header' || change === 'body') expect(h.store.keepReceipt({ ...receipt, ...(change === 'header' ? { head: 'f'.repeat(40) } : { body: '{}' }) }).ok).toBe(true);
    if (change === 'missing') {
      omitCompletion(h, event);
    }
    if (change === 'rebound') {
      expect(h.store.ensureTask('other', 'another request', 'implement').ok).toBe(true);
      expect(fakeDone(h.store, 'other', { repo: h.repo, branch: h.branch }).ok).toBe(true);
      expect(h.store.appendEvent({ ...event, completion: { ...event.completion, receipt: receiptOf(h, 'other') }, seq: h.store.lastSeq() + 1 }).ok).toBe(true);
    }
    const result = await prTask(h.d, h.repo, h.id);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain(`/resume ${h.id}`);
    expect(creations(h.service.calls)).toHaveLength(0);
    noRemoteBranch(h);
  });

  it.each(['accepted', 'ungated'] as const)('publishes explicitly %s task work with a truthful verification disclosure', async (disposition) => {
    const h = await rig();
    const verification = disposition === 'accepted' ? { passed: false, checks: [{ name: 'test', ok: false, evidence: 'red check explicitly accepted' }] } : { passed: true, ungated: true, checks: [] } as const;
    const evidence = completedAs(h, disposition, verification);
    const body = await publishedBody(h);
    expect(evidence).toBe(receiptOf(h, h.id));
    expect(body).toContain(disposition === 'accepted' ? `Completion evidence: ${NOT_RECORDED}` : 'Completion evidence: ungated; no gated verification is claimed.');
    expect(body).not.toContain('Completion evidence: passing');
  });

  it('does not let a stale unrelated fix veto the own artifact’s valid proof', async () => {
    const h = await rig();
    expect(h.store.ensureTask('old-fix', 'an older repair', 'implement').ok).toBe(true);
    expect(fakeDone(h.store, 'old-fix', { repo: h.repo, branch: h.branch, reviewOf: h.id }).ok).toBe(true);
    expect(h.store.updateTask('old-fix', { brief: 'a later unrelated repair request' }).ok).toBe(true);
    await expectPublication(h, { succeeded: true });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it.each(['valid', 'missing', 'corrupt', 'active child', 'changed owner words'] as const)('requires the goal’s exact checked completion artifact (%s)', async (kind) => {
    const { h, id } = await completedGoal();
    const event = goalDone(h, id);
    if (kind === 'missing') {
      omitCompletion(h, event);
    }
    if (kind === 'corrupt') corruptGoalReceipt(h, event.completion);
    if (kind === 'active child') expect(h.store.updateTask(h.id, { ownerRevision: 1, ownerToken: 'unresolved-child' }).ok).toBe(true);
    if (kind === 'changed owner words') expect(h.store.updateGoal(id, { owner: 'a changed request' }).ok).toBe(true);
    await expectPublication(h, { succeeded: kind === 'valid' }, h.service.gh, id);
    expect(creations(h.service.calls)).toHaveLength(kind === 'valid' ? 1 : 0);
    const expectedPr: unknown = kind === 'valid' ? expect.objectContaining({ pushed: git(h.path, ['rev-parse', 'HEAD']).trim() }) : null;
    expect(h.store.prOf(id)).toMatchObject({ value: expectedPr });
  });
});
