import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { executionOf, loadedRunOf } from '../core/check-words.js';
import type { Stamped } from '../core/events.js';
import { NO_AUTH } from '../evals/scripted.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { DEMO, PROBE } from '../workers/dry-run.js';
import { fixtureRepo, tempDir, tempRepo } from '../workers/fixture.js';
import { attachRepo, bootShared } from './boot.js';
import type { Booted } from './booted.js';
import { createDryRun } from './dry-run.js';
import { mergeTask } from './results.js';
import { taskRows } from '../memory/store.js';
import { onHost } from '../workers/jail-fixture.js';

type Step = Extract<Stamped, { type: 'tour.step' }>;

/** A daemon of one repo with the dry run beside it: the attach hands the dry-run folder its own boot, as the
 *  daemon's `createRepos` does. */
const stand = async (ownCalls: 'off' | 'on' = 'off') => {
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
  const home = await tempDir();
  const dry = createDryRun({
    home,
    attach: async (folder) => {
      await shared.value.save({ ownCalls: { ...shared.value.config().ownCalls, [folder]: ownCalls } });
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
  await until(() => s.steps.some((x) => x.n === 6) || taskRows(s.shared.store).some((row) => row.state === 'failed'));
  return started.value;
};

describe('the dry run', () => {
  onHost.each(['broken', 'fixed'] as const)('the independent shell check reports an executed case only for %s slug behavior', async (state) => {
    const repo = await fixtureRepo({ 'slug.sh': state === 'broken' ? DEMO.files['slug.sh'] : DEMO.fix.text, [DEMO.proof.file]: DEMO.proof.content }, 'scripted check');
    const ran = spawnSync('sh', [DEMO.proof.file], { cwd: repo, encoding: 'utf8' });
    expect(ran.status).toBe(state === 'fixed' ? 0 : 1);
    expect(executionOf(ran.stdout).ran).toEqual(state === 'fixed' ? [DEMO.proof.file] : []);
    expect(loadedRunOf(ran.stdout)).toEqual(state === 'fixed' ? { passed: 1, failed: 0, failures: [] } : null);
  });

  onHost.each(['off', 'on'] as const)('runs the real loop with own calls %s and says each stage once, in order', async (ownCalls) => {
    const s = await stand(ownCalls);
    const { folder, taskId } = await startedToReady(s);
    // The work waits for the `m` the sixth caption asks for: on the default dial, full-auto, it merged itself a second
    // after the review, under the diff `d` had opened (E163, 2026-12-09).
    expect(s.dry.bootFor(folder)).toMatchObject({ dial: 'auto-edits' });
    expect(s.steps.map((x) => x.n), JSON.stringify({ trace: s.trace, tasks: taskRows(s.shared.store).map((row) => ({ id: row.id, state: row.state, adapter: row.adapter, model: row.model, action: row.lastAction, report: row.report, failures: s.shared.store.events(row.id, 10, ['task.failed']) })) })).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(s.steps.every((x) => x.of === 7)).toBe(true);
    // Tests first is shown here and is off for a real task: the caption says both, never that every task gets it.
    expect(s.steps.find((x) => x.n === 2)?.text).toContain('off by default, `/tests on` turns it on');
    // The sandbox really refused, and nothing reached the home.
    expect(s.steps.find((x) => x.n === 3)?.fail).toBe(false);
    expect(existsSync(PROBE)).toBe(false);
    // The sixth walk, 2026-11-29: "(a nit files no fix)" stood beside a `Fix it` chip, which a nit still offers.
    expect(s.steps.filter((x) => x.n === 5).map((x) => x.text)).toEqual([expect.stringContaining('(a nit: it does not stop the merge)')]);
    const b = s.attached.get(folder);
    if (b === undefined) throw new Error('not attached');
    const merged = await mergeTask({ store: b.store, bus: b.bus, asker: b.asker }, b.repo, taskId);
    expect(merged.ok).toBe(true);
    await until(() => s.steps.some((x) => x.n === 7));
    expect(s.steps.at(-1)?.n).toBe(7);
    // The last caption is the last line: every turn the daemon started before it — `/merge`'s, the news after it —
    // has ended before it, so it is never written above a reply.
    const before = s.kinds.slice(0, s.kinds.indexOf('step:7'));
    expect(before.filter((k) => k === 'turn.started')).toHaveLength(before.filter((k) => k === 'turn.done').length);
    expect(s.watched()).toBe(true);
    // The fix and the tester's case are on main now, and the repo's own check passes there.
    expect(() => execFileSync('sh', ['test.sh'], { cwd: folder })).not.toThrow();
    expect(taskRows(s.shared.store).map((r) => r.id)).toEqual(ownCalls === 'on' ? ['1', '2'] : ['1']);
    const reviewed = s.shared.store.events(taskId, 1, ['task.reviewed']);
    expect(reviewed.ok && reviewed.value[0]?.type === 'task.reviewed' && reviewed.value[0].checkReceipt).toEqual(expect.any(String));
    await s.dry.end();
    expect(existsSync(folder)).toBe(false);
    expect(s.archived).toEqual([folder]);
    // Its demo task and its review are forgotten with it (task row 107), and their numbers stay taken: the next task
    // of yours never shares a number the dry run showed you (the first-time walk, 2026-11-28).
    expect(taskRows(s.shared.store)).toEqual([]);
    expect(s.shared.store.addTask('the first of mine', 'implement')).toEqual({ ok: true, value: ownCalls === 'on' ? '3' : '2' });
    await s.shared.close();
  }, 60_000);

  onHost('says so when review is off on this machine, and still cues the take', async () => {
    const s = await stand();
    const own = await attachRepo(s.shared, { cwd: await tempRepo(), db: ':memory:', workers: 'cold' });
    if (!own.ok) throw new Error(own.error);
    await own.value.tasks.setReviewMode('off');
    await startedToReady(s);
    expect(s.steps.map((x) => x.n)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(s.steps.find((x) => x.n === 5)?.text).toContain('review is off');
    await s.dry.end();
    await own.value.stop();
    await s.shared.close();
  }, 60_000);

  // A daemon stopped part way through putting a run away left its row archived (the row goes first): the next boot's
  // sweep still finds it there, and leaves alone an archived folder that is no run of its.
  it('sweeps a run left behind that only the archived list names', async () => {
    const s = await stand();
    const left = join(s.home, 'dry-runs', '1', 'dry-run'), yours = await tempDir();
    await mkdir(left, { recursive: true });
    await s.dry.sweep({ repos: [], archived: [left, yours] });
    expect(existsSync(dirname(left))).toBe(false);
    expect(existsSync(yours)).toBe(true);
    expect(s.archived).toEqual([left]);
    await s.shared.close();
  });

  it('gives the scripted worker to its own folder and to no other', async () => {
    const s = await stand();
    expect(s.dry.bootFor('/somewhere/else')).toEqual({});
    // An ended run's folder that comes back up (walk 6, 2026-11-29) boots signed out, with no worker: nothing spends.
    expect(s.dry.bootFor(join(s.home, 'dry-runs', '1', 'dry-run'))).toEqual({ adapters: [], supervisor: [], auth: NOTHING_SIGNED_IN, preferred: null });
    await s.shared.close();
  });
});
