import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { NO_AUTH } from '../evals/scripted.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { PROBE } from '../workers/dry-run.js';
import { paths } from '../core/paths.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { attachRepo, bootShared } from './boot.js';
import type { Booted } from './booted.js';
import { createDryRun } from './dry-run.js';
import { mergeTask } from './results.js';
import { taskRows } from '../memory/store.js';
import { onHost } from '../workers/jail-fixture.js';

type Step = Extract<Stamped, { type: 'tour.step' }>;

/** A daemon of one repo with the dry run beside it: the attach hands the dry-run folder its own boot, as the
 *  daemon's `createRepos` does. */
const stand = async () => {
  const shared = await bootShared({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold' });
  if (!shared.ok) throw new Error(shared.error);
  const steps: Step[] = [];
  const kinds: string[] = [];
  const trace: string[] = [];
  shared.value.bus.subscribe((e) => {
    if (e.type === 'tour.step') steps.push(e);
    kinds.push(e.type === 'tour.step' ? `step:${String(e.n)}` : e.type);
    if (e.type === 'worker.text') trace.push(e.text);
    if (e.type === 'task.alert') trace.push(e.detail);
  });
  const attached = new Map<string, Booted>();
  const archived: string[] = [];
  let watched = false;
  // The home every sandbox closes, as the daemon hands it over: a demo made where one may not look fails here too.
  const { home } = paths;
  const dry = createDryRun({
    home,
    attach: async (folder) => {
      const b = await attachRepo(shared.value, { cwd: folder, db: ':memory:', workers: 'cold', ...dry.bootFor(folder) });
      if (b.ok) attached.set(folder, b.value);
      return b;
    },
    release: async (folder) => {
      // The row is out of the list before the attachment goes, so nothing attaches the folder again on its way out.
      expect(archived).toContain(folder);
      await attached.get(folder)?.stop();
      attached.delete(folder);
    },
    archive: (repo) => {
      archived.push(repo);
      return Promise.resolve();
    },
    store: shared.value.store,
    watched: () => {
      watched = true;
      return Promise.resolve();
    },
  });
  return { shared: shared.value, dry, home, steps, kinds, trace, attached, archived, watched: () => watched };
};

const until = async (done: () => boolean, ms = 30_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
};

/** The dry run started, and waited for to its sixth caption — the cue to take it. */
const startedToReady = async (s: Awaited<ReturnType<typeof stand>>): Promise<{ readonly folder: string; readonly taskId: string }> => {
  const started = await s.dry.start();
  if (!started.ok) throw new Error(started.error);
  await until(() => s.steps.some((x) => x.n === 5) || taskRows(s.shared.store).some((row) => row.state === 'failed'));
  return started.value;
};

describe('the dry run', () => {
  onHost('runs the real loop and says each stage once, in order', async () => {
    const s = await stand();
    const { folder, taskId } = await startedToReady(s);
    // The work waits for the `m` the fifth caption asks for: on the default dial, full-auto, it merged itself a second
    // after the review, under the diff `d` had opened (E163, 2026-12-09).
    expect(s.dry.bootFor(folder)).toMatchObject({ dial: 'auto-edits' });
    expect(s.steps.map((x) => x.n), JSON.stringify({ trace: s.trace, tasks: taskRows(s.shared.store).map((row) => ({ id: row.id, state: row.state, adapter: row.adapter, model: row.model, action: row.lastAction, report: row.report, failures: s.shared.store.events(row.id, 10, ['task.failed']) })) })).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.steps.every((x) => x.of === 6)).toBe(true);
    // The sandbox really refused, and nothing reached the home.
    expect(s.steps.find((x) => x.n === 2)?.fail).toBe(false);
    expect(existsSync(PROBE)).toBe(false);
    // The sixth walk, 2026-11-29: "(a nit files no fix)" stood beside a `Fix it` chip, which a nit still offers.
    expect(s.steps.filter((x) => x.n === 4).map((x) => x.text)).toEqual([expect.stringContaining('(a nit: it does not stop the merge)')]);
    const b = s.attached.get(folder);
    if (b === undefined) throw new Error('not attached');
    const merged = await mergeTask({ store: b.store, bus: b.bus, asker: b.asker }, b.repo, taskId);
    expect(merged.ok).toBe(true);
    await until(() => s.steps.some((x) => x.n === 6));
    expect(s.steps.at(-1)?.n).toBe(6);
    // The last caption is the last line: every turn the daemon started before it — `/merge`'s, the news after it —
    // has ended before it, so it is never written above a reply.
    const before = s.kinds.slice(0, s.kinds.indexOf('step:6'));
    expect(before.filter((k) => k === 'turn.started')).toHaveLength(before.filter((k) => k === 'turn.done').length);
    expect(s.watched()).toBe(true);
    // The fix and its case are on main now, and the repo's own check passes there.
    expect(() => execFileSync('sh', ['test.sh'], { cwd: folder })).not.toThrow();
    expect(taskRows(s.shared.store).map((r) => r.id)).toEqual(['1', '2']);
    const reviewed = s.shared.store.events(taskId, 1, ['task.reviewed']);
    expect(reviewed.ok && reviewed.value[0]?.type === 'task.reviewed' ? [reviewed.value[0].blocking, reviewed.value[0].findings.map((f) => f.severity)] : null).toEqual([0, ['nit']]);
    await s.dry.end();
    expect([existsSync(folder), existsSync(dirname(dirname(folder)))]).toEqual([false, false]);
    expect(s.archived).toEqual([folder]);
    // Its demo task and its review are forgotten with it (task row 107), and their numbers stay taken: the next task
    // of yours never shares a number the dry run showed you (the first-time walk, 2026-11-28).
    expect(taskRows(s.shared.store)).toEqual([]);
    expect(s.shared.store.addTask('the first of mine', 'implement')).toEqual({ ok: true, value: '3' });
    await s.shared.close();
  }, 60_000);

  onHost('says so when review is off on this machine, and still cues the take', async () => {
    const s = await stand();
    const own = await attachRepo(s.shared, { cwd: await tempRepo(), db: ':memory:', workers: 'cold' });
    if (!own.ok) throw new Error(own.error);
    await own.value.tasks.setReviewMode('off');
    await startedToReady(s);
    expect(s.steps.map((x) => x.n)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.steps.find((x) => x.n === 4)?.text).toContain('review is off');
    await s.dry.end();
    await own.value.stop();
    await s.shared.close();
  }, 60_000);

  // A daemon stopped part way through putting a run away left its row archived (the row goes first): the next boot's
  // sweep still finds it there, and leaves alone an archived folder that is no run of its.
  it('sweeps a run left behind that only the archived list names, and what an earlier version left in the home', async () => {
    const s = await stand();
    const left = join(`${s.home}-dry-runs`, '1', 'dry-run'), before = join(s.home, 'dry-runs', '1', 'dry-run'), unnamed = join(s.home, 'dry-runs', '2', 'dry-run'), yours = await tempDir();
    for (const dir of [left, before, unnamed]) await mkdir(dir, { recursive: true });
    await s.dry.sweep({ repos: [], archived: [left, before, yours] });
    expect([left, before, unnamed, `${s.home}-dry-runs`, join(s.home, 'dry-runs'), yours].map((dir) => existsSync(dir))).toEqual([false, false, false, false, false, true]);
    expect(s.archived).toEqual([left, before]);
    await s.shared.close();
  });

  it('gives the scripted worker to its own folder and to no other', async () => {
    const s = await stand();
    expect(s.dry.bootFor('/somewhere/else')).toEqual({});
    // An ended run's folder that comes back up (walk 6, 2026-11-29) boots signed out, with no worker: nothing spends.
    for (const runs of [`${s.home}-dry-runs`, join(s.home, 'dry-runs')]) expect(s.dry.bootFor(join(runs, '1', 'dry-run'))).toEqual({ adapters: [], auth: NOTHING_SIGNED_IN, preferred: null });
    await s.shared.close();
  });
});
