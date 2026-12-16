// S3: the PR flows that carry an external effect, crashed right after each durable store write in turn and restarted —
// the boot's repair, the PR road's rearm, then the request once more (what full-auto's rearm or the owner's next /pr
// runs) — and two daemons publishing one task at once. The remote is a real bare origin that logs each ref it accepts,
// and the PR service of `pr-publication-fixture.ts`, which keeps what it created across a lost answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import type { Result } from '../core/result.js';
import * as serialize from '../core/serialize.js';
import type { Store } from '../memory/store.js';
import { fakeDone } from './completion-fixture.js';
import { eachCrash, rebooted, publicationWorld as rig, type PublicationWorld as Rig } from './crash-point-fixture.js';
import { freshStore } from './fixture.js';
import type { Gh } from './gh.js';
import { prTask, rearmWaitingPrs } from './pr-open.js';
import { commitMore, git } from './task-fixture.js';

afterEach(() => { vi.restoreAllMocks(); });

const publish = (w: Rig, store: Store): Promise<Result<string, string>> => prTask({ store, bus: createBus(), gh: w.gh }, w.repo, w.id);
/** One PR on GitHub and one push of each commit, the kept row naming the head that stands there. */
const published = (w: Rig, store: Store, pushes: number): void => {
  expect([w.creates(), w.pushes()]).toEqual([1, pushes]);
  expect(store.prOf(w.id)).toMatchObject({ ok: true, value: { number: 7, state: 'open', pushed: w.head() } });
};

describe('the first PR publication, crashed right after each durable write', () => {
  it('names itself at the boot, and the next /pr opens the one PR with one push', async () => {
    const total = await eachCrash({
      world: rig, flow: publish,
      check: async (w) => {
        const { store, bus } = rebooted(w), kept = store.prOf(w.id);
        const held = rearmWaitingPrs({ store, bus, gh: w.gh }, w.repo, { dial: 'ask' });
        try {
          expect(held).toEqual(kept.ok && kept.value === null ? [w.id] : []);
          if (held.length > 0) expect(store.task(w.id)).toMatchObject({ value: { lastAction: `its PR was being opened when Briefy restarted — /pr ${w.id} opens it` } });
          const again = await publish(w, store);
          expect(again.ok ? '' : again.error).toBe('');
          published(w, store, 1);
        } finally { store.close(); }
      },
    });
    expect(total).toBeGreaterThan(1);
  }, 120_000);
});

describe('a PR update, crashed right after each durable write', () => {
  /** An open PR whose branch then moved to a newly verified commit: what a second /pr pushes. */
  const updatable = async (): Promise<Rig & { readonly tip: string }> => {
    const w = await rig();
    expect((await publish(w, w.store)).ok).toBe(true);
    commitMore(w.checkout);
    expect(fakeDone(w.store, w.id).ok).toBe(true);
    return { ...w, tip: git(w.repo, ['rev-parse', w.branch]).trim() };
  };
  it('lands the new commit once on the one PR', async () => {
    await eachCrash({
      world: updatable, flow: publish,
      check: async (w) => {
        const { store } = rebooted(w);
        try {
          const again = await publish(w, store);
          expect(again.ok ? again.value : again.error).toMatch(/^updated PR #7 /u);
          expect(w.head()).toBe(w.tip);
          published(w, store, 2);
        } finally { store.close(); }
      },
    });
  }, 120_000);
});

describe('two daemons publish one task at once', () => {
  // Two daemons are two store handles on one file, each with its own in-process PR lock (`pr-open.ts prOnce`): the lock
  // is passed through, so only git and GitHub keep the second from publishing twice. GitHub refuses a second open PR.
  it('opens one PR, and both end on it', async () => {
    const w = await rig();
    w.store.close();
    vi.spyOn(serialize, 'oneAtATime').mockImplementation((_key, work) => work());
    const waiting: (() => void)[] = [];
    let created = false;
    const daemon = (): { readonly store: Store; readonly gh: Gh } => ({
      store: freshStore(w.path),
      gh: async (cwd, args, how) => {
        if (args[1] === 'create') {
          // Both have read that no PR is open before either makes one.
          await new Promise<void>((resolve) => { waiting.push(resolve); if (waiting.length === 2) for (const go of waiting) go(); });
          if (created) return { ok: false, error: 'a pull request for branch already exists' };
          created = true;
        }
        return w.gh(cwd, args, how);
      },
    });
    const [a, b] = [daemon(), daemon()];
    try {
      const results = await Promise.all([a, b].map((d) => prTask({ ...d, bus: createBus() }, w.repo, w.id)));
      expect(waiting).toHaveLength(2);
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      published(w, a.store, 1);
    } finally { a.store.close(); b.store.close(); }
  }, 60_000);
});
