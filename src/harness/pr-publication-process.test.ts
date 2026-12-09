// Independent runtimes have independent PR locks; only SQLite can arbitrate their shared publication intent.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { err } from '../core/result.js';
import { crashedAt, publicationWorld, type PublicationWorld } from './crash-point-fixture.js';
import { freshStore } from './fixture.js';
import { fakeDone } from './completion-fixture.js';
import { commitMore, git } from './task-fixture.js';
import type { Gh } from './gh.js';
import { prTask } from './pr-open.js';
import { withPublishers } from './publication-process-fixture.js';
import { publicationMarker, publicationUnresolved, readPublication } from './pr-publication.js';

/** Both callers observe the same empty list. Release the second after the first commits its create claim,
 *  so it tests the stale-intent refusal rather than a SQLite write-lock race. Lose the create response and
 *  immediate readback; the reopened parent reconciles against the same service without another create. */
const racingService = (w: PublicationWorld) => {
  const lists: (() => void)[] = [];
  const gh: Gh = async (cwd, args, how) => {
    const result = await w.gh(cwd, args, how);
    if (args[0] === 'pr' && args[1] === 'list') await new Promise<void>((resolve) => {
      lists.push(resolve);
      if (lists.length === 2) lists[0]?.();
    });
    if (args[1] === 'create') lists[1]?.();
    if (args[1] === 'create' || (args[0] === 'api' && args.includes('--paginate'))) return err('publication response unavailable');
    return result;
  };
  return { gh, met: () => lists.length };
};

describe('initial PR publication competed for by independent processes', () => {
  it('claims one captured create, holds the lost reply, and reconciles after reopen without replay', async () => {
    const w = await publicationWorld();
    await crashedAt(w, (world, store) => prTask({ store, bus: createBus(), gh: world.gh }, world.repo, world.id), () => { const intent = readPublication(w.store, w.repo, w.id); return intent.ok && intent.value?.state === 'pushed'; });
    w.revive();
    const service = racingService(w);
    await withPublishers(w, service.gh, async ({ ready, results }) => {
      const [first, second] = ready;
      if (first === undefined || second === undefined) throw new Error('missing publication handshakes');
      expect(ready.map(({ id, sha, state }) => ({ id, sha, state }))).toEqual([expect.objectContaining({ state: 'pushed' }), expect.objectContaining({ state: 'pushed' })]);
      expect(first.id).toBe(second.id);
      expect(first.sha).toBe(second.sha);
      expect(service.met()).toBe(2);
      expect(results.filter((result) => result.ok)).toHaveLength(0);
      expect(results.filter((result) => result.said === publicationUnresolved)).toHaveLength(1);
      expect(results.filter((result) => result.said.includes('the publication intent changed')), JSON.stringify(results)).toHaveLength(1);
      expect([w.creates(), w.pushes(), w.head()]).toEqual([1, 1, first.sha]);
      const reopened = freshStore(w.path);
      try {
        const pending = readPublication(reopened, w.repo, w.id);
        expect(pending).toMatchObject({ ok: true, value: { id: first.id, sha: first.sha, state: 'creating' } });
        if (!pending.ok || pending.value === null) throw new Error('no uncertain publication');
        expect(pending.value.body).toContain(publicationMarker(pending.value));
        expect((await prTask({ store: reopened, bus: createBus(), gh: w.gh }, w.repo, w.id)).ok).toBe(true);
        expect(readPublication(reopened, w.repo, w.id)).toMatchObject({ value: { id: pending.value.id, sha: pending.value.sha, state: 'confirmed' } });
        expect(reopened.prOf(w.id)).toMatchObject({ value: { number: 7, state: 'open', pushed: pending.value.sha } });
        expect([w.creates(), w.pushes(), w.head()]).toEqual([1, 1, pending.value.sha]);
      } finally { reopened.close(); }
    });
  });
});

const publish = (w: PublicationWorld, store = w.store) => prTask({ store, bus: createBus(), gh: w.gh }, w.repo, w.id);
const pendingAt = async (w: PublicationWorld, state: 'planned' | 'pushed'): Promise<void> => {
  await crashedAt(w, publish, () => {
    const intent = readPublication(w.store, w.repo, w.id);
    return intent.ok && intent.value?.state === state;
  });
  w.revive();
};
/** Before edit, both pushed-intent readers see the same old remote body. After edit, lose every reply until reopen. */
const updateService = (w: PublicationWorld, options: { readonly barrier: boolean }) => {
  let edits = 0;
  const waiting: (() => void)[] = [];
  const gh: Gh = async (cwd, args, how) => {
    const observed = await w.gh(cwd, args, how);
    if (args[1] === 'edit') { edits += 1; waiting[1]?.(); }
    if (edits > 0) return err('lost update reply and readback');
    if (options.barrier && args[0] === 'api') await new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length === 2) waiting[0]?.();
    });
    return observed;
  };
  return { gh, edits: () => edits, met: () => waiting.length };
};

describe('publication branch push competed for by independent processes', () => {
  it('pushes and creates once from one planned intent and remains confirmed after reopen', async () => {
    const w = await publicationWorld();
    await pendingAt(w, 'planned');
    await withPublishers(w, w.gh, async ({ ready, results }) => {
      expect(ready.map((child) => child.state)).toEqual(['planned', 'planned']);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok && (result.said.includes('the publication intent changed') || result.said === 'database is locked')), JSON.stringify(results)).toHaveLength(1);
      const reopened = freshStore(w.path);
      try {
        const intent = readPublication(reopened, w.repo, w.id);
        expect(intent).toMatchObject({ ok: true, value: { id: ready[0]?.id, sha: ready[0]?.sha, state: 'confirmed' } });
        expect(reopened.prOf(w.id)).toMatchObject({ value: { number: 7, state: 'open', pushed: ready[0]?.sha } });
        expect((await publish(w, reopened)).ok).toBe(true);
        expect(readPublication(reopened, w.repo, w.id)).toEqual(intent);
        expect([w.pushes(), w.creates(), w.head()]).toEqual([1, 1, ready[0]?.sha]);
      } finally { reopened.close(); }
    });
  });
});

describe('PR update competed for by independent processes', () => {
  it.each(['planned', 'pushed'] as const)('recovers a lost edit reply from %s without repeating a push or edit', async (state) => {
    const w = await publicationWorld();
    expect((await publish(w)).ok).toBe(true);
    const priorPr = w.store.prOf(w.id);
    if (!priorPr.ok || priorPr.value === null) throw new Error('initial PR missing');
    const prior = priorPr.value.pushed;
    commitMore(w.checkout);
    const tip = git(w.repo, ['rev-parse', w.branch]).trim();
    expect(fakeDone(w.store, w.id).ok).toBe(true);
    expect(tip).not.toBe(prior);
    await pendingAt(w, state);
    const checkpoint = freshStore(w.path);
    const pending = readPublication(checkpoint, w.repo, w.id);
    checkpoint.close();
    if (!pending.ok || pending.value?.update === undefined) throw new Error('missing update receipt');
    const priorRecord = pending.value.update.prior;
    const service = updateService(w, { barrier: state === 'pushed' });
    await withPublishers(w, service.gh, async ({ ready, results }) => {
      expect(ready.map((child) => child.state)).toEqual([state, state]);
      expect(results.filter((result) => result.ok)).toHaveLength(0);
      expect(results.filter((result) => result.said === publicationUnresolved), JSON.stringify(results)).toHaveLength(1);
      expect(results.filter((result) => (result.said.includes('the publication intent changed') || result.said === 'database is locked')), JSON.stringify(results)).toHaveLength(1);
      expect(service.edits()).toBe(1);
      expect(service.met()).toBe(state === 'pushed' ? 2 : 0);
      expect([w.pushes(), w.creates(), w.head()]).toEqual([2, 1, tip]);
      const reopened = freshStore(w.path);
      try {
        expect(readPublication(reopened, w.repo, w.id)).toMatchObject({ value: { id: ready[0]?.id, sha: tip, state: 'creating', update: { prior: priorRecord } } });
        expect(reopened.prOf(w.id)).toMatchObject({ value: { number: 7, pushed: prior } });
        // Keep counting service writes during reconciliation and a second identical request.
        let replayEdits = 0;
        const gh: Gh = (cwd, args, how) => { if (args[1] === 'edit') replayEdits += 1; return w.gh(cwd, args, how); };
        const d = { store: reopened, bus: createBus(), gh };
        expect((await prTask(d, w.repo, w.id)).ok).toBe(true);
        const confirmed = readPublication(reopened, w.repo, w.id);
        expect(confirmed).toMatchObject({ value: { id: ready[0]?.id, sha: tip, state: 'confirmed' } });
        expect(reopened.prOf(w.id)).toMatchObject({ value: { number: 7, pushed: tip } });
        expect((await prTask(d, w.repo, w.id)).ok).toBe(true);
        expect(readPublication(reopened, w.repo, w.id)).toEqual(confirmed);
        expect([w.pushes(), w.creates(), service.edits(), replayEdits, w.head()]).toEqual([2, 1, 1, 0, tip]);
      } finally { reopened.close(); }
    });
  });
});
