// The eval kit (R7): what every scripted or real-worker eval needs, imported once. Adapters are one script,
// observation is one call, a judge runs once per case.
import { readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { emptyWatched } from '../ui/screens/live-worker.js';
import { emptyCockpit } from '../ui/cockpit-tree.js';
import type { Stamped } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Handler } from '../harness/handlers.js';
import type { Client } from '../ui/client.js';
import { CLOCK_SAID, clockSaid, NO_CLOCK, type Clock } from '../drive/clock.js';
import type { Outcome } from '../drive/drive.js';
import { emptyEditor } from '../ui/editor.js';
import { NO_KEYS, type KeyContext } from '../ui/keymap.js';
import { attachRepo, type Booted, type BootOptions, type Shared } from '../harness/boot.js';
import { createOffer } from '../harness/offer-init.js';
import { nobodyAskedFor } from '../harness/never.js';
import { folderState } from '../core/repo.js';
import { homedir } from 'node:os';
import type { EventBus } from '../core/events.js';
import { createBus } from '../core/events.js';
import type { Jail, Net } from '../workers/jail.js';
import { createEgress, onList, type Egress } from '../workers/egress.js';
import { loginMasksReady } from '../workers/index.js';
import { egressFor, throughEgress } from '../workers/pool-room.js';
import type { Quota } from '../harness/quota.js';
import type { TaskRow, UsageRow } from '../memory/store.js';
import { denialOf, NO_CONTROLS, type Capability, type PermissionRequest, type SpawnOptions, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { allPass, bootScripted, mustBoot, NO_AUTH, reportEvent, reportWith, scriptedWorker, SCRIPTED, SCRIPTED_MACHINE, bootScriptedMany, type AsTester } from './scripted.js';
import { fakeDone } from '../harness/completion-fixture.js';

export { allPass, atLeast, orNoAdapters, askedOf, bootOnLadder, bootPlanned, bootScripted, bootScriptedMany, checkpointEvent, GOAL_MET, mustBoot, NO_AUTH, playGoal, readIn, reportEvent, reportWith, runOne } from './scripted.js';
export { OK_COLUMN, parseJsonl, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from './runner.js';
/** The statistic every clock gate is defined in (R1, R7, 1.46): one owner, `core/stats.ts`, reached the way an
 *  eval reaches everything else. Four evals had grown their own inline median before this. */
export { summarize } from '../core/stats.js';
/** Every key flag off: the base for a synthetic keypress in the key-map evals. One declaration, in the keymap
 *  that owns the shape (R7). */
export { NO_KEYS } from '../ui/keymap.js';
import { sampleOf as sample, write as say, type Sample as OneSample } from './runner.js';
import { ratio, type Group, type Sample } from './runner.js';
import { write } from './runner.js';
export type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';

import { TESTER_OPENING } from '../harness/tester.js';

type Script = (o: SpawnOptions) => (input: string) => AsyncGenerator<WorkerEvent>;

/** A scripted adapter from one script; the script sees the spawn options (cwd, permission gate) and each input. */
export const adapterOf = (script: Script, capability: Capability = SCRIPTED, asTester: AsTester = 'skips', commitReports = true): WorkerAdapter => ({ capability, spawn: (o) => ({ ...scriptedWorker(o, script(o), asTester, commitReports), capability }) });

/** A context past its ceiling in a small window: the watch alerts mid-leg, and the leg after a checkpoint it comes with rotates. */
export const CROWDED: WorkerEvent = { type: 'usage', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 900, costUsd: 0, window: 1000, model: null };

export const toolEvent = (name: string, input: unknown = {}): WorkerEvent => ({ type: 'tool', id: '', name, input, parent: null });

/** A scripted worker whose **tester leg answers differently from its builder's** — the shape an eval about the
 *  tests-first leg needs, and the one two of them were writing out identically (R7: E88's models-and-files run,
 *  E140's two bills). `asTester` is `writes` by definition here: a worker that skipped a tester's brief would
 *  leave the eval measuring a task with one leg. */
export const legAdapter = (leg: (o: SpawnOptions, on: { readonly tester: boolean; readonly input: string }) => AsyncGenerator<WorkerEvent>, capability: Capability = SCRIPTED): WorkerAdapter =>
  adapterOf((o) => (input: string) => leg(o, { tester: input.startsWith(TESTER_OPENING), input }), capability, 'writes');

/** A scripted adapter that does one thing with each brief and reports it (E27, E29, E100; R7). */
export const oneActAdapter = (act: (o: SpawnOptions, input: string) => WorkerEvent, capability: Capability = SCRIPTED, asTester: AsTester = 'skips'): WorkerAdapter =>
  adapterOf(
    (o) =>
      async function* send(input: string): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(act(o, input));
      },
    capability,
    asTester,
  );

/** The eval's one egress proxy, made at its first ask. */
let proxy: Egress | null = null;
const PROXY_POLL_MS = 20;

/** A worker an eval spawns itself, its web traffic sent as the daemon's pool sends it (keyless rooms, task row 26):
 *  through the jail's egress proxy — the listed hosts let through, every other refused — with the login doors in front
 *  of their hosts, so a Codex worker runs on the masked login here too, never a copy of yours. What its jail is given
 *  (`net`, `proxy`) and what its spawn is told (`spawn`). */
export const viaEgress = async (net: Net, workerId: string): Promise<{ readonly net: Net; readonly proxy: number; readonly spawn: Pick<SpawnOptions, 'egress'> }> => {
  await loginMasksReady();
  proxy ??= createEgress((ask) => Promise.resolve(onList(ask.host)));
  while (proxy.port() === 0) await new Promise((resolve) => setTimeout(resolve, PROXY_POLL_MS));
  const through = throughEgress(proxy, net);
  return { net: through, proxy: proxy.port(), spawn: egressFor(proxy, through, workerId) };
};

/** The half of a spawn every vendor eval writes the same way (R7): the bus, the two channels a worker answers
 *  through, no never-rules, and the dial. Allowing is the default because most of these evals are about
 *  something else; one that is *about* the card overrides `onPermission` after the spread. */
export const spawnBase = (o: { readonly bus?: EventBus; readonly jail: Jail; readonly vendorHome: string | null }): Pick<SpawnOptions, 'bus' | 'onPermission' | 'onAsk' | 'forbid' | 'jail' | 'vendorHome' | 'port' | 'profile'> => ({
  bus: o.bus ?? createBus(),
  onPermission: () => Promise.resolve('allow'),
  onAsk: () => Promise.resolve(''),
  forbid: () => null,
  jail: o.jail,
  vendorHome: o.vendorHome,
  // No eval's worker serves anything: 0 is the kernel's "any", which is what a spawn with no port would mean.
  port: 0,
  profile: 'auto-edits',
});

/** Asks the gate before each step, as a real worker's tool loop would; runs a step only when allowed. */
export const askingAdapter = (steps: readonly PermissionRequest[], ran: string[]): WorkerAdapter =>
  adapterOf((o) =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      const done: string[] = [];
      for (const step of steps) {
        const decision = await o.onPermission(step);
        // Every refusal, whatever its shape: a rule's words are as final as a developer's `deny` (2026-09-03).
        if (denialOf(decision) !== null) continue;
        ran.push(step.what);
        done.push(step.what);
        yield toolEvent(step.tool, step.input);
      }
      yield reportEvent(`did ${done.join(', ')}`);
    });

/** Two named adapters an eval can tell apart on a row: one on a plan login, one on an API key. */
/** A quota no vendor has refused: what a ranking test and an eval both stand on when the vendors' windows are
 *  not what is being measured. One declaration, because two copies of it is a clone jscpd counts (R7). */
export const quotaStub = (over: Partial<Quota> = {}): Quota => ({ load: () => 0, reason: () => 'unused in the window', backoff: () => ({ ms: 0, line: '' }), refused: () => false, view: () => ({}), ...over });

export const capabilityNamed = (id: Capability['id'], quota: Capability['quota'], models: readonly string[] = []): Capability => ({ id, controls: NO_CONTROLS, window: 200_000, toolReliability: 'high', structuredOutput: true, cacheSemantics: 'automatic', rulesFile: 'AGENTS.md', quota, bootMs: 0, network: 'daemon', screen: 'stream', attach: false, models });

/** One more repo on the same daemon: its own board, pool and worktrees, the same store underneath (A8). */
export const attachTo = async (shared: Shared, cwd: string, adapters: readonly WorkerAdapter[]): Promise<Booted> => {
  const booted = await attachRepo(shared, { cwd, db: ':memory:', workers: 'cold', adapters: [...adapters], preferred: null, auth: NO_AUTH, sweeper: SCRIPTED_MACHINE, supervisor: [] });
  if (!booted.ok) throw new Error(booted.error);
  return booted.value;
};

/** Resolves once nothing is running any more: the board settles before an eval reads it. */
/** Nothing in flight, and nothing said for `settleMs`. Two things it has to get right, and got wrong until
 *  2026-09-11 (E5): tasks are counted **by id**, because a counter went negative on every eval that starts a
 *  task through the runner instead of the front (`runOne` emits no `task.created`) and negative meant "quiet"
 *  from then on; and every event restarts the window, because the first quiet *moment* armed a timer nothing
 *  could disarm. E27 read the board while its fix task was still verifying and called the loop broken — which
 *  of three runs it did came down to whether a checkout, a worker and the repo's own checks fitted inside
 *  300 ms. `task.started` counts too: a task the runner was handed directly is still a task in flight. */
export const untilQuiet = (bus: EventBus, settleMs: number, ready: () => boolean = () => true): Promise<void> =>
  new Promise<void>((resolve) => {
    const live = new Set<string>();
    let settling: ReturnType<typeof setTimeout> | null = null;
    bus.subscribe((e) => {
      if (e.type === 'task.created' || e.type === 'task.started') live.add(e.taskId);
      if (e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused') live.delete(e.taskId);
      if (settling !== null) clearTimeout(settling);
      settling = live.size === 0 && ready() ? setTimeout(resolve, settleMs) : null;
    });
  });

/** **The daemon as a client, one call deep** (R7): the TUI's own `Client`, with the socket taken out, so a gate
 *  can drive `opened-wire`, `attach.ts` or a screen against the real handlers. E136 and E137 were each writing
 *  it out. Nothing is streamed — a case that needs events reads the transcript. */
export const clientOn = (handlers: ReadonlyMap<string, Handler>): Client => ({
  call: (method, params) => handlers.get(method)?.(params) ?? Promise.resolve(err(`unknown method: ${method}`)),
  attach: () => undefined,
  onEvent: () => () => undefined,
  close: () => undefined,
});

/** How many rows this boot still calls `running`: what a restart gate waits for before it abandons a daemon,
 *  and what it counts as lost afterwards (E58, E137). */
export const runningRows = (b: Booted): number => {
  const rows = b.store.tasks();
  return rows.ok ? rows.value.filter((r) => r.state === 'running').length : 0;
};

/** A scripted boot on a store file, review off: what an eval that restarts a daemon needs twice. `more` is the
 *  planner, the supervisor rungs, the machine's load and the dial a case names, where it names them. */
export const bootOn = async (repo: string, db: string, adapters: readonly WorkerAdapter[], more: Pick<BootOptions, 'planner' | 'supervisor' | 'load' | 'dial'> = {}): Promise<Booted> => {
  const b = await mustBoot({ cwd: repo, db, workers: 'cold', adapters, preferred: null, auth: NO_AUTH, ...more });
  await b.tasks.setReviewMode('off');
  return b;
};

/** A worker that takes a while: long enough to be stopped or restarted mid-leg, short enough for an eval. */
export const slowWorker = (legMs: number, summary = 'done after a while'): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Read', { file_path: 'a.txt' });
        await new Promise((resolve) => {
          setTimeout(resolve, legMs);
        });
        yield reportEvent(summary);
      },
  );

/** A worker that does nothing but report: what an eval uses when the worker is not its subject. */
/** A worker that does one thing and reports. Two evals were writing the same four-line `scriptedWorker` shell
 *  around a single step, and jscpd is a gate (R7). `step` is what it does before it reports; whatever it yields
 *  is yielded on. */
export const oneStepWorker = (step: (o: SpawnOptions) => AsyncGenerator<WorkerEvent>): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (o) =>
    scriptedWorker(o, async function* send(): AsyncGenerator<WorkerEvent> {
      yield* step(o);
      yield reportEvent('done');
    }),
});

export const quietWorker = (): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(reportWith('did the piece it was given', []));
      },
  );

/** A list of named checks, reported the same way everywhere: the failures by name, then the count. */
export const reportChecks = (subject: string, checks: readonly (readonly [string, boolean])[]): { readonly ok: boolean; readonly passed: number } => {
  const failed = checks.filter(([, passed]) => !passed);
  for (const [name] of failed) write(`  BAD ${name}`);
  const ok = failed.length === 0;
  write(`  ${subject} ${ok ? 'ok ' : 'BAD'} ${String(checks.length - failed.length)}/${String(checks.length)}`);
  return { ok, passed: checks.length - failed.length };
};

/** A keypress in the client, as the key evals need it: an empty screen, nothing selected, no popup. Callers
 *  override what their case is about (R7 — four evals were each building this). */
export const keyContext = (over: Partial<KeyContext> = {}): KeyContext => ({
  input: '',
  key: NO_KEYS,
  ui: { welcome: null, tour: null, focus: 'input', dragging: null, grip: null, callFolds: {}, selecting: null, selection: null, timeline: null, motion: true, details: false, diffFolds: {}, repoAt: null, adding: false, tabs: [], pane: 'live', panes: { live: 0, owned: 0, rail: 0, repos: 0 }, answering: null, scroll: 0, hover: null, detail: false, selected: null, boardAt: null, tabBefore: null, attached: null, menuIndex: 0, profile: 'auto-edits', shadow: { state: 'off', line: '', mayConfirm: false }, picking: false, lastCtrlC: 0, ctrlCTurn: null, lastCtrlD: 0, lastEsc: 0, focused: true, mouse: true, deck: false, dial: false, screen: null, surface: null, prefix: false, diffPin: 'auto', newTask: null, browse: null, modalScroll: 0, cardHidden: null, cockpitAt: { width: 26, repos: 0, workers: 0, dock: 0, diff: null }, cockpit: emptyCockpit, settings: null, marks: 'dots', rowMenu: null, search: null, files: null, repoIndex: 0, replay: null, pick: -1, pickFor: 0, choice: 0 },
  focus: 'input',
  editor: emptyEditor(),
  popup: null,
  question: null, login: null,
  busy: false,
  attachedScreen: false,
  terminals: [],
  cards: 0,
  columns: 160,
  screenRows: 40, dock: 0, panes: {}, watched: emptyWatched, chips: [],
  rows: [],
  adapters: [],
  now: 0,
  searching: false,
  queued: 0,
  fronts: null,
  files: [],
  ...over,
});

export type Observed = { readonly b: Booted; readonly seen: readonly Stamped[] };

/** Boot on a throwaway repo (or `cwd`) with several adapters and record every event the bus emits. Rotation,
 *  assignment and review all need somewhere to rotate *to*: with one adapter they pass without doing anything.
 *  `more.ownCalls`: `off` where a case measures the old way (own calls are on by default since 2026-11-16). */
export const observeMany = async (adapters: readonly WorkerAdapter[], cwd?: string, more: Pick<BootOptions, 'ownCalls'> = {}): Promise<Observed> => observed(await bootScriptedMany(adapters, cwd, more));

/** A boot with every event the bus emits from here on recorded — one owner for the scripted boots and the real
 *  one (E92), so the record is kept one way. */
export const observed = (b: Booted): Observed => {
  const seen: Stamped[] = [];
  b.bus.subscribe((e: Stamped) => {
    seen.push(e);
  });
  return { b, seen };
};

/** **One finished task waiting on its own branch**, which is the state the whole results loop is about: the row
 *  `done`, the branch named, and the work already committed there by whatever the caller did to the repo. E134
 *  (who may merge) and E142 (what a merge that did not happen says) both stand on it, and jscpd is a gate (R7).
 *
 *  No `repo` in the patch: the store is this repo's view and stamped the row itself — writing one back over it
 *  takes the row out of every listing the front reads, which is how an early run of E134 read "no task #1". */
export const readyToMerge = (b: Pick<Booted, 'store'>, o: { readonly id: string; readonly branch: string; readonly summary: string }): void => {
  const filed = b.store.ensureTask(o.id, 'add the thing', 'implement');
  if (!filed.ok) throw filed.error;
  const saved = fakeDone(b.store, o.id, { branch: o.branch, summary: o.summary });
  if (!saved.ok) throw saved.error;
};

/** How long a drive waits for the daemon to go quiet after the last event it cares about. */
const SETTLED_MS = 300;

/** **One task, filed and run to its end on a scripted boot**, with every event the bus carried of it. E141 and
 *  E143 each wrote these five lines around their own drive, and jscpd is a gate (R7): the shape is one shape —
 *  a boot that records, a task filed and started, and a wait for the daemon to settle once the row has stopped.
 *  A gate that reads a task which is *meant* to still be running hands its own `done`. */
export const ranOne = async (adapter: WorkerAdapter, repo: string, line: string, o: { readonly id?: string; readonly done?: (b: Booted, id: string) => boolean } = {}): Promise<Observed & { readonly id: string }> => {
  const { b, seen } = observed(await bootScripted(adapter, repo));
  const id = o.id ?? '1';
  b.store.ensureTask(id, line, 'implement');
  b.tasks.start(id, line, 'implement');
  const stopped = o.done ?? ((booted: Booted, task: string): boolean => ['done', 'failed'].includes(rowOf(booted, task)?.state ?? ''));
  await untilQuiet(b.bus, SETTLED_MS, () => stopped(b, id));
  return { b, seen, id };
};

/** The same, with the one adapter a scripted eval usually needs. */
export const observe = (adapter: WorkerAdapter, cwd?: string): Promise<Observed> => observeMany([adapter], cwd);

/** Real adapters (whatever is logged in), cold pool, on the given repo; the store defaults to memory. `more.tests`: the
 *  boot's `/tests` word where the eval's own `on` (`scripted.ts mustBoot`) is not the one it measures. */
export const bootReal = async (cwd: string, db = ':memory:', more: Pick<BootOptions, 'nativeCodex' | 'tests'> = {}): Promise<Booted> => {
  const b = await mustBoot({ cwd, db, workers: 'cold', preferred: null, ...more });
  await bareMadeRepo(b, cwd);
  if (!b.runner) throw new Error('no worker available: log into a worker CLI first');
  return b;
};

/** **A folder that is no repo yet is made one, as a line filed there on full-auto makes it** (`offer-init.ts`: no card
 *  where nobody is asked, and its refusals of home, system and synced folders stand). A bare folder has no workers until
 *  it is a repo, and the bank's plain-folder cases read that as "no worker available" (2026-12-05). */
export const bareMadeRepo = async (b: Booted, cwd: string): Promise<void> => {
  if (b.repo !== '') return;
  const raised = await createOffer({ asker: b.asker, bus: b.bus, home: homedir(), stateOf: folderState })(cwd, nobodyAskedFor(b.store, '', 'full-auto'));
  const made = raised.ok ? await raised.value.settled : raised;
  if (!made.ok) throw new Error(`${cwd} is not a git repo, and Briefy could not make it one: ${made.error}`);
  const grown = await b.grow({ again: true });
  if (!grown.ok) throw new Error(`${cwd} was made a repo, but its workers did not start: ${grown.error}`);
};

/** Every ledger row a task wrote, none when the store could not say (E17, E162). */
export const ledgerOf = (b: Booted, taskId: string): readonly UsageRow[] => {
  const ledger = b.store.usage({ taskId });
  return ledger.ok ? ledger.value : [];
};

/** A goal's state on the board, '' when there is no such goal. */
export const goalStateOf = (b: Booted, goalId: string): string => {
  const goals = b.store.goals();
  return (goals.ok ? goals.value.find((g) => g.id === goalId)?.state : '') ?? '';
};

/** An event wait can name its deadline and the failure that makes its expected event impossible. */
export const untilEvent = (b: Pick<Booted, 'bus'>, match: (e: Stamped) => boolean, o: { readonly ms?: number; readonly failed?: (e: Stamped) => string | null } = {}): Promise<void> =>
  new Promise((resolve, reject) => {
    if (o.ms !== undefined && (!Number.isFinite(o.ms) || o.ms <= 0)) { reject(new Error('event wait budget must be positive finite milliseconds')); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (error: string | null): void => {
      off();
      clearTimeout(timer);
      if (error === null) resolve(); else reject(new Error(error));
    };
    const off = b.bus.subscribe((e) => {
      if (match(e)) end(null);
      else { const failure = o.failed?.(e); if (failure !== undefined && failure !== null) end(failure); }
    });
    if (o.ms !== undefined) timer = setTimeout(() => { end(`timed out waiting for eval event after ${String(o.ms)} ms`); }, o.ms);
  });

/** One task's row as the store holds it, or null — the three lines every eval that reads a finished task was
 *  writing for itself (R7, and jscpd is a gate). */
export const rowOf = (b: Booted, taskId: string): TaskRow | null => {
  const row = b.store.task(taskId);
  return row.ok ? row.value : null;
};

export const taskState = (b: Booted, taskId: string): string => rowOf(b, taskId)?.state ?? '?';

/** What a case saw, and what it made of it: the pair every gate below writes out under the case's name. */
export type Saw = { readonly saw: string; readonly checks: readonly (readonly [string, boolean])[] };

/** **One case's reading**: what it saw, written out under its name, and the checks it made of it. A case whose
 *  subject is what a screen says has to print the screen beside its verdict or the number means nothing, and
 *  three evals were writing the same two lines for it (R7, and jscpd is a gate). */
export const reading = (label: string, saw: string, list: readonly (readonly [string, boolean])[]): Checks & { readonly ok: boolean } => {
  write(`  ${label}:\n${saw.split('\n').map((l) => `    ${l}`).join('\n')}`);
  return held(list);
};

/** One case on a boot of its own — the boot, what it saw written out under its name, and the boot stopped after
 *  it. E136 and E138 were writing the same five lines around their own `drive`, and jscpd is a gate (R7). */
export const droveOn = async <D extends { readonly b: Booted }>(label: string, drive: () => Promise<D>, run: (d: D) => Promise<Saw> | Saw): Promise<Checks & { readonly ok: boolean }> => {
  const d = await drive();
  const { saw, checks } = await run(d);
  const read = reading(label, saw, checks);
  await d.b.stop();
  return read;
};

/** One case at a time: scripted workers share module state, and real ones share the machine (`core/series.ts`). */
export { inSeries as sequential } from '../core/series.js';

export const countOf = (seen: readonly Stamped[], pick: (e: Stamped) => boolean): number => seen.filter(pick).length;

/** The answers written out beside their lines, under `evals/results`, for the part no number can judge — whether
 *  a reply reads as well as a vendor CLI's, whether a card names the right choice (E37, E108; R7). */
export const keepForReading = async (path: string, lines: readonly string[]): Promise<void> => {
  await mkdir('evals/results', { recursive: true });
  await writeFile(path, lines.join('\n'));
};

/** What the daemon said about the paired browser (T3), as short words in order — `connected:12`, `refused:2` —
 *  which is how the link's test and E96 both read the bus (R7). */
export const browserSaid = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'browser.changed' ? [`${e.state}:${String(e.tabs)}`] : []));



/** The sum of every sample's checks and passes, as the ratio a table column prints (E59, E61). */
export const checksRatio = (samples: readonly Sample<{ readonly checks: number; readonly passed: number }>[]): string =>
  ratio(samples.reduce((n, s) => n + s.metrics.passed, 0), samples.reduce((n, s) => n + s.metrics.checks, 0));

/** What a gate that is a **list of checks** measures: how many it made, and how many held — and, for a case that
 *  drove a goal, the goal's clock (T49), kept beside them in the results. */
export type Checks = { readonly checks: number; readonly passed: number } & Partial<Clock>;

/** A list of checks, each a sentence and whether it held. The ones that did not are said out loud, and what
 *  comes back is the count the sample and the table both need. Written once (R7). */
export const held = (list: readonly (readonly [string, boolean])[], clock?: Clock): Checks & { readonly ok: boolean } => {
  for (const [line, ok] of list) if (!ok) write(`  BAD ${line}`);
  const passed = list.filter(([, ok]) => ok).length;
  return { checks: list.length, passed, ...clock, ok: passed === list.length };
};

/** Named cases run in order, each said as a line and sampled, rolled up into the one group an eval of checks
 *  returns — the shape E95 and E96 share (R7). */
export const caseGroup = async (evalId: string, candidate: string, cases: readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }> | (Checks & { readonly ok: boolean })])[]): Promise<Group<Checks>> => {
  const samples: Sample<Checks>[] = [];
  for (const [id, run] of cases) {
    const r = await run();
    write(`  ${r.ok ? 'ok ' : 'BAD'} ${id} · ${String(r.passed)}/${String(r.checks)}`);
    const { ok, ...metrics } = r;
    samples.push(sample({ evalId, candidate, caseId: id, ok, metrics }));
  }
  return allPass(candidate, samples, { checks: checksRatio(samples) });
};

/** A claim an eval makes about a pure function: what it asserts, whether it holds, and what it saw. */
export type Claim = { readonly id: string; readonly what: string; readonly ok: () => boolean; readonly detail: () => string };

/** Some gates are a table of claims rather than a run over fixtures — the mode fork, the role precedence. The
 *  shape is always the same: evaluate, say what was seen, one sample each. Written once (R7). */
export const claimed = <M>(evalId: string, candidate: string, list: readonly Claim[], metrics: (ok: boolean) => M): readonly OneSample<M>[] =>
  list.map((c) => {
    const ok = c.ok();
    say(`  ${ok ? 'ok ' : 'BAD'} ${c.what} → ${c.detail()}`);
    return sample({ evalId, candidate, caseId: c.id, ok, metrics: metrics(ok) });
  });

/** What every goal eval reads a scripted driver with (E98, E99; R7): every check held, a ref read off the tree
 *  the planner's prompt carries, an outcome out of a result — the error as the line and the why — and the
 *  validator's one word. */
export const all = (xs: readonly boolean[]): boolean => xs.every((x) => x);
export const refIn = (prompt: string, re: RegExp): string => re.exec(prompt)?.[1] ?? 'e0';
export const asOutcome = (r: Result<Outcome, string>): Outcome => (r.ok ? r.value : { done: false, line: r.error, findings: [], cost: { usd: 0, turns: 0 }, thoughtMs: 0, ...NO_CLOCK, why: r.error });
/** The clock a goal's outcome carries (T49), as a sample's metrics: what `evals/results/*.jsonl` keeps of it. */
export const clockOf = (o: Outcome): Clock => ({ modelMs: o.modelMs, handsMs: o.handsMs, calls: o.calls });
const STEPS_SAID = / · (\d+) steps? · /u;
/** The clock on a goal (T49), as one check: a done line carries `6.2 s (model 4.1 · browser 2.1) · 38 calls`, the
 *  wire was crossed when a step ran, and on every outcome the model's and the hands' milliseconds fit inside the
 *  goal's own. */
export const clockHeld = (outcomes: readonly Outcome[]): readonly [string, boolean] => {
  const fits = outcomes.every((o) => o.modelMs + o.handsMs <= o.thoughtMs);
  const said = outcomes.filter((o) => o.done).every((o) => CLOCK_SAID.test(o.line) && (Number(STEPS_SAID.exec(o.line)?.[1] ?? 0) === 0 || o.calls >= 1));
  return [`the clock on the line (T49): ${outcomes.map((o) => clockSaid(o.thoughtMs, o)).join(' | ')}`, fits && said];
};
export const PASS: Result<string, string> = ok('{"pass": true, "reason": "the screen shows it"}');

/** **The files a run made in a folder**, by path from it, that `named` matches: git's own store left out. A case that
 *  may be done here or handed on is judged by what is on disk (the owner, 2026-11-30: a film made in the person's folder
 *  passes as a task does). */
export const madeIn = (dir: string, named: RegExp): readonly string[] => {
  const listed = attempt(() => readdirSync(dir, { recursive: true, encoding: 'utf8' }));
  return (listed.ok ? listed.value : []).filter((path) => path.split(/[\\/]/u)[0] !== '.git' && named.test(path));
};
