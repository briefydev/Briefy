// The disposition's road on full-auto (`pr-auto.ts`): publish where the repo publishes, else merge. Front-door E4: a pull
// request is a privileged effect as much as a merge, so the dial the merge was taken on is asked again before it opens.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCurator } from '../memory/curator.js';
import { goalIn } from '../memory/store.js';
import { err, ok, type Result } from '../core/result.js';
import { createBus, type EventBus } from '../core/events.js';
import { approvedGoalDone } from './accepted-goal-fixture.js';
import { createAsker, type Asker } from './ask.js';
import { declarationText } from './checks.js';
import { goalDisposition } from './dispose-goal.js';
import { recording } from './fixture.js';
import type { Gh } from './gh.js';
import type { Profile } from './modes.js';
import { createPrRoad } from './pr-auto.js';
import type { Publishing, PublishingDoor } from '../core/config.js';
import { publicationService } from './pr-publication-fixture.js';
import { publishRepo } from './publish-repo.js';
import { answering, bareOrigin, git, prLines, readyTask } from './task-fixture.js';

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

  it.each(['off', 'on'])('keeps publishing capability separate from goal-member publication with the queue %s', async (queue) => {
    const r = await readyTask();
    git(r.repo, ['remote', 'add', 'origin', 'https://github.com/owner/repo.git']);
    git(r.repo, ['config', 'briefy.queue', queue]);
    const { road, asked } = fullAuto(r);
    try {
      expect(await road.publishes()).toBe(true);
      expect(await road.perTask('g1')).toBe(false);
      expect(asked.filter((a) => a.startsWith('pr ') || a.startsWith('repo create '))).toEqual([]);
    } finally {
      await road.stop();
    }
  });

  // The repository the owner's words asked for is offered on a card, on full-auto too: nothing is made until a yes.
  it.each(['off', 'on'])('offers owner-requested repository setup with the queue %s and makes it only on a yes', async (queue) => {
    const r = await readyTask();
    git(r.repo, ['config', 'briefy.queue', queue]);
    const goal = r.store.addGoal('build a dashboard', 'Create a private GitHub repo named dashboard');
    if (!goal.ok) throw goal.error;
    const bus = createBus();
    const asker = createAsker(bus);
    const said = prLines(bus);
    const { road, asked } = fullAuto(r, { asker, bus });
    const made = (): readonly string[] => asked.filter((a) => a.startsWith('repo create '));
    try {
      expect(await road.perTask(goal.value)).toBe(false);
      expect(await road.perTask(goal.value)).toBe(false);
      expect(made()).toEqual([]);
      const cards = asker.pending();
      expect(cards.map((c) => c.options)).toEqual(queue === 'off' ? [['create it', 'not now']] : []);
      expect(said).toEqual(queue === 'off' ? ['“build a dashboard” asked for GitHub — a card asks before a private repo dashboard is made; its tasks wait'] : []);
      const card = cards[0];
      if (card === undefined) return;
      asker.answer(card.questionId, 'create it', 'owner');
      await vi.waitFor(() => { expect(made()).toEqual([`repo create dashboard --private --source ${r.repo} --remote origin --push`]); });
      expect(asked.filter((a) => a.startsWith('pr '))).toEqual([]);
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

// The independent read of the card (2026-11-25): the goal landed on local main while its card was open, and after a no.
describe('a finished goal that asked for a GitHub repo', () => {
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
  const pulls = (asked: readonly string[]): number => asked.filter((a) => a.startsWith('pr create ')).length;
  type Finished = Awaited<ReturnType<typeof finished>>;
  type Booted = ReturnType<Finished['boot']>;
  /** Nothing has moved yet; then the repo is made by a typed `/publish`. */
  const typed = async (g: Finished, daemon: Booted): Promise<void> => {
    g.unmoved();
    expect((await publishRepo({ store: g.r.store, gh: daemon.gh }, g.r.repo, ['dashboard'])).ok).toBe(true);
  };
  /** The goal's one pull request is opened by this daemon, and nothing moved on main. */
  const pulledOnce = async (g: Finished, daemon: Booted): Promise<void> => {
    await vi.waitFor(() => { expect([pulls(daemon.asked), g.summary()]).toEqual([1, 'integrated']); }, 10_000);
    g.unmoved();
  };

  it.each([
    { how: 'a yes on its card', answer: 'create it', restart: false },
    { how: 'a typed /publish while its card is up', answer: null, restart: false },
    { how: 'a typed /publish after a no', answer: 'not now', restart: false },
    { how: 'a yes on its card after a restart', answer: 'create it', restart: true },
    { how: 'a typed /publish after a no and a restart', answer: 'not now', restart: true },
  ])('waits off main, and goes to its pull request on $how', async ({ answer, restart }) => {
    const g = await finished();
    let daemon = g.boot();
    const reply = (): void => { const card = daemon.asker.pending()[0]; if (card !== undefined && answer !== null) daemon.asker.answer(card.questionId, answer, 'owner'); };
    const restarted = async (): Promise<void> => {
      if (!restart) return;
      await daemon.stop();
      daemon = g.boot();
    };
    try {
      await daemon.road.perTask(g.id);
      expect(daemon.asker.pending()).toHaveLength(1);
      reported(g, daemon.bus);
      await vi.waitFor(() => { expect(g.summary()).toContain(`waiting for the repo card — or /publish dashboard private makes it, or /merge ${g.id} lands it here`); });
      g.unmoved();
      if (answer === 'not now') reply();
      await restarted();
      if (answer === 'create it') {
        await vi.waitFor(() => { expect(daemon.asker.pending()).toHaveLength(1); });
        g.unmoved();
        reply();
      } else {
        await vi.waitFor(() => { expect(daemon.asker.pending()).toHaveLength(answer === null ? 1 : 0); });
        await typed(g, daemon);
      }
      await vi.waitFor(() => { expect([pulls(daemon.asked), g.summary()]).toEqual([1, 'integrated']); }, 10_000);
      expect(creates(daemon.asked)).toBe(1);
      expect(daemon.asker.pending()).toEqual([]);
      g.unmoved();
    } finally {
      await daemon.stop();
    }
  });

  it('takes its card down when it is dropped, and makes nothing on a yes that comes too late', async () => {
    const g = await finished();
    const daemon = g.boot();
    try {
      await daemon.road.perTask(g.id);
      const card = daemon.asker.pending()[0];
      expect(g.r.store.updateGoal(g.id, { state: 'dropped' }).ok).toBe(true);
      daemon.asker.answer(card?.questionId ?? '', 'create it', 'owner');
      const other = await finished();
      const again = other.boot();
      await again.road.perTask(other.id);
      again.bus.emit({ type: 'goal.dropped', goalId: other.id, reason: 'stopped by you' });
      expect(again.asker.pending()).toEqual([]);
      await again.stop();
      expect([creates(daemon.asked), creates(again.asked)]).toEqual([0, 0]);
    } finally {
      await daemon.stop();
    }
  });

  it.each(['never push', 'a GitLab origin'])('is offered no repo and is not held for one under %s', async (why) => {
    const g = await finished();
    const daemon = g.boot();
    if (why === 'never push') createCurator(g.r.store, daemon.bus, g.r.repo).propose({ text: 'never push', kind: 'rule', tags: [], source: 'user', provenance: 'user', confidence: 1 });
    else git(g.r.repo, ['remote', 'add', 'origin', 'https://gitlab.com/owner/dashboard.git']);
    try {
      await daemon.road.perTask(g.id);
      expect(daemon.asker.pending()).toEqual([]);
      reported(g, daemon.bus);
      await vi.waitFor(() => { expect(g.summary() !== 'integrated' || goalIn(g.r.store, g.id)?.state !== 'done').toBe(true); }, 10_000);
      expect(g.summary()).not.toContain('waiting for the repo');
      expect(creates(daemon.asked)).toBe(0);
    } finally {
      await daemon.stop();
    }
  });

  it('keeps its wait through a lower dial: a yes there opens nothing, and full-auto again opens its pull request', async () => {
    const g = await finished();
    const first = g.boot();
    await first.road.perTask(g.id);
    reported(g, first.bus);
    await vi.waitFor(() => { expect(g.summary()).toContain('waiting for the repo card'); });
    await first.stop();
    const lower = g.boot({ dial: 'auto-edits' });
    await vi.waitFor(() => { expect(lower.asker.pending()).toHaveLength(1); });
    lower.asker.answer(lower.asker.pending()[0]?.questionId ?? '', 'create it', 'owner');
    await vi.waitFor(() => { expect(git(g.r.repo, ['remote']).trim()).toBe('origin'); });
    await lower.road.drain();
    expect(g.summary()).toContain('waiting for the repo card');
    await lower.stop();
    expect(pulls(lower.asked)).toBe(0);
    const again = g.boot();
    try {
      await pulledOnce(g, again);
    } finally {
      await again.stop();
    }
  });

  it('opens no pull request between the origin and the end of its push', async () => {
    const g = await finished();
    let pushed = (): void => undefined;
    const push = new Promise<void>((resolve) => { pushed = resolve; });
    const daemon = g.boot({ gh: (args) => {
      if (args[0] !== 'repo' || args[1] !== 'create') return null;
      git(g.r.repo, ['remote', 'add', 'origin', GITHUB]);
      return push.then(() => ok(''));
    } });
    try {
      const made = publishRepo({ store: g.r.store, gh: daemon.gh }, g.r.repo, ['dashboard']);
      await vi.waitFor(() => { expect(creates(daemon.asked)).toBe(1); });
      reported(g, daemon.bus);
      // The road reads the folder in a few git calls; a real signal that it passed them is `gh auth status`, never asked.
      await vi.waitFor(() => { expect(daemon.asked).toContain('auth status'); }, 3_000).catch(() => undefined);
      expect([daemon.asked.includes('auth status'), pulls(daemon.asked)]).toEqual([false, 0]);
      pushed();
      expect((await made).ok).toBe(true);
      await vi.waitFor(() => { expect(pulls(daemon.asked)).toBe(1); }, 10_000);
      g.unmoved();
    } finally {
      pushed();
      await daemon.stop();
    }
  });

  it('is held, never landed here, while its GitHub repo stands and gh is signed out — at a start too', async () => {
    const g = await finished();
    git(g.r.repo, ['remote', 'add', 'origin', GITHUB]);
    const signedOut = (args: readonly string[]): Promise<Result<string, string>> | null => (args[0] === 'auth' ? Promise.resolve(err('not logged in')) : null);
    let daemon = g.boot({ gh: signedOut });
    try {
      reported(g, daemon.bus);
      await vi.waitFor(() => { expect(g.summary()).toContain('waiting for the repo'); }, 5_000);
      g.unmoved();
      await daemon.stop();
      daemon = g.boot({ gh: signedOut });
      await vi.waitFor(() => { expect(daemon.asked).toContain('auth status'); }, 5_000);
      expect(g.summary()).toContain('waiting for the repo');
      g.unmoved();
      await daemon.stop();
      daemon = g.boot();
      await pulledOnce(g, daemon);
    } finally {
      await daemon.stop();
    }
  });

  it('raises no card under "never ask me", and waits for a typed /publish', async () => {
    const g = await finished();
    const daemon = g.boot();
    const said = prLines(daemon.bus);
    createCurator(g.r.store, daemon.bus, g.r.repo).propose({ text: 'never ask me', kind: 'rule', tags: [], source: 'user', provenance: 'user', confidence: 1 });
    try {
      await daemon.road.perTask(g.id);
      await daemon.road.perTask(g.id);
      expect(daemon.asker.pending()).toEqual([]);
      expect(said.filter((l) => l.includes('/publish dashboard private'))).toHaveLength(1);
      reported(g, daemon.bus);
      await vi.waitFor(() => { expect(g.summary()).toContain(`waiting for the repo — /publish dashboard private makes it, or /merge ${g.id} lands it here`); }, 5_000);
      await typed(g, daemon);
      await vi.waitFor(() => { expect(pulls(daemon.asked)).toBe(1); }, 10_000);
    } finally {
      await daemon.stop();
    }
  });
});
