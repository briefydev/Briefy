// The disposition's road on full-auto (`pr-auto.ts`): publish where the repo publishes, else merge. Front-door E4: a pull
// request is a privileged effect as much as a merge, so the dial the merge was taken on is asked again before it opens.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCurator } from '../memory/curator.js';
import { goalIn } from '../memory/store.js';
import { ok, type Result } from '../core/result.js';
import { createBus, type EventBus } from '../core/events.js';
import { approvedGoalDone } from './accepted-goal-fixture.js';
import { createAsker, type Asker } from './ask.js';
import { declarationText } from './checks.js';
import { goalDisposition } from './dispose-goal.js';
import { markCutOff, recording } from './fixture.js';
import type { Gh } from './gh.js';
import type { Profile } from './modes.js';
import { createPrRoad } from './pr-auto.js';
import type { Publishing, PublishingDoor } from '../core/config.js';
import { publicationService } from './pr-publication-fixture.js';
import { mergeTask, revertMerge } from './results.js';
import { answering, bareOrigin, git, readyTask } from './task-fixture.js';

const GITHUB = 'https://github.com/owner/dashboard.git';

/** The road on full-auto for a ready task's repo, and every call it made to GitHub, which answers yes to each. Cards
 *  are answered yes, or — given an asker — left to whoever answers that one. */
const fullAuto = (r: Awaited<ReturnType<typeof readyTask>>, own?: { readonly asker: Asker; readonly bus: EventBus; readonly dial?: Profile; readonly publishing?: PublishingDoor; readonly gh?: (args: readonly string[]) => Promise<Result<string, string>> | null }): { readonly gh: Gh; readonly road: ReturnType<typeof createPrRoad>; readonly asked: readonly string[] } => {
  const { asker, bus } = own ?? answering('yes');
  const asked: string[] = [];
  const service = publicationService();
  const gh: Gh = (cwd, args) => {
    asked.push(args.join(' '));
    const said = own?.gh?.(args) ?? null;
    if (said !== null) return said;
    if (args[0] !== 'repo' || args[1] !== 'create') return service.gh(cwd, args);
    git(r.repo, ['remote', 'add', 'origin', GITHUB]);
    return Promise.resolve(ok(''));
  };
  const road = createPrRoad({ store: r.store, bus, asker, curator: createCurator(r.store, bus, r.repo), cwd: r.repo, repo: r.repo, dial: () => own?.dial ?? 'full-auto', auto: () => true, start: () => undefined, everyMs: 3_600_000, gh, ...(own?.publishing === undefined ? {} : { publishing: own.publishing }) });
  return { road, asked, gh };
};

/** An origin on GitHub that a push reaches: a bare repo stands in for it. */
const onGitHub = (repo: string): void => {
  git(repo, ['config', `url.${bareOrigin(repo)}.insteadOf`, GITHUB]);
  git(repo, ['remote', 'set-url', 'origin', GITHUB]);
  git(repo, ['push', '-q', 'origin', 'main']);
};

/** A folder's `/github` word, held here: what it says now, and every word kept. */
const door = (said: Publishing | null): PublishingDoor & { readonly kept: Publishing[] } => {
  let now = said;
  const kept: Publishing[] = [];
  return { kept, now: () => Promise.resolve(now), keep: (w) => { kept.push(w); now = w; return Promise.resolve(); } };
};

/** A task ready to merge in a repo on GitHub, on full-auto, with the choice of how work goes there held by `publishing`. */
const onTheRoad = async (publishing: ReturnType<typeof door>) => {
  const r = await readyTask();
  onGitHub(r.repo);
  const bus = createBus(), asker = createAsker(bus);
  return { r, asker, ...fullAuto(r, { asker, bus, publishing }) };
};

describe('the full-auto road', () => {
  // The owner, 2026-12-11: an outside test saw full-auto push, open a PR and merge on GitHub unasked. Asked once per repo.
  it.each([
    { answer: 'keep local', kept: ['local'], pr: false, ok: true },
    { answer: 'open PRs', kept: ['pr'], pr: true, ok: true },
    { answer: 'later, maybe', kept: [], pr: false, ok: false },
  ])('asks before the first push how work goes to GitHub, and on "$answer" keeps $kept', async ({ answer, kept, pr, ok: done }) => {
    const publishing = door(null);
    const { r, asker, road, asked } = await onTheRoad(publishing);
    try {
      const merged = road.merge(r.id, {});
      await vi.waitFor(() => { expect(asker.pending().map((c) => c.options)).toEqual([['open PRs', 'merge', 'keep local']]); });
      asker.answer(asker.pending()[0]?.questionId ?? '', answer, 'owner');
      const r2 = await merged;
      expect([r2.ok, publishing.kept, asked.some((a) => a.startsWith('pr create'))]).toEqual([done, kept, pr]);
      if (!r2.ok) expect(r2.error).toBe('not published — how work goes to GitHub here is not answered: /github pr, merge or local');
    } finally {
      await road.stop();
    }
  });

  it('asks nothing where the repo said already', async () => {
    const { r, asker, road, asked } = await onTheRoad(door('pr'));
    try {
      expect((await road.merge(r.id, {})).ok).toBe(true);
      expect([asker.pending(), asked.some((a) => a.startsWith('pr create'))]).toEqual([[], true]);
    } finally {
      await road.stop();
    }
  });

  it.each([
    { what: 'whose merge you undid', says: (id: string) => `its merge was undone — /pr ${id} publishes it`, before: async (r: Awaited<ReturnType<typeof readyTask>>): Promise<void> => {
      const own = { store: r.store, bus: createBus() };
      expect([(await mergeTask(own, r.repo, r.id)).ok, (await revertMerge(own, r.repo, r.id)).ok]).toEqual([true, true]);
    } },
    { what: 'a cut-off phone started', says: (id: string) => `a phone that was cut off started it: /merge ${id} lands it, /pr ${id} opens a pull request`, before: (r: Awaited<ReturnType<typeof readyTask>>): Promise<void> => {
      markCutOff(r.store, r.id);
      return Promise.resolve();
    } },
  ])('publishes nothing $what', async ({ says, before }) => {
    const { r, road, asked } = await onTheRoad(door('pr'));
    try {
      await before(r);
      expect(await road.merge(r.id, {})).toEqual({ ok: false, error: `not published — ${says(r.id)}` });
      expect(asked.filter((a) => a.startsWith('pr create'))).toEqual([]);
    } finally {
      await road.stop();
    }
  });

  it.each(['off', 'on'])('reads publishing capability without opening or making anything, with the queue %s', async (queue) => {
    const r = await readyTask();
    git(r.repo, ['remote', 'add', 'origin', 'https://github.com/owner/repo.git']);
    git(r.repo, ['config', 'briefy.queue', queue]);
    const { road, asked } = fullAuto(r);
    try {
      expect(await road.publishes()).toBe(true);
      expect(asked.filter((a) => a.startsWith('pr ') || a.startsWith('repo create '))).toEqual([]);
    } finally {
      await road.stop();
    }
  });

  it('opens no pull request once the dial it was taken on is off, and asks GitHub nothing past who is signed in', async () => {
    const r = await readyTask();
    git(r.repo, ['remote', 'add', 'origin', 'https://github.com/owner/repo.git']);
    const { road, asked } = fullAuto(r);
    const off = 'the dial is auto-edits now, not the full-auto this merge was taken on';
    const published = await road.merge(r.id, { dial: () => off });
    await road.stop();
    expect(published).toEqual({ ok: false, error: `not published — ${off}` });
    expect(asked.filter((a) => a.startsWith('pr '))).toEqual([]);
  });

  // PR #19 (2026-10-28 04:34): with the queue on, full-auto still opened a PR, GitHub merged it, and a goal's 74 files
  // reached main with no full run: main was red until it was reverted.
  it('with the merge queue on, puts the work in the queue and opens no pull request', async () => {
    const r = await readyTask();
    const github = 'https://github.com/owner/repo.git';
    git(r.repo, ['config', `url.${bareOrigin(r.repo)}.insteadOf`, github]);
    git(r.repo, ['remote', 'set-url', 'origin', github]);
    git(r.repo, ['push', '-q', 'origin', 'main']);
    git(r.repo, ['config', 'briefy.queue', 'on']);
    const { road, asked } = fullAuto(r);
    const landed = await road.merge(r.id, { dial: () => null });
    await road.stop();
    expect(landed.ok ? '' : landed.error).toBe('');
    expect(asked.filter((a) => a.startsWith('pr '))).toEqual([]);
    expect(git(r.repo, ['ls-remote', 'origin', `refs/heads/queue/task-${r.id}`])).not.toBe('');
  });
});

describe('a finished goal whose words ask for a GitHub repo', () => {
  /** A goal ready to be taken on full-auto, in a folder with no origin, and the daemon's two halves over it. */
  const finished = async () => {
    const r = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, '.briefy.json'), declarationText([{ name: 'ok', run: 'true' }]));
      git(repo, ['add', '.briefy.json']);
      git(repo, ['commit', '-q', '-m', 'declare']);
    } });
    const bare = bareOrigin(r.repo);
    git(r.repo, ['remote', 'remove', 'origin']);
    git(r.repo, ['config', `url.${bare}.insteadOf`, GITHUB]);
    const goal = r.store.addGoal('build a dashboard', 'Create a private GitHub repo named dashboard.');
    if (!goal.ok) throw goal.error;
    const id = goal.value;
    const branch = git(r.path, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    expect(r.store.updateGoal(id, { state: 'running', repo: r.repo, branch, base: git(r.repo, ['rev-parse', 'main']).trim() }).ok).toBe(true);
    const boot = (o: { readonly dial?: Profile; readonly gh?: NonNullable<Parameters<typeof fullAuto>[1]>['gh'] } = {}) => {
      const bus = recording(r.store).bus;
      const asker = createAsker(bus);
      const on = fullAuto(r, { asker, bus, ...(o.dial === undefined ? {} : { dial: o.dial }), ...(o.gh === undefined ? {} : { gh: o.gh }) });
      const disposed = goalDisposition({ store: r.store, bus, cwd: r.repo, repo: r.repo, profile: () => o.dial ?? 'full-auto', merge: on.road.merge, taskVerdict: () => ({ take: true, why: 'read' }) });
      return { ...on, bus, asker, stop: async (): Promise<void> => { disposed.stop(); await on.road.stop(); } };
    };
    const main = git(r.repo, ['rev-parse', 'main']);
    return { r, id, boot, summary: () => goalIn(r.store, id)?.summary ?? '', unmoved: () => { expect([git(r.repo, ['rev-parse', 'main']), goalIn(r.store, id)?.state]).toEqual([main, 'done']); } };
  };
  const reported = (g: Awaited<ReturnType<typeof finished>>, bus: ReturnType<typeof recording>['bus']): void => {
    approvedGoalDone({ store: g.r.store, bus }, g.id, 'integrated');
    const done = g.r.store.recent(['goal.done'], 1);
    const event = done.ok ? done.value[0] : undefined;
    if (event === undefined) throw new Error('the goal never reported');
    bus.inject(event);
  };
  const creates = (asked: readonly string[]): number => asked.filter((a) => a.startsWith('repo create ')).length;

  /** The goal reported done to a daemon on full-auto, and what `then` reads before that daemon stops. */
  const onReport = async (g: Awaited<ReturnType<typeof finished>>, then: (daemon: ReturnType<typeof g.boot>) => Promise<void>): Promise<void> => {
    const daemon = g.boot();
    try {
      reported(g, daemon.bus);
      await then(daemon);
    } finally {
      await daemon.stop();
    }
  };

  it('leaves a goal a cut-off phone started where it is, and says on its row what lands it', async () => {
    const g = await finished();
    markCutOff(g.r.store, g.id);
    await onReport(g, async () => {
      await vi.waitFor(() => { expect(g.summary()).toContain(`a phone that was cut off started it: /merge ${g.id} lands it`); }, 10_000);
      g.unmoved();
    });
  });

  it('raises no card, makes no repo and is not held for one: /publish makes it when asked', async () => {
    const g = await finished();
    await onReport(g, async (daemon) => {
      await vi.waitFor(() => { expect(g.summary() !== 'integrated' || goalIn(g.r.store, g.id)?.state !== 'done').toBe(true); }, 10_000);
      expect([daemon.asker.pending(), creates(daemon.asked), g.summary().includes('waiting for the repo')]).toEqual([[], 0, false]);
    });
  });
});
