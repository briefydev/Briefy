import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { join } from 'node:path';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { freshStore, judgeSaying } from './fixture.js';
import { createAsker, UNASKED } from './ask.js';
import { afterRefusal } from './recourse.js';
import type { Recourse } from './arbiter.js';
import type { Probe } from './throw-probe.js';
import type { Verification } from './verify.js';
import { emptyReport } from '../workers/report.js';
import { bareOrigin, branchOf, commitMore, git, readyTask } from './task-fixture.js';
import { fakeDone } from './completion-fixture.js';
import { existingGoalDone } from './accepted-goal-fixture.js';
import { completionRequest, keepCompletion } from '../memory/task-completion.js';
import * as results from './results.js';
import { prTask, rearmWaitingPrs } from './pr-open.js';
import { planPublication, publicationMarker, publicationRequest, pushPublication, readPublication, savePublication } from './pr-publication.js';
import { publicationService } from './pr-publication-fixture.js';
import { PR_WAITS } from './pr-offline.js';
import type { Gh } from './gh.js';

const pagesOf = (text: string) => {
  const json: unknown = JSON.parse(text);
  return z.array(z.array(z.object({ head: z.object({ sha: z.string(), repo: z.object({ full_name: z.string() }).loose() }).loose(), base: z.object({ ref: z.string() }).loose(), body: z.string(), state: z.string(), merged_at: z.string().nullable() }).loose())).parse(json);
};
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
const recoveryRead = (args: readonly string[]): boolean => args[0] === 'api' && args.includes('--paginate');

/** The service commits while the client loses both its response and its immediate readback. */
const lostCreate = (gh: Gh): Gh => async (cwd, args, options) => {
  const result = await gh(cwd, args, options);
  return args[1] === 'create' || recoveryRead(args) ? err('response unavailable') : result;
};
type Rig = Awaited<ReturnType<typeof rig>>;
type GhReply = Awaited<ReturnType<Gh>>;
const uncertainPublication = async (): Promise<Rig> => {
  const h = await rig();
  expect((await prTask({ ...h.d, gh: lostCreate(h.service.gh) }, h.repo, h.id)).ok).toBe(false);
  return h;
};
const afterService = (gh: Gh, observe: (args: Parameters<Gh>[1], result: GhReply) => GhReply): Gh => async (cwd, args, options) => observe(args, await gh(cwd, args, options));
/** Apply a competing local change only after the service has handled the captured body edit. */
const afterEdit = (h: Rig, edit: () => void): Gh => afterService(h.service.gh, (args, result) => {
  if (args[1] === 'edit') edit();
  return result;
});
const afterRecovery = (h: Rig, observe: (result: GhReply) => GhReply): Gh => afterService(h.service.gh, (args, result) => recoveryRead(args) ? observe(result) : result);
/** Assert the observable publication outcome without substituting a different request or client. */
const expectPublication = async (h: Rig, outcome: { readonly succeeded: boolean }, gh: Gh = h.service.gh, id = h.id): Promise<void> => {
  expect((await prTask({ ...h.d, gh }, h.repo, id)).ok).toBe(outcome.succeeded);
};
const noRemoteBranch = (h: Rig): void => {
  expect(git(h.repo, ['ls-remote', 'origin', `refs/heads/${h.branch}`]).trim()).toBe('');
};
const publishedRig = async (): Promise<Rig> => {
  const h = await rig();
  await expectPublication(h, { succeeded: true });
  return h;
};
const creatingIntent = (h: Rig): void => {
  expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { state: 'creating' } });
};
const absentPr = (h: Rig, count: number, calls: readonly string[][] = h.service.calls): void => {
  expect(h.store.prOf(h.id)).toEqual(ok(null));
  expect(creations(calls)).toHaveLength(count);
};
const refusedPr = async (h: Rig, gh: Gh, count: number, calls: readonly string[][] = h.service.calls): Promise<void> => {
  await expectPublication(h, { succeeded: false }, gh);
  absentPr(h, count, calls);
};
const editRecovery = (result: GhReply, edit: (row: ReturnType<typeof pagesOf>[number][number]) => void): GhReply => {
  if (!result.ok) return result;
  const pages = pagesOf(result.value), row = pages[0]?.[0];
  if (row === undefined) throw new Error('missing service result');
  edit(row);
  return ok(JSON.stringify(pages));
};
const editView = <S extends z.ZodType>(args: Parameters<Gh>[1], result: GhReply, schema: S, edit: (value: z.output<S>) => void): GhReply => {
  if (args[0] !== 'pr' || args[1] !== 'view' || !result.ok) return result;
  const json: unknown = JSON.parse(result.value), value = schema.parse(json);
  edit(value);
  return ok(JSON.stringify(value));
};

/** The newest completion receipt the task's own done event names. */
const receiptOf = (h: Awaited<ReturnType<typeof rig>>, id: string): string => {
  const done = h.store.events(id, 1, ['task.done']), event = done.ok ? done.value[0] : undefined;
  if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('missing completion');
  return event.completion.receipt;
};
/** A later commit on the task's branch, which no completion verified. */
const moved = (h: Awaited<ReturnType<typeof rig>>): string => {
  commitMore(h.path);
  const tip = git(h.path, ['rev-parse', 'HEAD']).trim();
  git(h.repo, ['update-ref', `refs/heads/${h.branch}`, tip]);
  return tip;
};

describe('initial PR publication intent', () => {
  it('commits before push/create and rolls back its event on refused intent persistence', async () => {
    const h = await rig(), keep = vi.spyOn(h.store, 'keepReceipt').mockReturnValueOnce(err(new Error('intent storage unavailable')));
    const before = h.store.events(h.id, 100, ['task.alert']);
    try {
      const result = await prTask(h.d, h.repo, h.id);
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error).toContain('could not save PR publication intent');
      noRemoteBranch(h);
      expect(creations(h.service.calls)).toHaveLength(0);
      expect(readPublication(h.store, h.repo, h.id)).toEqual(ok(null));
      expect(h.store.events(h.id, 100, ['task.alert'])).toEqual(before);
    } finally { keep.mockRestore(); }
  });

  it('reaches create after the first successful push with the exact captured remote SHA', async () => {
    const h = await publishedRig();
    const intent = readPublication(h.store, h.repo, h.id);
    if (!intent.ok || intent.value === null) throw new Error('missing publication');
    expect(creations(h.service.calls)).toHaveLength(1);
    expect(git(h.repo, ['ls-remote', 'origin', `refs/heads/${h.branch}`]).trim().split(/\s/u)[0]).toBe(intent.value.sha);
  });

  /** Why `/pr` did not publish, '' where it did. */
  const refusal = async (h: Awaited<ReturnType<typeof rig>>, gh: Gh = h.service.gh): Promise<string> => {
    const said = await prTask({ ...h.d, gh }, h.repo, h.id);
    return said.ok ? '' : said.error;
  };
  /** The owner's words to the task, kept as its newest steering. */
  const steer = (h: Awaited<ReturnType<typeof rig>>): void => {
    expect(h.store.writeRowEvent({ kind: 'task', id: h.id, patch: {} }, { type: 'task.told', taskId: h.id, text: 'also cover the empty case', repo: h.repo, at: Date.now() }, () => undefined).ok).toBe(true);
  };
  const untouched = (h: Awaited<ReturnType<typeof rig>>): void => {
    expect(creations(h.service.calls)).toHaveLength(0);
    noRemoteBranch(h);
    expect(readPublication(h.store, h.repo, h.id)).toEqual(ok(null));
  };

  it('binds the intent to the completion receipt that verified the published commit', async () => {
    const h = await rig();
    expect(await refusal(h)).toBe('');
    const key = receiptOf(h, h.id), sha = pushes(h);
    expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { evidence: key, sha, state: 'confirmed' } });
    expect(h.store.findReceipt(key)).toMatchObject({ value: { name: 'task-completion', head: sha } });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it('refuses to publish a commit made after its completion evidence, before any push or create', async () => {
    const h = await rig();
    moved(h);
    expect(await refusal(h)).toContain('not the commit its completion evidence verified');
    untouched(h);
  });

  it('refuses evidence recorded before the owner steered the request, on the unchanged commit', async () => {
    const h = await rig();
    steer(h);
    expect(await refusal(h)).toContain('completion evidence no longer matches its request, report or revision');
    untouched(h);
  });

  it('accepts the verified commit of a fix taken into the task branch', async () => {
    const h = await rig(), fix = '2', fixBranch = 'fix/task-2';
    expect(h.store.ensureTask(fix, 'fix what the review found', 'implement').ok).toBe(true);
    const tip = moved(h);
    git(h.repo, ['branch', fixBranch, tip]);
    expect(fakeDone(h.store, fix, { reviewOf: h.id, branch: fixBranch, repo: h.repo, summary: 'fixed it' }).ok).toBe(true);
    expect(await refusal(h)).toBe('');
    expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { sha: tip, evidence: receiptOf(h, fix), state: 'confirmed' } });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  /** The finished task verified again where it stands, then `/pr`: the intent it leaves. */
  const republished = async (h: Awaited<ReturnType<typeof rig>>) => {
    expect(fakeDone(h.store, h.id).ok).toBe(true);
    expect(await refusal(h)).toBe('');
    return readPublication(h.store, h.repo, h.id);
  };
  const planned = async (h: Awaited<ReturnType<typeof rig>>) => {
    const made = await planPublication(h.d, h.service.gh, h.repo, { workId: h.id, branch: h.branch, head: h.branch, base: 'main' });
    if (!made.ok) throw new Error(made.error);
    return made.value;
  };
  const pushes = (h: Awaited<ReturnType<typeof rig>>): string => git(h.repo, ['ls-remote', 'origin', `refs/heads/${h.branch}`]).trim().split(/\s/u)[0] ?? '';

  it('plans an undispatched intent again for a newly verified commit, and publishes it once', async () => {
    const h = await rig(), first = await planned(h);
    const tip = moved(h);
    expect(await republished(h)).toMatchObject({ value: { id: first.id, sha: tip, evidence: receiptOf(h, h.id), state: 'confirmed' } });
    expect([creations(h.service.calls).length, pushes(h)]).toEqual([1, tip]);
  });

  it('names the resume that verifies a steered request again, then plans the undispatched intent anew', async () => {
    const h = await rig(), first = await planned(h);
    steer(h);
    expect(await refusal(h)).toBe(`could not save PR publication intent: the completion evidence no longer matches its request, report or revision; no publication was attempted — /resume ${h.id} has it verified again, then /pr ${h.id}`);
    expect([creations(h.service.calls).length, pushes(h)]).toEqual([0, '']);
    expect(readPublication(h.store, h.repo, h.id)).toEqual(ok(first));
    expect(await republished(h)).toMatchObject({ value: { id: first.id, sha: first.sha, state: 'confirmed' } });
    expect(readPublication(h.store, h.repo, h.id)).not.toMatchObject({ value: { request: first.request } });
    expect([creations(h.service.calls).length, pushes(h)]).toEqual([1, first.sha]);
  });

  it('only reads back a dispatched intent after its branch moved to a newly verified commit', async () => {
    const h = await rig();
    expect(await refusal(h, lostCreate(h.service.gh))).not.toBe('');
    const dispatched = readPublication(h.store, h.repo, h.id);
    expect(dispatched).toMatchObject({ value: { state: 'creating' } });
    const sent = pushes(h);
    moved(h);
    expect(fakeDone(h.store, h.id).ok).toBe(true);
    expect(await refusal(h)).not.toBe('');
    expect(readPublication(h.store, h.repo, h.id)).toEqual(dispatched);
    expect([creations(h.service.calls).length, pushes(h)]).toEqual([1, sent]);
  });

  it('publishes from a detached checkout when the task explicitly names its landing base', async () => {
    const h = await rig();
    expect(h.store.updateTask(h.id, { landsOn: 'main' }).ok).toBe(true);
    git(h.repo, ['checkout', '--quiet', '--detach']);
    await expectPublication(h, { succeeded: true });
    expect(h.store.prOf(h.id)).toMatchObject({ value: { base: 'main', state: 'open' } });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it('recovers the committed remote result through a new store connection without another create', async () => {
    const h = await uncertainPublication();
    creatingIntent(h);
    const hookDir = join(h.repo, '.git', 'hooks');
    const marker = join(h.repo, 'push-count');
    mkdirSync(hookDir, { recursive: true });
    writeFileSync(join(hookDir, 'pre-push'), `#!/bin/sh\nprintf x >> '${marker}'\n`);
    chmodSync(join(hookDir, 'pre-push'), 0o755);
    git(h.repo, ['config', 'core.hooksPath', hookDir]);
    const reopened = freshStore(h.dbPath);
    try {
      expect((await prTask({ ...h.d, store: reopened }, h.repo, h.id)).ok).toBe(true);
      expect(creations(h.service.calls)).toHaveLength(1);
      expect(existsSync(marker)).toBe(false);
      expect(reopened.prOf(h.id)).toMatchObject({ value: { number: 7, state: 'open' } });
      expect(readPublication(reopened, h.repo, h.id)).toMatchObject({ value: { state: 'confirmed' } });
    } finally { reopened.close(); }
  });

  it.each(['missing', 'malformed', 'failed', 'wrong head', 'wrong repository', 'wrong base', 'wrong marker'] as const)('never recreates an uncertain publication after %s readback', async (kind) => {
    const h = await uncertainPublication();
    const gh = afterRecovery(h, (result) => {
      if (kind === 'failed') return err('readback unavailable');
      if (kind === 'missing') return ok('[[]]');
      if (kind === 'malformed' || !result.ok) return ok('{');
      return editRecovery(result, (row) => {
        const mismatch = {
          'wrong head': () => { row.head.sha = 'a'.repeat(40); },
          'wrong repository': () => { row.head.repo.full_name = 'other/r'; },
          'wrong base': () => { row.base.ref = 'other-base'; },
          'wrong marker': () => { row.body = 'another publication'; },
        };
        mismatch[kind]();
      });
    });
    await refusedPr(h, gh, 1);
    creatingIntent(h);
  });

  it.each(['closed', 'merged'] as const)('keeps a matching %s remote result out of the local open lifecycle', async (state) => {
    const h = await uncertainPublication();
    const gh = afterRecovery(h, (result) => {
      if (!result.ok) return result;
      return editRecovery(result, (row) => {
        row.state = 'closed'; row.merged_at = state === 'merged' ? '2026-01-01T00:00:00Z' : null;
      });
    });
    const result = await prTask({ ...h.d, gh }, h.repo, h.id);
    expect(result.ok ? '' : result.error).toContain(`is ${state}`);
    absentPr(h, 1);
  });

  it('reconciles after the PR-row save fails, keeping the same dispatched intent', async () => {
    const h = await rig(), keep = vi.spyOn(h.store, 'keepPr').mockReturnValueOnce(err(new Error('PR row unavailable')));
    try { await expectPublication(h, { succeeded: false }); } finally { keep.mockRestore(); }
    creatingIntent(h);
    await expectPublication(h, { succeeded: true });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it('preserves newer PR progress when another connection already confirmed the same intent', async () => {
    const h = await rig();
    let observations = 0;
    const gh = afterService(h.service.gh, (args, result) => {
      // PR reads only: `repo view` asks first whether origin is on GitHub (`pr-open.ts notOnGithub`).
      if (args[0] === 'pr' && args[1] === 'view' && args.includes('--json')) observations += 1;
      if (observations === 2) {
        observations += 1;
        const pending = readPublication(h.store, h.repo, h.id);
        if (!pending.ok || pending.value === null) throw new Error('missing pending intent');
        const intent = pending.value;
        expect(h.store.transaction(() => {
          const kept = h.store.keepPr(h.id, { repo: h.repo, number: 7, url: 'https://github.com/o/r/pull/7', base: 'main', branch: h.branch, pushed: intent.sha, state: 'open', seen: ['newer progress'], tries: { test: 2 }, fixing: 'successor' });
          return kept.ok ? savePublication(h.d, { ...intent, state: 'confirmed' }, 'creating') : kept;
        }).ok).toBe(true);
      }
      return result;
    });
    await expectPublication(h, { succeeded: false }, gh);
    expect(h.store.prOf(h.id)).toMatchObject({ value: { state: 'open', seen: ['newer progress'], tries: { test: 2 }, fixing: 'successor' } });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it('grants only one stale store claimant permission to create', async () => {
    const h = await rig(), other = freshStore(h.dbPath);
    try {
      const plan = await planPublication(h.d, h.service.gh, h.repo, { workId: h.id, branch: h.branch, head: h.branch, base: 'main' });
      if (!plan.ok) throw new Error(plan.error);
      const transport = git(h.repo, ['remote', 'get-url', '--push', 'origin']).trim();
      const pushed = await pushPublication(h.d, h.repo, plan.value, transport);
      if (!pushed.ok) throw new Error(pushed.error);
      const next = { ...pushed.value, state: 'creating' as const, body: publicationMarker(pushed.value) };
      expect(savePublication(h.d, next, 'pushed').ok).toBe(true);
      expect(savePublication({ ...h.d, store: other }, next, 'pushed').ok).toBe(false);
      expect(readPublication(other, h.repo, h.id)).toMatchObject({ value: { state: 'creating', id: next.id } });
    } finally { other.close(); }
  });

  it('retains a linked unresolved intent under cache pressure and future-dated receipts', async () => {
    const h = await uncertainPublication();
    for (let i = 0; i < 2001; i += 1) expect(h.store.keepReceipt({ key: `check:${String(i)}`, repo: h.repo, head: '', tree: '', name: 'check', at: Date.now() + i, body: '{}' }).ok).toBe(true);
    creatingIntent(h);
  });

  it.each(['request', 'artifact', 'target'] as const)('refuses changed %s arguments after pre-create readback', async (change) => {
    const h = await rig();
    const gh = afterService(h.service.gh, (args, result) => {
      if (args[1] === 'list') {
        if (change === 'request') h.store.updateTask(h.id, { brief: 'changed requirements' });
        if (change === 'artifact') commitMore(h.path);
        if (change === 'target') git(h.repo, ['config', 'remote.origin.pushurl', '/another-target']);
      }
      return result;
    });
    await refusedPr(h, gh, 0);
  });

  it('refuses a durable landing change during its final remote-ref await', async () => {
    const h = await rig();
    const run = results.git;
    let changed = false;
    const read = vi.spyOn(results, 'git').mockImplementation(async (...args) => {
      const result = await run(...args);
      if (!changed && args[1][0] === 'ls-remote') { changed = true; h.store.updateTask(h.id, { landsOn: 'different-base' }); }
      return result;
    });
    try {
      await expectPublication(h, { succeeded: false });
      expect(changed).toBe(true);
      expect(creations(h.service.calls)).toHaveLength(0);
    } finally { read.mockRestore(); }
  });

  it('rechecks the remote artifact after editing an initially adopted PR', async () => {
    const h = await rig(), service = publicationService({ open: JSON.stringify([{ number: 7, url: 'https://github.com/o/r/pull/7', baseRefName: 'main' }]) });
    const gh = afterService(service.gh, (args, result) => {
      return editView(args, result, z.object({ headRefOid: z.string() }).loose(), (value) => { value.headRefOid = 'b'.repeat(40); });
    });
    await refusedPr(h, gh, 0, service.calls);
  });

  it('refuses a view response for a different PR URL after create', async () => {
    const h = await rig();
    const gh = afterService(h.service.gh, (args, result) => {
      return editView(args, result, z.object({ number: z.number(), url: z.string() }).loose(), (value) => {
        value.number = 8; value.url = 'https://github.com/o/r/pull/8';
      });
    });
    await refusedPr(h, gh, 1);
  });

  it('observes remote lifecycle once more before the PR is kept', async () => {
    const h = await rig();
    let views = 0;
    const gh = afterService(h.service.gh, (args, result) => editView(args, result, z.object({ state: z.string() }).loose(), (value) => {
      views += 1;
      if (views > 1) value.state = 'CLOSED';
    }));
    const result = await prTask({ ...h.d, gh }, h.repo, h.id);
    expect(views).toBe(2);
    expect(result.ok ? '' : result.error).toContain('is closed');
    absentPr(h, 1);
  });

  it('an update keeps the video players an earlier Briefy put in the body', async () => {
    const h = await publishedRig();
    const players = '<!-- briefy:video -->\n\nplayers\n\n<!-- /briefy:video -->';
    expect((await h.service.gh(h.repo, ['pr', 'edit', '7', '--body', `x ${players} y`])).ok).toBe(true);
    const before = h.service.calls.length;
    await expectPublication(h, { succeeded: true });
    const edit = h.service.calls.slice(before).find((c) => c[1] === 'edit') ?? [];
    expect(edit[edit.indexOf('--body') + 1]).toContain(players);
  });

  it.each(['caller', 'durable repo'] as const)('cannot hide an uncertain intent by changing its %s', async (change) => {
    const h = await uncertainPublication();
    const other = await readyTask(); bareOrigin(other.repo);
    try {
      if (change === 'durable repo') h.store.updateTask(h.id, { repo: other.repo });
      expect((await prTask(h.d, other.repo, h.id)).ok).toBe(false);
      expect(creations(h.service.calls)).toHaveLength(1);
      expect(h.store.prOf(h.id)).toEqual(ok(null));
    } finally { other.store.close(); }
  });

  it('holds an older intent when a deleted task ID is reused with a changed creation timestamp', async () => {
    const h = await uncertainPublication();
    const pending = readPublication(h.store, h.repo, h.id), read = h.store.task(h.id);
    if (!pending.ok || pending.value === null || !read.ok || read.value === null) throw new Error('missing old publication');
    const old = read.value;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(old.at + 1);
      expect(h.store.deleteTask(h.id).ok).toBe(true);
      // A number is never handed out twice (the store's mark, `short-jobs.ts TASK_HIGH`): a row filed by its number, as
      // an older store or a restore can still do, is how a deleted one comes back.
      expect(h.store.ensureTask(h.id, old.brief, old.mode).ok).toBe(true);
      expect(fakeDone(h.store, h.id, { repo: old.repo, branch: old.branch, base: old.base, worktree: old.worktree, summary: old.summary, report: old.report, taskHash: old.taskHash, rulesHash: old.rulesHash, cardHash: old.cardHash, tested: old.tested, goalId: old.goalId, reviewOf: old.reviewOf, dependsOn: old.dependsOn, landsOn: old.landsOn }).ok).toBe(true);
      expect(publicationRequest(h.store, h.id)).toEqual(ok(pending.value.request));
      const recreated = h.store.task(h.id);
      expect(recreated.ok ? recreated.value?.at : undefined).toBe(old.at + 1);
      const result = await prTask(h.d, h.repo, h.id);
      expect(result.ok ? '' : result.error).toContain('work creation record changed');
      expect(h.store.prOf(h.id)).toEqual(ok(null));
      expect(readPublication(h.store, h.repo, h.id)).toEqual(pending);
      expect(creations(h.service.calls)).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('refuses private transport metadata and ambiguous legacy waits before publication', async () => {
    const h = await rig();
    git(h.repo, ['config', 'remote.origin.pushurl', 'https://fixture-user:fixture-password@github.com/o/r.git']);
    const refused = await prTask(h.d, h.repo, h.id);
    expect(refused.ok ? '' : refused.error).not.toContain('fixture-password');
    expect(readPublication(h.store, h.repo, h.id)).toEqual(ok(null));
    git(h.repo, ['config', '--unset', 'remote.origin.pushurl']);
    h.store.updateTask(h.id, { lastAction: PR_WAITS });
    const legacy = await prTask(h.d, h.repo, h.id);
    expect(legacy.ok ? '' : legacy.error).toContain('legacy PR publication has no saved intent');
    expect(creations(h.service.calls)).toHaveLength(0);
    noRemoteBranch(h);
  });
});


describe('exact PR update reconciliation', () => {
  const updating = async () => {
    const h = await publishedRig();
    const prior = h.store.prOf(h.id);
    if (!prior.ok || prior.value === null) throw new Error('missing initial PR');
    const sha = moved(h);
    expect(fakeDone(h.store, h.id, { summary: 'updated verified artifact' }).ok).toBe(true);
    return { ...h, prior: prior.value, sha };
  };
  const tracedPushes = (): readonly string[][] => {
    const calls: string[][] = [], run = results.git;
    const trace = vi.spyOn(results, 'git').mockImplementation((cwd, args) => {
      if (args[0] === 'push') calls.push([...args]);
      return run(cwd, args);
    });
    onTestFinished(() => { trace.mockRestore(); });
    return calls;
  };
  const singleRead = (args: readonly string[]): boolean => args[0] === 'api' && args.some((arg) => /\/pulls\/\d+$/u.test(arg));
  const updateEdits = (calls: readonly string[][]): readonly string[][] => calls.filter((args) => args[0] === 'pr' && args[1] === 'edit');

  const updateEffects = (h: Rig, pushes: readonly string[][], counts: readonly [number, number]): void => {
    expect([pushes.length, updateEdits(h.service.calls).length]).toEqual(counts);
  };
  const updatedArtifact = (h: Rig & { readonly sha: string }, store = h.store): void => {
    expect(store.prOf(h.id)).toMatchObject({ value: { pushed: h.sha } });
  };

  it('persists the exact body and target before editing, then confirms a lost response by readback after reopening', async () => {
    const h = await updating(), pushes = tracedPushes();
    let edited = false, unavailable = true;
    const gh: Gh = async (cwd, args, options) => {
      if (singleRead(args) && edited && unavailable) return err('readback unavailable');
      if (args[1] === 'edit') {
        expect(h.store.prOf(h.id)).toMatchObject({ value: { pushed: h.prior.pushed } });
        expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { state: 'creating', sha: h.sha, body: args[args.indexOf('--body') + 1], update: { number: 7, url: h.prior.url } } });
      }
      const result = await h.service.gh(cwd, args, options);
      if (args[1] === 'edit') { edited = true; return err('response lost after edit'); }
      return result;
    };
    await expectPublication(h, { succeeded: false }, gh);
    expect(h.store.prOf(h.id)).toEqual(ok(h.prior));
    const reopened = freshStore(h.dbPath);
    onTestFinished(() => { reopened.close(); });
    const recovery = { ...h.d, store: reopened, gh };
    expect(rearmWaitingPrs(recovery, h.repo, { dial: 'auto-edits' })).toEqual([h.id]);
    updateEffects(h, pushes, [1, 1]);
    const remedy: unknown = expect.stringContaining(`/pr ${h.id} reconciles it`);
    expect(reopened.task(h.id)).toMatchObject({ value: { lastAction: remedy } });
    unavailable = false;
    expect(rearmWaitingPrs(recovery, h.repo, { dial: 'full-auto' })).toEqual([h.id]);
    await expect.poll(() => reopened.prOf(h.id), { timeout: 10_000 }).toMatchObject({ value: { pushed: h.sha } });
    expect([pushes.length, updateEdits(h.service.calls).length, creations(h.service.calls).length]).toEqual([1, 1, 1]);
    expect(pushes[0]?.at(-1)).toBe(`${h.sha}:refs/heads/${h.branch}`);
    updatedArtifact(h, reopened);
    expect(readPublication(reopened, h.repo, h.id)).toMatchObject({ value: { state: 'confirmed', sha: h.sha } });
    expect(reopened.updateTask(h.id, { lastAction: PR_WAITS }).ok).toBe(true);
    expect(rearmWaitingPrs(recovery, h.repo, { dial: 'full-auto' })).toEqual([]);
  });

  it('does not announce success or repeat an edit when the remote body write failed', async () => {
    const h = await updating(), pushes = tracedPushes();
    let edits = 0;
    const gh: Gh = (cwd, args, options) => {
      if (args[1] === 'edit') { edits += 1; return Promise.resolve(err('body write refused')); }
      return h.service.gh(cwd, args, options);
    };
    for (let i = 0; i < 2; i += 1) await expectPublication(h, { succeeded: false }, gh);
    expect([edits, pushes.length, creations(h.service.calls).length]).toEqual([1, 1, 1]);
    expect(h.store.prOf(h.id)).toEqual(ok(h.prior));
    creatingIntent(h);
  });

  it('pushes only the captured SHA when the local branch moves at dispatch, and withholds confirmation', async () => {
    const h = await updating(), run = results.git;
    const pushed: string[][] = [];
    let later = '';
    const trace = vi.spyOn(results, 'git').mockImplementation((cwd, args) => {
      if (args[0] === 'push') {
        pushed.push([...args]);
        git(h.path, ['commit', '--allow-empty', '-q', '-m', 'after evidence']);
        later = git(h.path, ['rev-parse', 'HEAD']).trim();
        git(h.repo, ['update-ref', `refs/heads/${h.branch}`, later]);
      }
      return run(cwd, args);
    });
    try {
      await expectPublication(h, { succeeded: false });
      expect(pushed).toHaveLength(1);
      expect(pushed[0]?.at(-1)).toBe(`${h.sha}:refs/heads/${h.branch}`);
      expect(git(h.repo, ['ls-remote', '--refs', 'origin', `refs/heads/${h.branch}`]).trim().split(/\s/u)[0]).toBe(h.sha);
      expect(later).not.toBe(h.sha);
      expect(updateEdits(h.service.calls)).toHaveLength(0);
      expect(h.store.prOf(h.id)).toEqual(ok(h.prior));
    } finally { trace.mockRestore(); }
  });

  it.each(['watcher', 'owner', 'stop generation'] as const)('preserves newer %s state arriving with an edit response', async (change) => {
    const h = await updating(), pushes = tracedPushes();
    const gh = afterEdit(h, () => {
      if (change === 'watcher') expect(h.store.keepPr(h.id, { seen: ['newer review progress'], tries: { test: 2 } }).ok).toBe(true);
      else expect(h.store.updateTask(h.id, change === 'owner' ? { ownerRevision: 1, ownerToken: 'successor' } : { stopRevision: 2, stopReason: '' }).ok).toBe(true);
    });
    await expectPublication(h, { succeeded: false }, gh);
    updateEffects(h, pushes, [1, 1]);
    expect(h.store.prOf(h.id)).toMatchObject({ value: { pushed: h.prior.pushed } });
    if (change === 'watcher') expect(h.store.prOf(h.id)).toMatchObject({ value: { seen: ['newer review progress'], tries: { test: 2 } } });
    creatingIntent(h);
  });

  it('rolls back local confirmation on persistence failure and reconciles without another effect', async () => {
    const h = await updating(), pushes = tracedPushes();
    const keep = vi.spyOn(h.store, 'keepPr').mockReturnValueOnce(err(new Error('PR storage unavailable')));
    try { await expectPublication(h, { succeeded: false }); } finally { keep.mockRestore(); }
    expect(h.store.prOf(h.id)).toEqual(ok(h.prior));
    creatingIntent(h);
    await expectPublication(h, { succeeded: true });
    updateEffects(h, pushes, [1, 1]);
    updatedArtifact(h);
  });

  it.each(['head repository', 'base repository', 'head ref', 'base ref', 'sha', 'number', 'closed', 'merged'] as const)('refuses mismatched remote %s before update effects', async (change) => {
    const h = await updating(), pushes = tracedPushes();
    const gh = afterService(h.service.gh, (args, result) => {
      if (!singleRead(args) || !result.ok) return result;
      const json: unknown = JSON.parse(result.value);
      const value = z.object({ number: z.number(), state: z.string(), merged_at: z.string().nullable(), head: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).loose() }).loose(), base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).loose() }).loose() }).loose().parse(json);
      const edits = {
        'head repository': () => { value.head.repo.full_name = 'other/repo'; },
        'base repository': () => { value.base.repo.full_name = 'other/repo'; },
        'head ref': () => { value.head.ref = 'other'; }, 'base ref': () => { value.base.ref = 'other'; },
        sha: () => { value.head.sha = 'f'.repeat(40); }, number: () => { value.number = 8; },
        closed: () => { value.state = 'closed'; }, merged: () => { value.state = 'closed'; value.merged_at = '2026-01-01T00:00:00Z'; },
      };
      edits[change]();
      return ok(JSON.stringify(value));
    });
    await expectPublication(h, { succeeded: false }, gh);
    updateEffects(h, pushes, [0, 0]);
    expect(h.store.prOf(h.id)).toEqual(ok(h.prior));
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
const unrelated: Probe = () => Promise.resolve([{ kind: 'zero', file: 'sum.test.mjs', planted: 2, ran: { passed: 0, failed: 1 } }]);
/** A refused report taken by the product's own recourse, its events kept, and the task finished on it. */
const acceptRefused = async (h: Rig, o: Accepting): Promise<void> => {
  const bus = createBus((e) => h.store.nextSeq(e)), asker = createAsker(bus), words = [...o.says];
  bus.subscribe((e) => { if (e.type === 'question.asked') asker.answer(e.questionId, o.answer ?? 'accept', o.by); });
  const { judge } = judgeSaying({ recourse: () => words.shift() ?? { kind: 'kill', why: 'nothing left to say' } });
  bus.emit({ type: 'task.verified', taskId: h.id, passed: false, checks: o.v.checks.map((c) => ({ name: c.name, ok: c.ok, evidence: c.evidence, rule: '' })) });
  const next = await afterRefusal({ store: h.store, bus, asker, repo: h.repo, judge, probe: unrelated, ...(o.nobody === undefined ? {} : { nobodyAsked: () => true }) }, { taskId: h.id, line: 'add a file' }, { v: o.v, report: emptyReport({ summary: 'did it', confidence: 1 }) }, { retries: 0, refused: '' });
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
    ['the throw-probe', { v: { passed: false, checks: [TEST] }, says: [] }, 'accepted by Briefy: its throw-probe found the failing tests unrelated to the change; checks did not pass.'],
    ['full-auto, on a timed-out check', { v: LATE, says: [], nobody: true }, 'accepted by Briefy: its scoped checks passed; checks did not pass.'],
    ['the owner, beside tests the throw-probe set aside', { v: { passed: false, checks: [TEST, LINT] }, says: [ASKS], by: 'owner' }, 'accepted by the owner, and Briefy’s throw-probe set failing tests aside as unrelated to the change; checks did not pass.'],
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
    expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { evidence, evidenceDisposition: disposition } });
    expect(body).toContain(disposition === 'accepted' ? `Completion evidence: ${NOT_RECORDED}` : 'Completion evidence: ungated; no gated verification is claimed.');
    expect(body).not.toContain('Completion evidence: passing');
  });

  it('does not let a stale unrelated fix veto the own artifact’s valid proof', async () => {
    const h = await rig();
    expect(h.store.ensureTask('old-fix', 'an older repair', 'implement').ok).toBe(true);
    expect(fakeDone(h.store, 'old-fix', { repo: h.repo, branch: h.branch, reviewOf: h.id }).ok).toBe(true);
    expect(h.store.updateTask('old-fix', { brief: 'a later unrelated repair request' }).ok).toBe(true);
    await expectPublication(h, { succeeded: true });
    expect(readPublication(h.store, h.repo, h.id)).toMatchObject({ value: { evidence: receiptOf(h, h.id), state: 'confirmed' } });
    expect(creations(h.service.calls)).toHaveLength(1);
  });

  it.each(['valid', 'missing', 'corrupt', 'active child', 'changed owner words', 'changed child generation'] as const)('requires the goal’s exact checked completion artifact (%s)', async (kind) => {
    const { h, id } = await completedGoal();
    const event = goalDone(h, id);
    if (kind === 'missing') {
      omitCompletion(h, event);
    }
    if (kind === 'corrupt') corruptGoalReceipt(h, event.completion);
    if (kind === 'active child') expect(h.store.updateTask(h.id, { ownerRevision: 1, ownerToken: 'unresolved-child' }).ok).toBe(true);
    if (kind === 'changed owner words') expect(h.store.updateGoal(id, { owner: 'a changed request' }).ok).toBe(true);
    const gh = afterService(h.service.gh, (args, result) => {
      if (kind === 'changed child generation' && args[1] === 'create') expect(h.store.updateTask(h.id, { stopRevision: 2, stopReason: '' }).ok).toBe(true);
      return result;
    });
    await expectPublication(h, { succeeded: kind === 'valid' }, gh, id);
    expect(creations(h.service.calls)).toHaveLength(kind === 'valid' || kind === 'changed child generation' ? 1 : 0);
    if (kind === 'changed child generation') {
      await expectPublication(h, { succeeded: false }, gh, id);
      expect(creations(h.service.calls)).toHaveLength(1);
      expect(readPublication(h.store, h.repo, id)).toMatchObject({ value: { state: 'creating' } });
    }
    const expectedPr: unknown = kind === 'valid' ? expect.objectContaining({ pushed: git(h.path, ['rev-parse', 'HEAD']).trim() }) : null;
    expect(h.store.prOf(id)).toMatchObject({ value: expectedPr });
  });
});
