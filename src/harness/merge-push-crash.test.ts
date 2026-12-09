// S3: a merge whose owner's rule pushes the gated commit to origin (`merge-after.ts pushLanded`), crashed right after each
// durable store write in turn — both come before the push — restarted with the PR road's boot step for a push a crash cut
// off (`merge-push.ts heldPushes`), and merged again (`merge-push.ts pushedAgain`). The remote is a real bare origin that
// logs each ref it accepts. The gate's jailed run is replaced by a green verdict on the merge (`ranIn`): the jail is not
// what is under test here.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { Result } from '../core/result.js';
import { createBus, type Stamped } from '../core/events.js';
import { freshStore } from './fixture.js';
import { fakeDone } from './completion-fixture.js';
import { tempDir } from '../workers/fixture.js';
import type { Store } from '../memory/store.js';
import { bareOrigin, git, readyTask } from './task-fixture.js';
import { countedOrigin, crashedAt, eachCrash, onDisk, rebooted, type World } from './crash-point-fixture.js';
import * as mergeAfter from './merge-after.js';
import { heldPushes } from './merge-push.js';
import { mergeTask } from './results.js';

afterEach(() => { vi.restoreAllMocks(); });

const RULE = 'push to origin main after a green gate';
type Rig = World & { readonly id: string; readonly pushes: () => number; readonly head: () => string };

/** A finished task whose repo declares one check and keeps the owner's rule to push a green merge of main. */
const rig = async (): Promise<Rig> => {
  const r = await readyTask({ before: (repo) => {
    writeFileSync(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [{ name: 'guard', run: 'true' }] })}\n`);
    git(repo, ['add', '.briefy.json']);
    git(repo, ['commit', '-q', '-m', 'declare the gate']);
  } });
  const origin = bareOrigin(r.repo), counted = countedOrigin(origin), path = join(await tempDir(), 'merge.sqlite');
  const { store } = onDisk(r, path, (s, at) => fakeDone(s, at.id, { branch: at.branch, repo: at.repo, worktree: at.worktree, base: at.base, summary: at.summary }));
  expect(store.insertMemory({ kind: 'rule', text: RULE, source: 'the owner', repo: '' }).ok).toBe(true);
  return {
    path, store, repo: r.repo, id: r.id,
    pushes: () => counted.received('refs/heads/main').length,
    head: () => git(origin, ['for-each-ref', '--format=%(objectname)', 'refs/heads/main']).trim(),
    refuse: counted.refuse, revive: counted.accept,
  };
};

const merging = (w: Rig, store: Store): Promise<Result<string, string>> => mergeTask({ store, bus: createBus() }, w.repo, w.id);

/** What a merge answered, done or refused, as one line. */
const told = (answer: Result<string, string>): string => (answer.ok ? answer.value : answer.error);
const green = (): void => { vi.spyOn(mergeAfter, 'ranIn').mockResolvedValue([{ name: 'guard', ok: true, evidence: '' }]); };

/** The daemon booted again over the crashed file (`rebooted`) with the PR road's boot step for a cut-off push awaited, and
 *  the owner's `/merge` of the work, to ask as often as a test needs. */
const restarted = async (w: Rig): Promise<{ readonly store: Store; readonly seen: readonly Stamped[]; readonly held: readonly string[]; readonly merge: () => Promise<Result<string, string>> }> => {
  const { store, bus, seen } = rebooted(w);
  return { store, seen, held: await heldPushes({ store, bus }, w.repo), merge: () => mergeTask({ store, bus }, w.repo, w.id) };
};

const lineOf = (store: Store, id: string): string => {
  const row = store.task(id);
  return row.ok ? row.value?.lastAction ?? '' : row.error.message;
};

describe('a merge pushed to origin, crashed right after each durable write', () => {
  it('names the cut-off push at boot, pushes it once on the next /merge, and never again', async () => {
    green();
    const outcomes: string[] = [];
    const total = await eachCrash({
      world: rig,
      flow: async (w, store) => {
        const out = await merging(w, store);
        outcomes.push(`${told(out)} · ${String(w.pushes())} pushed`);
        return out;
      },
      check: async (w, n) => {
        const { store, seen, held, merge } = await restarted(w);
        const sha = git(w.repo, ['rev-parse', 'main']).trim(), short = sha.slice(0, 8);
        try {
          // Merged once, nothing recorded lost, and the push was due and is not on origin: the boot says so on the row.
          expect([n, held, w.pushes(), seen.filter((e) => e.type === 'task.merged').length]).toEqual([n, [w.id], 0, 0]);
          expect([n, lineOf(store, w.id)]).toEqual([n, `task #${w.id} is merged, but origin's main does not have ${short}, the commit the gate passed — /merge ${w.id} pushes it`]);
          const again = await merge();
          expect([n, again.ok, told(again)]).toEqual([n, true, `task #${w.id} is merged; pushed main to origin at ${short}, the commit the gate passed (your rule: ${RULE})`]);
          expect([n, w.pushes(), w.head()]).toEqual([n, 1, sha]);
          const third = await merge();
          expect([n, told(third), w.pushes()]).toEqual([n, `task #${w.id} is merged, and origin's main already has ${short}, the commit the gate passed`, 1]);
          expect([n, await heldPushes({ store, bus: createBus() }, w.repo)]).toEqual([n, []]);
          expect(store.task(w.id)).toMatchObject({ ok: true, value: { state: 'merged' } });
          expect(store.recent(['task.merged'], 10)).toMatchObject({ ok: true, value: { length: 1 } });
        } finally { store.close(); }
      },
    });
    // The uncrashed run counted the writes, and its merge did reach origin, once.
    expect(outcomes[0]).toMatch(/· pushed main to origin at [0-9a-f]{8}, the commit the gate passed .* · 1 pushed$/u);
    expect(total).toBe(2);
  }, 120_000);

  it('says the push is unresolved, and claims nothing, while origin cannot be read', async () => {
    green();
    const w = await rig();
    await crashedAt(w, merging, (k) => k === 1);
    const url = git(w.repo, ['remote', 'get-url', 'origin']).trim();
    git(w.repo, ['remote', 'set-url', 'origin', `${w.path}-no-origin`]);
    const { store, held, merge } = await restarted(w);
    try {
      expect([held, lineOf(store, w.id)]).toEqual([[w.id], expect.stringMatching(/^task #\d+ is merged, but its push to origin is unresolved: origin cannot be read .* — \/merge \d+ tries it again$/u)]);
      const unread = await merge();
      expect([unread.ok, w.pushes()]).toEqual([false, 0]);
      expect(told(unread)).toMatch(/is merged, but its push to origin is unresolved: origin cannot be read/u);
      git(w.repo, ['remote', 'set-url', 'origin', url]);
      expect([(await merge()).ok, w.pushes()]).toEqual([true, 1]);
    } finally { store.close(); }
  }, 60_000);

  it('says nothing at boot of a merge whose push landed, and pushes nothing more', async () => {
    green();
    const w = await rig();
    expect((await merging(w, w.store)).ok).toBe(true);
    w.store.close();
    const { store, held, merge } = await restarted(w);
    try {
      expect([held, w.pushes()]).toEqual([[], 1]);
      expect(told(await merge())).toMatch(/^task #\d+ is merged, and origin's main already has [0-9a-f]{8}, the commit the gate passed$/u);
      expect(w.pushes()).toBe(1);
    } finally { store.close(); }
  }, 60_000);
});

/** A real local merge whose protected row committed before its first push; all state belongs to this test. */
const waitingPush = async (): Promise<Rig> => {
  green();
  const w = await rig();
  await crashedAt(w, merging, (n) => n === 1);
  w.revive();
  const store = freshStore(w.path);
  onTestFinished(() => { store.close(); });
  return { ...w, store };
};

/** A later, independent merged task with a checked artifact and a distinct durable identity. */
const laterMerged = (w: Rig, id: string, target: { readonly repo: string; readonly onto: string }): void => {
  const read = w.store.task(w.id);
  if (!read.ok || read.value === null) throw new Error('missing merged fixture');
  const row = read.value;
  const clock = vi.spyOn(Date, 'now').mockReturnValue((row.mergedAt ?? row.at) + 1);
  try {
    expect(w.store.ensureTask(id, 'another checked merge', 'implement').ok).toBe(true);
    expect(fakeDone(w.store, id, { repo: target.repo, branch: target.onto, landsOn: target.onto, gated: row.gated, lastAction: 'unchanged notice' }).ok).toBe(true);
    expect(w.store.updateTask(id, { state: 'merged' }).ok).toBe(true);
  } finally { clock.mockRestore(); }
};

const noticeBus = () => {
  const bus = createBus(), ids: string[] = [];
  bus.subscribe((e) => { if (e.type === 'task.alert') ids.push(e.taskId); });
  return { bus, ids };
};

describe('boot recovery of independent missing pushes', () => {
  it('keeps a newer merge in another repo out of this repo’s recovery notices', async () => {
    const w = await waitingPush(), other = await readyTask();
    onTestFinished(() => { other.store.close(); });
    laterMerged(w, 'other-repo', { repo: other.repo, onto: 'main' });
    const news = noticeBus();
    expect(await heldPushes({ store: w.store, bus: news.bus }, `${w.repo}/`)).toEqual([w.id]);
    expect(news.ids).toEqual([w.id]);
    expect(lineOf(w.store, 'other-repo')).toBe('unchanged notice');
    expect(lineOf(w.store, w.id)).toContain("origin's main does not have");
    expect(w.pushes()).toBe(0);
  });

  it('names each independent landing branch instead of hiding the older one', async () => {
    const w = await waitingPush();
    git(w.repo, ['branch', 'release', 'main']);
    expect(w.store.insertMemory({ kind: 'rule', text: 'push to origin release after a green gate', source: 'the owner', repo: '' }).ok).toBe(true);
    laterMerged(w, 'other-branch', { repo: w.repo, onto: 'release' });
    const before = git(w.repo, ['ls-remote', '--heads', 'origin']);
    const news = noticeBus();
    expect((await heldPushes({ store: w.store, bus: news.bus }, w.repo)).toSorted()).toEqual([w.id, 'other-branch'].toSorted());
    expect(news.ids.toSorted()).toEqual([w.id, 'other-branch'].toSorted());
    expect(lineOf(w.store, w.id)).toContain("origin's main does not have");
    expect(lineOf(w.store, 'other-branch')).toContain("origin's release does not have");
    expect(git(w.repo, ['ls-remote', '--heads', 'origin'])).toBe(before);
    expect(w.pushes()).toBe(0);
  });

  const heldNotice = async (w: Awaited<ReturnType<typeof waitingPush>>): Promise<void> => {
    const news = noticeBus();
    expect(await heldPushes({ store: w.store, bus: news.bus }, w.repo)).toEqual([w.id]);
    expect(news.ids).toEqual([w.id]);
  };

  it('reports a missing remote commit even when its tracking ref still contains the checked commit', async () => {
    const w = await waitingPush();
    const sha = git(w.repo, ['rev-parse', 'main']).trim();
    git(w.repo, ['push', '-q', 'origin', 'main']);
    const origin = git(w.repo, ['remote', 'get-url', 'origin']).trim();
    git(origin, ['update-ref', '-d', 'refs/heads/main']);
    expect(git(w.repo, ['merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'])).toBe('');
    expect([w.head(), w.pushes()]).toEqual(['', 1]);
    await heldNotice(w);
    expect(lineOf(w.store, w.id)).toContain("origin's main does not have");
    expect(w.pushes()).toBe(1);
  });

  it('holds an unreadable origin despite a tracking ref that claims the push landed', async () => {
    const w = await waitingPush();
    git(w.repo, ['update-ref', 'refs/remotes/origin/main', git(w.repo, ['rev-parse', 'main']).trim()]);
    git(w.repo, ['remote', 'set-url', 'origin', `${w.path}-missing-origin`]);
    await heldNotice(w);
    expect(lineOf(w.store, w.id)).toContain('push to origin is unresolved: origin cannot be read');
    expect(w.pushes()).toBe(0);
  });
});
