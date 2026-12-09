// S3: the PR flows that carry an external effect, crashed right after each durable store write in turn and restarted —
// the boot's repair, the PR road's rearm, then the request once more (what full-auto's rearm or the owner's next /pr
// runs) — and two daemons consuming one publication intent at once. The remote is a real bare origin that logs each ref
// it accepts, and the PR service of `pr-publication-fixture.ts`, which keeps what it created across a lost answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { err, type Result } from '../core/result.js';
import * as serialize from '../core/serialize.js';
import type { Store } from '../memory/store.js';
import { fakeDone } from './completion-fixture.js';
import { crashedAt, eachCrash, rebooted, publicationWorld as rig, type PublicationWorld as Rig } from './crash-point-fixture.js';
import { freshStore } from './fixture.js';
import type { Gh } from './gh.js';
import { prTask, rearmWaitingPrs } from './pr-open.js';
import { publicationUnresolved, readPublication, type PublicationIntent } from './pr-publication.js';
import { commitMore, git } from './task-fixture.js';

afterEach(() => { vi.restoreAllMocks(); });

const intentOf = (store: Store, w: Rig): PublicationIntent | null => {
  const read = readPublication(store, w.repo, w.id);
  if (!read.ok) throw read.error;
  return read.value;
};

type Restarted = { readonly store: Store; readonly atCrash: PublicationIntent | null; readonly held: readonly string[]; readonly replay: Result<string, string> };

const publish = (w: Rig, store: Store): Promise<Result<string, string>> => prTask({ store, bus: createBus(), gh: w.gh }, w.repo, w.id);

/** The daemon booted again over the crashed file (`rebooted`), then the PR road's rearm on a dial that replays nothing
 *  unasked — which writes the row's line and nothing else — and the same request again. */
const restarted = async (w: Rig): Promise<Restarted> => {
  const { store, bus } = rebooted(w);
  const atCrash = intentOf(store, w);
  /** Everything recorded for the work but the row's line, which is the rearm's to write. */
  const recorded = (): unknown => {
    const row = store.task(w.id);
    return [row.ok && row.value !== null ? { ...row.value, lastAction: '', updatedAt: 0 } : row, store.prOf(w.id), intentOf(store, w)];
  };
  const unheld = recorded();
  const held = rearmWaitingPrs({ store, bus, gh: w.gh }, w.repo, { dial: 'ask' });
  expect(recorded()).toEqual(unheld);
  return { store, atCrash, held, replay: await publish(w, store) };
};

/** The intent states with a push or a create dispatched behind them and no outcome recorded: only ever read back. */
const DISPATCHED: readonly string[] = ['pushing', 'creating'];

/** The publication established once: one push of the intent's commit, one PR created, kept open and confirmed. */
const published = (w: Rig, store: Store, atCrash: PublicationIntent | null): void => {
  const intent = intentOf(store, w);
  expect(intent).toMatchObject({ state: 'confirmed', ...(atCrash === null ? {} : { id: atCrash.id, sha: atCrash.sha }) });
  expect(store.prOf(w.id)).toMatchObject({ ok: true, value: { number: 7, state: 'open', pushed: intent?.sha } });
  expect([w.creates(), w.pushes(), w.head()]).toEqual([1, 1, intent?.sha]);
};

type Crashed = Restarted & { readonly state: string };

/** The request crashed right after each of its durable writes in turn and restarted, `check` given the intent state
 *  the crash left. Every intent transition was crashed right after at least once. */
const eachRestart = async <W extends Rig>(world: () => Promise<W>, check: (w: W, n: number, at: Crashed) => void): Promise<void> => {
  const reached: string[] = [];
  const total = await eachCrash({
    world,
    flow: publish,
    check: async (w, n) => {
      const at = await restarted(w), state = at.atCrash?.state ?? 'none';
      reached.push(state);
      try { check(w, n, { ...at, state }); } finally { at.store.close(); }
    },
  });
  expect(reached).toHaveLength(total);
  for (const state of ['planned', 'pushing', 'pushed', 'creating', 'confirmed']) expect(reached).toContain(state);
};

describe('the first PR publication, crashed right after each durable write', () => {
  it('never creates or pushes twice, holds what it cannot establish, and loses no recorded state', async () => {
    await eachRestart(rig, (w, n, { store, atCrash, held, replay, state }) => {
      expect([n, w.creates() <= 1, w.pushes() <= 1]).toEqual([n, true, true]);
      // An unconfirmed intent is the boot's to name: the row says the command that takes it up.
      expect(held).toEqual(atCrash === null || state === 'confirmed' ? [] : [w.id]);
      if (DISPATCHED.includes(state)) {
        // Crashed right after recording the dispatch: what happened is not known, so it is read back and held, never sent again.
        const short = atCrash?.sha.slice(0, 12) ?? '', head = atCrash?.head ?? '';
        expect([n, replay]).toEqual([n, err(state === 'pushing' ? `PR branch push outcome is unresolved: ${head} is not at ${short} on the remote, and Briefy never sends a recorded push again — push ${short} to ${head} yourself, then /pr ${w.id} finds it` : publicationUnresolved)]);
        expect(intentOf(store, w)).toEqual(atCrash);
        expect(store.prOf(w.id)).toMatchObject({ ok: true, value: null });
        // The row says what the restart interrupted, never a network wait that did not happen, and the one way on.
        expect(store.task(w.id)).toMatchObject({ ok: true, value: { lastAction: state === 'pushing'
          ? `its PR branch push was interrupted when Briefy restarted, and Briefy never sends a recorded push again — push ${short} to ${head} yourself, then /pr ${w.id} finds it`
          : `its PR creation was interrupted when Briefy restarted — /pr ${w.id} looks for the PR it may have made, never makes another` } });
        expect([w.creates(), w.pushes()]).toEqual([0, Number(state === 'creating')]);
      } else {
        expect([n, replay.ok]).toEqual([n, true]);
        published(w, store, atCrash);
      }
    });
  }, 120_000);
});

type UpdatedRig = Rig & { readonly tip: string; readonly prior: string };
const unknownUpdate = (w: UpdatedRig, store: Store, atCrash: PublicationIntent, replay: Result<string, string>): void => {
  const beforePush = atCrash.state === 'pushing', short = atCrash.sha.slice(0, 12);
  expect(replay).toEqual(err(beforePush ? `PR branch push outcome is unresolved: ${atCrash.head} is not at ${short} on the remote, and Briefy never sends a recorded push again — push ${short} to ${atCrash.head} yourself, then /pr ${w.id} finds it` : publicationUnresolved));
  expect(intentOf(store, w)).toEqual(atCrash);
  expect([w.creates(), w.pushes(), w.head()]).toEqual([1, beforePush ? 1 : 2, beforePush ? w.prior : w.tip]);
  expect(store.prOf(w.id)).toMatchObject({ ok: true, value: { number: 7, state: 'open', pushed: w.prior } });
  expect(store.task(w.id)).toMatchObject({ ok: true, value: { lastAction: beforePush
    ? `its PR branch push was interrupted when Briefy restarted, and Briefy never sends a recorded push again — push ${short} to ${atCrash.head} yourself, then /pr ${w.id} finds it`
    : `its PR update was interrupted when Briefy restarted — /pr ${w.id} reconciles it by reading the PR back, never editing it twice` } });
};
const updatePending = (intent: PublicationIntent | null): boolean => intent?.update !== undefined && intent.state !== 'confirmed';
const updateDispatched = (intent: PublicationIntent | null): intent is PublicationIntent => intent?.update !== undefined && DISPATCHED.includes(intent.state);
const confirmedUpdate = (w: UpdatedRig, n: number, { store, atCrash, replay }: Restarted): void => {
  expect([n, replay.ok ? replay.value : replay.error]).toEqual([n, expect.stringMatching(/^updated PR #7 /u)]);
  expect([n, w.creates(), w.pushes(), w.head()]).toEqual([n, 1, 2, w.tip]);
  expect(store.prOf(w.id)).toMatchObject({ ok: true, value: { number: 7, state: 'open', pushed: w.tip } });
  expect(intentOf(store, w)).toMatchObject({ state: 'confirmed', sha: w.tip });
  if (atCrash?.update !== undefined) expect(intentOf(store, w)).toMatchObject({ id: atCrash.id, sha: atCrash.sha, state: 'confirmed' });
};
describe('a PR update push, crashed right after each durable write', () => {
  /** A confirmed PR whose branch then moved to a newly verified commit: what a second /pr pushes. */
  const updatable = async (): Promise<UpdatedRig> => {
    const w = await rig();
    expect((await prTask({ store: w.store, bus: createBus(), gh: w.gh }, w.repo, w.id)).ok).toBe(true);
    const prior = w.head();
    commitMore(w.checkout);
    expect(fakeDone(w.store, w.id).ok).toBe(true);
    return { ...w, prior, tip: git(w.repo, ['rev-parse', w.branch]).trim() };
  };

  it('lands the new commit once or holds an unknown effect, preserving the one PR and recorded state', async () => {
    await eachRestart(updatable, (w, n, { store, atCrash, held, replay }) => {
      expect(held).toEqual(updatePending(atCrash) ? [w.id] : []);
      if (updateDispatched(atCrash)) {
        unknownUpdate(w, store, atCrash, replay);
      } else {
        confirmedUpdate(w, n, { store, atCrash, held, replay });
      }
    });
  }, 120_000);
});

/** A meeting point both daemons must reach before either goes on: each has read the intent before either claims it.
 *  Once both have met, a later arrival goes straight through. */
const meeting = (): { readonly at: () => Promise<void>; readonly met: () => number } => {
  const waiting: (() => void)[] = [];
  return {
    at: () => new Promise<void>((resolve) => {
      if (waiting.length >= 2) { resolve(); return; }
      waiting.push(resolve);
      if (waiting.length === 2) for (const go of waiting) go();
    }),
    met: () => waiting.length,
  };
};

describe('two daemons consume one publication intent at once', () => {
  // Two daemons are two store handles on one file, each with its own in-process PR lock (`pr-open.ts prOnce`): the
  // lock is passed through, so only the durable claim (`savePublication`) can keep the second from publishing.
  it.each([
    { from: 'no intent', meet: 'repo view' },
    { from: 'a pushed intent', meet: 'pr list' },
  ] as const)('publishes exactly once from $from', async ({ from, meet }) => {
    const w = await rig();
    if (from === 'a pushed intent') {
      await crashedAt(w, publish, () => intentOf(w.store, w)?.state === 'pushed');
      w.revive();
    } else w.store.close();
    vi.spyOn(serialize, 'oneAtATime').mockImplementation((_key, work) => work());
    const meets = meeting();
    const daemon = (): { readonly store: Store; readonly gh: Gh } => ({
      store: freshStore(w.path),
      gh: async (cwd, args, how) => { if (args.slice(0, 2).join(' ') === meet) await meets.at(); return w.gh(cwd, args, how); },
    });
    const [a, b] = [daemon(), daemon()];
    try {
      const results = await Promise.all([a, b].map((d) => prTask({ ...d, bus: createBus() }, w.repo, w.id)));
      expect(meets.met()).toBe(2);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.error.includes('the publication intent changed'))).toHaveLength(1);
      published(w, a.store, null);
      expect(intentOf(b.store, w)).toEqual(intentOf(a.store, w));
    } finally { a.store.close(); b.store.close(); }
  }, 60_000);
});
