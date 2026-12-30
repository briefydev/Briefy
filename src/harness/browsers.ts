// Daemon composition: workers receive the resulting BrowserAccess through SpawnOptions.
import { mkdirSync } from 'node:fs';
import { learnSeed, storeSeed } from '../browser/goals.js';
import { replayFor } from '../browser/replay.js';
import { sitesFor } from '../browser/sites.js';
import { workflowsOn } from '../browser/workflows.js';
import { log } from '../core/log.js';
import { dialOf, type Profile } from '../core/profile.js';
import { keptHere, toldFor } from '../memory/store-repo.js';
import type { SpawnOptions, WorkerRef } from '../workers/adapter.js';
import { taskShots } from '../workers/scratch.js';
import { createBrowsers, type Browsers, type BrowsersOptions } from '../workers/browsers.js';
import type { WorkerDeps } from './booted.js';
import { browseRun, serving } from './browse-run.js';
import { deviceRun } from './device-run.js';
import { leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { driveInSession, type DriveTurn } from '../drive/worker.js';
import type { Check } from './verify.js';
import { err, ok, valueOr, type Result } from '../core/result.js';
import type { BrowserAccess } from '../workers/browser-tool.js';
import type { Alert } from './watch.js';

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
const BROWSE_WORKER = 'browser';

const unchecked = (why: string): readonly Check[] => [{ name: 'browser/device', ok: false, evidence: why }];

const checkedInWorker = async (access: BrowserAccess, work: () => Promise<readonly Check[]>, drive: Result<DriveTurn, string> = err('this task has no worker turn for browser/device checking')): Promise<readonly Check[]> => {
  if (access.gate() === null) return work();
  if (!drive.ok) return unchecked(`${drive.error}; no drive ran`);
  const worker = access.worker?.() ?? null;
  if (worker === null) return unchecked('this worker cannot receive drive continuations; no drive ran');
  const done = await driveInSession(worker, work, drive.value);
  return done.ok ? done.value : unchecked(done.error);
};

type TurnChannels = { readonly alert: (a: Alert) => void; readonly held: (p: Progress) => void; readonly stopped: (p: Progress) => string | null };
type BrowseEnv = Pick<TaskRunnerOptions, 'store' | 'bus' | 'effort' | 'turnMs' | 'recover' | 'browse'>;

/** Verification borrows the task's own next leg, including its event relay, recovery and token budget. */
const browseTurn = (o: BrowseEnv, p: Progress, on: TurnChannels): Result<DriveTurn, string> =>
  p.lease.worker.capability.network === 'daemon' ? err('this raw worker cannot receive screenshots and answer browser continuations; use a worker CLI with those tools') : ok(async (input) => {
    const ran = await leg(o, p, { input, onAlert: on.alert });
    on.held(ran.on);
    ran.on.watch.leg(ran.spent);
    const stopped = on.stopped(ran.on);
    return stopped === null && ran.error === null ? ok(undefined) : err(stopped ?? ran.error ?? 'the drive turn stopped');
  });

export const browseOnTask = (o: BrowseEnv, p: Progress, on: TurnChannels): (() => Promise<readonly Check[]>) =>
  async () => await o.browse?.({ taskId: p.taskId, port: p.lease.port, brief: p.line, cwd: p.lease.worktree.path, mode: p.mode, open: p.lease.open, drive: browseTurn(o, p, on) }) ?? [];

/** Whether a task's checks would look at anything: its worker left something answering on its port, or put an app on
 *  a phone. A look runs in the worker's own session (`checkedInWorker`), so a task with nothing to look at never asks
 *  for a drive turn it may not have. */
const looksAt = async (p: { readonly port: number }, app: string | null): Promise<boolean> => app !== null || (await serving(p.port));

/** The task runner's browser checks, on the worker's channels and goals. */
export const browseChecksOn = (browsers: Browsers, channelsFor: (ref: WorkerRef) => Channels, repo: string): NonNullable<TaskRunnerOptions['browse']> =>
  async (p) => {
    const app = browsers.appOf(p.taskId);
    if (!(await looksAt(p, app))) return [];
    const run = p.open === true ? { open: true as const } : {}, access = browsers.accessFor(() => p.taskId, { ...channelsFor({ workerId: BROWSE_WORKER, taskId: p.taskId, mode: 'run', ...run }), ...run }, taskShots(p.taskId));
    const work = async (): Promise<readonly Check[]> =>
      [...(await browseRun({ goals: access.goals(), brief: p.brief, port: p.port, replay: (live) => replayFor(repo, live) })), ...(await deviceRun({ goals: access.device(), brief: p.brief, app }))];
    return checkedInWorker(access, work, p.drive);
  };

/** The daemon's dial, memories, site modules, workflows and ledger: the model doors are each task's worker's. */
const seedOn = (d: Pick<WorkerDeps, 'store' | 'repo' | 'curator' | 'ownContext' | 'traced' | 'dialledHere'>, profile: () => Profile): NonNullable<BrowsersOptions['seed']> => {
  const since = Date.now(), sites = sitesFor({ curator: d.curator });
  return (taskId, { open }) => { const store = toldFor(d, taskId, open === true ? { open } : {}); return { ...storeSeed({ ...store, keepFlow: (f, at) => (d.traced(taskId) ? keptHere(d.store, d.repo) : d.store).keepFlow(f, at) }, d.repo, since), ...learnSeed(d.curator), sites, workflows: workflowsOn({ store, curator: d.curator }), profile: () => dialOf(profile(), { open, here: d.dialledHere() }), log }; };
};

export const browsersOn = (d: Pick<WorkerDeps, 'store' | 'repo' | 'bus' | 'curator' | 'ownContext' | 'traced' | 'dialledHere'>, profile: () => Profile, own?: BrowsersOptions['own']): Browsers =>
  createBrowsers({
    ...(own === undefined ? {} : { own }), bus: d.bus,
    taskOf: (taskId) => valueOr(d.store.task(taskId), null),
    shotsFor: (taskId) => { const dir = taskShots(taskId); mkdirSync(dir, { recursive: true }); return dir; },
    seed: seedOn(d, profile),
  });
