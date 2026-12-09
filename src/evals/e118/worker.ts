// E118 uses the same worker continuation and RPC door as a real browser request.
// Its model choices are explicit inputs; it never guesses a route from available logins.
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createBus } from '../../core/events.js';
import { paths } from '../../core/paths.js';
import { folderKey } from '../../core/same-path.js';
import type { Assign } from '../../harness/assign.js';
import { attachRepo, bootShared, type Booted, type BootOptions, type Shared } from '../../harness/boot.js';
import { closeInOrder } from '../../harness/booted.js';
import { roleChooser } from '../../harness/choices.js';
import { catalogPath, refreshDiscovered } from '../../harness/discovery.js';
import { asEffort, type Effort } from '../../harness/effort.js';
import { filmRefusal } from '../../harness/pr-video.js';
import { createRepos, type Repos } from '../../harness/repos.js';
import { detectAuth } from '../../providers/auth.js';
import { planInstallation } from '../../providers/cli-bins.js';
import { identityOf, splitIdentity } from '../../workers/adapter.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { adaptersFor } from '../../workers/index.js';
import { listen, type Listening } from '../daemon-fixture.js';

type Settings = { readonly front: string; readonly worker: string; readonly nativeCodex: boolean; readonly effort: Effort };

const required = (name: string): string => {
  const value = process.env[name]?.trim() ?? '';
  if (value === '') throw new Error(`E118 requires ${name}; supply the selected route explicitly`);
  return value;
};

const settings = (): Settings => {
  const front = required('BRIEFY_EVAL_FRONT');
  const worker = required('BRIEFY_EVAL_WORKER');
  const native = required('BRIEFY_EVAL_NATIVE_CODEX');
  const effort = asEffort(required('BRIEFY_EVAL_EFFORT'));
  if (effort === null) throw new Error('BRIEFY_EVAL_EFFORT must name a supported effort level');
  if (native !== 'on' && native !== 'off') throw new Error('BRIEFY_EVAL_NATIVE_CODEX must be on or off');
  const identity = splitIdentity(worker);
  if (identity.adapter === '' || identity.model === '') throw new Error('BRIEFY_EVAL_WORKER must name an exact adapter:model, not an automatic model');
  return { front, worker, nativeCodex: native === 'on', effort };
};

/** Refuse the live home, aliases of it, and an existing socket before any setup writes. */
const isolatedHome = async (): Promise<void> => {
  const home = required('BRIEFY_HOME');
  const live = join(homedir(), '.briefy');
  if (!isAbsolute(home) || resolve(home) === resolve(live)) throw new Error('E118 needs an isolated BRIEFY_HOME, never the live ~/.briefy home');
  if (resolve(home) !== resolve(paths.home)) throw new Error('Set BRIEFY_HOME before starting E118; its paths are already loaded');
  const [actual, owner] = await Promise.all([realpath(home), realpath(live).catch(() => resolve(live))]);
  if (actual === owner) throw new Error('E118 needs an isolated BRIEFY_HOME, never an alias of the live ~/.briefy home');
  const occupied = await lstat(paths.socket).then(() => true, (cause: unknown) => {
    if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'ENOENT') throw cause;
    return false;
  });
  if (occupied) throw new Error(`E118 refuses an existing socket path: ${paths.socket}`);
};

const assignedWorker = async (assign: Assign, worker: string): Promise<void> => {
  const task = { taskId: 'e118-route', mode: 'browse' as const };
  await assign.fitted(task);
  const role = assign.roles().find((row) => row.role === 'worker');
  const pick = assign.rank(task)[0];
  const actual = pick === undefined ? '' : identityOf(pick.adapter, pick.model);
  if (role?.model !== worker || actual !== worker) throw new Error(`E118 requested worker ${worker}, but the effective browse route is ${actual || 'unavailable'} (role: ${role?.model ?? 'unavailable'})`);
};

const selectedRoute = async (b: Booted, selected: Settings): Promise<void> => {
  if (b.front.candidate !== selected.front) throw new Error(`E118 requested front ${selected.front}, but boot selected ${b.front.candidate}`);
  if (b.chatDrive === undefined || b.assign === null) throw new Error('E118 needs the existing browse worker continuation; no worker pool is available');
  await b.front.chooseRole('worker', selected.worker);
  await assignedWorker(b.assign, selected.worker);
  const adapter = adaptersFor(b.auth, { ownCalls: true, planInstalled: planInstallation.binary() !== null }).find((candidate) => candidate.capability.id === splitIdentity(selected.worker).adapter);
  const refused = adapter === undefined ? 'the selected adapter is unavailable' : filmRefusal(adapter.capability);
  if (refused !== null) throw new Error(`E118 cannot use ${selected.worker}: ${refused}`);
};

/** Own-call chat reads the folder's exact front role, not the legacy preferred model. Seed it before attachment. */
export const e118RouteChoices = async (shared: Pick<Shared, 'config' | 'save'>, cwd: string, selected: Pick<Settings, 'front' | 'effort'>): Promise<void> => {
  const folder = folderKey(cwd, cwd);
  await roleChooser(shared, folder)('front', selected.front);
  await shared.save((config) => ({ efforts: { ...config.efforts, [folder]: selected.effort } }));
};

export const e118WorkerUp = async (): Promise<{ readonly b: Booted; readonly close: () => Promise<void> }> => {
  const selected = settings();
  await isolatedHome();
  let cwd: string | undefined;
  let database: string | undefined;
  let shared: Shared | null = null;
  let b: Booted | null = null;
  let repos: Repos | null = null;
  let socket: Listening | null = null;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= closeInOrder([
    () => socket?.kill(),
    () => repos === null ? b?.stop() : repos.stop(),
    () => shared?.close(),
    async () => { if (cwd !== undefined) await rm(cwd, { recursive: true, force: true }); },
    async () => { if (database !== undefined) await rm(database, { recursive: true, force: true }); },
  ], 'E118 worker cleanup failed');
  try {
    const auth = await detectAuth([], { nativeCodex: selected.nativeCodex });
    await refreshDiscovered({ auth, bus: createBus(), file: catalogPath(), log: (line) => process.stderr.write(`${line}\n`) });
    cwd = await fixtureRepo({ 'README.md': '# Browser timing fixture\n' }, 'fixture');
    database = await mkdtemp(join(tmpdir(), 'e118-worker-'));
    const boot: Omit<BootOptions, 'cwd'> = { db: join(database, 'store.sqlite'), auth, workers: 'cold', preferred: selected.front, nativeCodex: selected.nativeCodex, ownCalls: 'on', supervisor: [], suggest: 'off' };
    const opened = await bootShared({ cwd, ...boot });
    if (!opened.ok) throw new Error(opened.error);
    shared = opened.value;
    await e118RouteChoices(shared, cwd, selected);
    const attached = await attachRepo(shared, { cwd, ...boot });
    if (!attached.ok) throw new Error(attached.error);
    b = attached.value;
    repos = createRepos({ shared, boot, first: b, cwd });
    await selectedRoute(b, selected);
    await isolatedHome();
    socket = await listen({ shared, repos, routes: new Map(), close }, 'e118-worker-', paths.socket);
    process.stdout.write(`  E118 route: front ${selected.front} · worker ${selected.worker} · effort ${selected.effort}\n`);
    return { b, close };
  } catch (cause) {
    try { await close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], 'E118 setup and cleanup failed'); }
    throw cause;
  }
};
