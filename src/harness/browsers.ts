// Daemon composition: workers receive the resulting BrowserAccess through SpawnOptions.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { learnSeed, storeSeed } from '../browser/goals.js';
import { replayFor } from '../browser/replay.js';
import { sitesFor } from '../browser/sites.js';
import { workflowsOn } from '../browser/workflows.js';
import { log } from '../core/log.js';
import { ownCallsInWorkers } from '../core/config.js';
import { briefInvestigatesOnly } from '../core/intent.js';
import { paths } from '../core/paths.js';
import type { Profile } from '../core/profile.js';
import type { SpawnOptions, WorkerRef } from '../workers/adapter.js';
import { createBrowsers, type Browsers, type GoalSeed } from '../workers/browsers.js';
import type { WorkerDeps } from './booted.js';
import { browseRun, wantsBrowse } from './browse-run.js';
import { pageLook, pageToLook } from './page-look.js';
import { deviceRun, wantsTest } from './device-run.js';
import { leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { liftsIn } from './floors.js';
import { needsBrowser } from './delegated.js';
import type { Effort } from './effort.js';
import { driveInSession, type DriveTurn } from '../drive/worker.js';
import type { Check } from './verify.js';
import { err, ok, type Result } from '../core/result.js';
import type { BrowserAccess } from '../workers/browser-tool.js';
import type { Alert } from './watch.js';

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
const BROWSE_WORKER = 'browser';

const unchecked = (why: string): readonly Check[] => [{ name: 'browser/device', ok: false, evidence: why }];

const checkedInWorker = async (access: BrowserAccess, work: () => Promise<readonly Check[]>, drive: Result<DriveTurn, string> = err('this task has no worker turn for browser/device checking')): Promise<readonly Check[]> => {
  if (access.gate()?.ownCalls?.() !== true) return work();
  if (!drive.ok) return unchecked(`${drive.error}; no drive ran`);
  const worker = access.worker?.() ?? null;
  if (worker === null) return unchecked('this worker cannot receive drive continuations; no drive ran');
  const done = await driveInSession(worker, work, drive.value);
  return done.ok ? done.value : unchecked(done.error);
};

type TurnChannels = { readonly alert: (a: Alert) => void; readonly held: (p: Progress) => void; readonly stopped: (p: Progress, alert: Alert | null) => string | null };
type BrowseEnv = Pick<TaskRunnerOptions, 'store' | 'bus' | 'effort' | 'turnMs' | 'recover' | 'browse'>;

/** Verification borrows the task's own next leg, including its event relay, recovery and token budget. */
const browseTurn = (o: BrowseEnv, p: Progress, on: TurnChannels): Result<DriveTurn, string> =>
  p.lease.worker.capability.network === 'daemon' ? err('this raw worker cannot receive screenshots and answer browser continuations; use a worker CLI with those tools') : ok(async (input) => {
    const ran = await leg(o, p, { input, onAlert: on.alert });
    on.held(ran.on);
    const stopped = on.stopped(ran.on, ran.on.watch.leg(ran.spent));
    return stopped === null && ran.error === null ? ok(undefined) : err(stopped ?? ran.error ?? 'the drive turn stopped');
  });

export const browseOnTask = (o: BrowseEnv, p: Progress, on: TurnChannels): (() => Promise<readonly Check[]>) =>
  async () => await o.browse?.({ taskId: p.taskId, port: p.lease.port, brief: p.line, cwd: p.lease.worktree.path, mode: p.mode, drive: browseTurn(o, p, on) }) ?? [];

/** **Whether a task's checks would look at anything**, by each check's own first test (2026-11-17). With own calls on,
 *  the default since 2026-11-16, a look runs in the worker's own session (`checkedInWorker`), and one that could not
 *  start there was a failed check: every full-auto build on a worker that takes no drive turn ended "browser/device
 *  failed — the same check refused it twice", for a look it never needed (#272's near run: dispute, restart). */
const looksAt = (p: { readonly mode: string; readonly cwd: string; readonly brief: string }): boolean =>
  p.mode === 'implement' ? pageToLook(p.cwd) : wantsBrowse(p.brief) || wantsTest(p.brief);

/** The task runner's browser checks, on the worker's channels and goals. */
export const browseChecksOn = (browsers: Browsers, channelsFor: (ref: WorkerRef) => Channels, repo: string, profile: () => Profile): NonNullable<TaskRunnerOptions['browse']> => {
  const looked = new Set<string>();
  return async (p) => {
    const access = browsers.accessFor(() => p.taskId, channelsFor({ workerId: BROWSE_WORKER, taskId: p.taskId, mode: 'run' }));
    if (p.mode === 'implement' && profile() !== 'full-auto') return [];
    const work = async (): Promise<readonly Check[]> => {
      if (p.mode === 'implement') {
        const first = !looked.has(p.taskId);
        looked.add(p.taskId);
        return pageLook({ goals: access.goals(), cwd: p.cwd, brief: p.brief, first });
      }
      return [...(await browseRun({ goals: access.goals(), brief: p.brief, port: p.port, replay: (live) => replayFor(repo, live) })), ...(await deviceRun({ goals: access.device(), brief: p.brief, app: browsers.appOf(p.taskId) }))];
    };
    return looksAt(p) ? checkedInWorker(access, work, p.drive) : work();
  };
};

/** The daemon's model doors, dial, memories, site modules, workflows and ledger. */
const seedOn = (d: Pick<WorkerDeps, 'store' | 'repo' | 'once' | 'zoom' | 'rungs' | 'curator' | 'config'>, profile: () => Profile): GoalSeed => ({
  ...storeSeed(d.store, d.repo, Date.now()),
  ...learnSeed(d.curator),
  sites: sitesFor({ curator: d.curator }),
  workflows: workflowsOn({ store: d.store, curator: d.curator }),
  once: d.once,
  zoom: d.zoom ?? null,
  cheap: (prompt, tokens, ms) => (d.rungs()[0]?.ask ?? d.once)(prompt, tokens, ms),
  ownCalls: () => ownCallsInWorkers(d.config(), d.repo),
  profile,
  log,
});

/** Low effort grants implement tasks a page only when their brief asks for one, and so the ones read as investigations
 *  by their opening words: a wording match hands out no page. */
const pageless = (effort: Effort, task: { readonly brief: string; readonly mode: string }): boolean =>
  effort === 'low' && (task.mode === 'implement' || (task.mode === 'investigate' && briefInvestigatesOnly(task.brief))) && !needsBrowser(task.brief);

export const browsersOn = (d: Pick<WorkerDeps, 'store' | 'repo' | 'bus' | 'once' | 'rungs' | 'curator' | 'effort' | 'config'>, profile: () => Profile): Browsers =>
  createBrowsers({
    bus: d.bus,
    holds: (task) => !pageless(d.effort(), task),
    taskOf: (taskId) => {
      const task = d.store.task(taskId);
      return task.ok ? task.value : null;
    },
    lifts: () => liftsIn(d.store, d.repo),
    shotsFor: (taskId) => {
      const dir = join(paths.home, 'shots', taskId);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
    seed: seedOn(d, profile),
  });
