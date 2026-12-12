// Test-only: a harness in memory — store, bus, curator, asker — and every event it emitted (R7: one boot for all tests).
import { fakeDone, fakeWorkerDone } from './completion-fixture.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { createCurator, type Curator } from '../memory/curator.js';
import { openStore, type Store, type TaskPatch, type TaskRow } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';
import { err } from '../core/result.js';
import type { TaskControls } from '../tools/types.js';
import { createAsker, type Asker } from './ask.js';
import { createGate, type Gate } from './gate.js';
import { createLeash, leashPark, type Leashed } from './leash.js';
import { createSemaphore } from '../core/semaphore.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import type { Quota } from './quota.js';
import type { Placement } from './assign.js';
import { createGoals, type Goals, type GoalsOptions } from './goals.js';
import type { Goals as BrowserGoals } from '../browser/goals.js';
import { NO_CLOCK } from '../drive/clock.js';
import { parsePlan, singlePlan, type Plan } from '../core/goal.js';
import { ok } from '../core/result.js';
import { unjailed } from '../workers/jail.js';
import { NO_RULES } from '../workers/fixture.js';
import { compileStanding } from './judge.js';
import type { Arbiter, Recourse } from './arbiter.js';
import { bootFront, type BootOptions, type Booted } from './boot.js';
import type { Result } from '../core/result.js';
import { NO_AUTH, NO_DOORS } from '../evals/scripted.js';

export { NO_DOORS };
import { tempRepo } from '../workers/fixture.js';

/** One request at the gate, its reach inside the worktree — the one spelling the gate's tests share (R7). */
export const toolReq = (tool: string, what: string, input: unknown = {}): PermissionRequest => ({ tool, input, what, blastRadius: 'one file in the worktree', reversible: true });
/** A shell call, inside the worktree, which is where every command a gate test runs. */
export const shellReq = (command: string): PermissionRequest => toolReq('Bash', `run: ${command}`, { command });
export const EVERY_MODE = ['implement', 'investigate', 'review', 'browse', 'run'] as const;
export const EVERY_DIAL = ['manual', 'auto-edits', 'full-auto', 'plan'] as const;

/** What a turn said, whichever way it went — the answer, or the refusal, as one string. Every caller of
 *  `front.run` reads it this way and two had written it out identically (R7). */
export const turnText = (r: Result<{ readonly text: string }, string>): string => (r.ok ? r.value.text : r.error);

/** A front with nothing signed in, on a throwaway repo: the offline front answers, and no vendor is paid for a test.
 *  `dial`: a position the dial was moved to, for a case about shadow — a folder nobody dialled is never in it. */
export const offlineFront = async (o: Pick<BootOptions, 'ownCalls' | 'dial'> = {}): Promise<Booted> => {
  const r = await bootFront({ cwd: await tempRepo(), db: ':memory:', preferred: null, auth: { ...NO_AUTH, codexLogin: false }, ...o });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
import type { PermissionRequest } from '../workers/adapter.js';
import type { Profile } from './modes.js';
import type { Repos } from './repos.js';

export type TestHarness = { readonly store: Store; readonly bus: EventBus; readonly curator: Curator; readonly asker: Asker; readonly seen: readonly Stamped[]; readonly repo: string };

/** A store of its own, for a test that wants the gates over it rather than the whole harness. One owner, or
 *  two test files open a database four lines apart and jscpd is right about it (R7). */
export const freshStore = (path = ':memory:'): Store => {
  const opened = openStore(path);
  if (!opened.ok) throw opened.error;
  return opened.value;
};

/** A finished task on `branch` from `base` in `repo`, filed in `store` with its checkout: what reads a task's change
 *  off its branch — the diff, a hunk taken back — is tested on. */
export const doneTask = (o: { readonly repo: string; readonly base: string }): { readonly repo: string; readonly store: Store; readonly id: string } => {
  const store = freshStore();
  const id = store.addTask('a task', 'implement');
  if (!id.ok) throw id.error;
  const saved = fakeDone(store, id.value, { worktree: o.repo, branch: 'main', base: o.base, repo: o.repo }); if (!saved.ok) throw saved.error;
  return { repo: o.repo, store, id: id.value };
};

/** The briefs filed under one repo key, in order — what the board of that repo would list. Two test files read
 *  the store this way after rows move (`renew.ts`, `repo-reconcile.ts`), so it is written once (R7). */
export const briefsUnder = (store: Store, repo: string): readonly string[] => {
  const rows = forRepo(store, repo).tasks();
  return rows.ok ? rows.value.map((t) => t.brief) : ['unreadable'];
};

/** A bus and everything emitted on it, for a test that drives one function rather than a whole harness. */
/** A fact kept straight into the store, as the curator would keep it: a worker's lives two weeks, a person's never
 *  expires. Its id. */
export const keptFact = (store: Store, text: string, o: { readonly kind: 'decision' | 'project'; readonly source: string; readonly provenance: 'worker' | 'user' }): number => {
  const kept = store.insertMemory({ text, kind: o.kind, source: o.source, provenance: o.provenance, why: 'seen', ...(o.provenance === 'worker' ? { expiresAt: Date.now() + TWO_WEEKS } : {}) });
  if (!kept.ok) throw kept.error;
  return kept.value;
};
const TWO_WEEKS = 1_209_600_000;

/** The attachment a stood daemon gives a folder, or the test fails where it asked. */
export const attachedTo = async (stood: { readonly repos: Pick<Repos, 'attach'> }, at: string): Promise<Booted> => {
  const booted = await stood.repos.attach(at);
  if (!booted.ok) throw new Error(booted.error);
  return booted.value;
};

/** A bus that remembers what it said — and, given a store, keeps each event there as the daemon's bus does (`boot.ts`),
 *  for code that reads its own events back. */
export const recording = (store?: Pick<Store, 'nextSeq'>): { readonly bus: EventBus; readonly seen: readonly Stamped[] } => {
  const bus = createBus(store === undefined ? 0 : (event) => store.nextSeq(event));
  const seen: Stamped[] = [];
  bus.subscribe((e) => seen.push(e));
  return { bus, seen };
};

/** `store` with every task row it lists read through `as`: the rows as a test needs them seen, the store's own unchanged. */
export const tasksSeenAs = <S extends Pick<Store, 'tasks'>>(store: S, as: (row: TaskRow) => TaskRow): S => ({
  ...store,
  tasks: () => { const rows = store.tasks(); return rows.ok ? ok(rows.value.map(as)) : rows; },
});

/** A call that counts how often it is made and answers only when told: an ask is out until `land` (task row 63 — the
 *  model lists and the price list behind the daemon are asked this way). */
export const held = <T>(answer: T): { readonly call: () => Promise<T>; readonly calls: () => number; readonly land: () => void } => {
  let calls = 0;
  let land: () => void = () => undefined;
  const call = (): Promise<T> => {
    calls += 1;
    return new Promise((resolve) => { land = () => { resolve(answer); }; });
  };
  return { call, calls: () => calls, land: () => { land(); } };
};

/** A config read live and saved in place, with every save kept: what a daemon hands a module that moves saved picks. */
export const savedConfig = (over: Partial<Config>): { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void>; readonly saved: readonly Partial<Config>[] } => {
  let config: Config = { ...DEFAULT_CONFIG, ...over };
  const saved: Partial<Config>[] = [];
  return { config: () => config, save: (patch) => { saved.push(patch); config = { ...config, ...patch }; return Promise.resolve(); }, saved };
};

/** What the judge at the gates was asked, per gate (fix 3, `arbiter.ts`). */
export type JudgeAsked = { readonly size: Parameters<Arbiter['size']>[0][]; readonly recourse: Parameters<Arbiter['recourse']>[0][]; readonly depth: Parameters<Arbiter['depth']>[0][] };

/** A judge that answers each gate with one word — or, for a refusal, with a function of what it was asked — and
 *  keeps every ask, so a test can read what the gate showed it. The recourse and review tests both drive it (R7). */
export const judgeSaying = (said: { readonly size?: Awaited<ReturnType<Arbiter['size']>>; readonly depth?: Awaited<ReturnType<Arbiter['depth']>>; readonly recourse?: Recourse | ((ask: Parameters<Arbiter['recourse']>[0]) => Recourse) }): { readonly judge: Arbiter; readonly asked: JudgeAsked } => {
  const asked: JudgeAsked = { size: [], recourse: [], depth: [] };
  const recourse = said.recourse ?? { kind: 'kill', why: 'a test judge' };
  return {
    asked,
    judge: {
      size: (ask) => { asked.size.push(ask); return Promise.resolve(said.size ?? { size: 'large', nothing: '' }); },
      depth: (ask) => { asked.depth.push(ask); return Promise.resolve(said.depth ?? 'session'); },
      recourse: (ask) => { asked.recourse.push(ask); return Promise.resolve(typeof recourse === 'function' ? recourse(ask) : recourse); },
    },
  };
};

/** A harness that answers every card it raises with the same word: what a test or an eval needs when the
 *  question is what happens *after* the answer, not whether one arrives (R7 — three files were writing this). */
export const answering = (h: TestHarness, answer: string): TestHarness => {
  h.bus.subscribe((e) => {
    if (e.type === 'question.asked') h.asker.answer(e.questionId, answer);
  });
  return h;
};

/** A worker's report as JSON, naming the paths it changed: what a test or an eval puts on a task row when what
 *  matters is which files the work touched (R7 — three files were writing this). */
export const reportJson = (paths: readonly string[], summary = 'delivered'): string =>
  JSON.stringify({ kind: 'report', summary, changes: paths.map((path) => ({ path, kind: 'changed', note: '' })), decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] });

/** Resolves once the work a bus emit kicked off has run: what a test waits on after emitting an event whose
 *  subscriber defers, then awaits. Two turns of the loop, not one — a subscriber that schedules and then awaits
 *  needs the second, and a test that passes on the first by luck is a flake waiting for a slower machine. */
const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

export const settled = async (): Promise<void> => {
  await turn();
  await turn();
};

/** The judge's table from a handful of rule texts, ids in the order given: what a test asserting on `rulingOn`
 *  needs, written once (R7). */
export const standingTable = (...rules: readonly string[]): ReturnType<typeof compileStanding> => compileStanding(rules.map((text, id) => ({ id, text })));

/** The ordinary grey-zone call every gate test is written around: one file, inside the worktree, reversible —
 *  allowed on `auto-edits`, a card on `manual`, and the thing a rule has to be able to stop. */
export const WRITE_REQUEST: PermissionRequest = { tool: 'Write', input: { file_path: 'src/config.ts' }, what: 'Write src/config.ts', blastRadius: 'one file in the worktree', reversible: true };

/** The same write past the worktree: a card on every dial (`modes.ts ruleFor`), and so the one card the dial reaching
 *  full-auto never takes (2026-09-16). Two test files drive it, so it is written once (R7). */
export const OUTSIDE_REQUEST: PermissionRequest = { tool: 'Write', input: { file_path: '/etc/hosts' }, what: 'Write /etc/hosts', blastRadius: 'OUTSIDE the worktree: /etc/hosts', reversible: true };

/** A task filed in this store, with whatever the test needs on its row. Two test files were writing the
 *  file-it-and-throw three lines apart, and jscpd is a gate (R7). */
export const filedTask = (h: Pick<TestHarness, 'store'>, brief: string, patch: TaskPatch = {}): string => {
  const filed = h.store.addTask(brief, 'implement');
  if (!filed.ok) throw filed.error;
  const saved = patch.state === 'done' ? fakeDone(h.store, filed.value, patch) : h.store.updateTask(filed.value, patch); if (!saved.ok) throw saved.error;
  return filed.value;
};

/** A standing rule kept in this store, the way the curator keeps one — which is the only way anything keeps
 *  one. Three test files had written the propose-and-throw four lines apart, and jscpd is a gate (R7). */
export const keepRule = (h: Pick<TestHarness, 'store'>, text: string, repo: string): void => {
  const kept = createCurator(h.store, createBus(), repo).propose({ text, kind: 'rule' });
  if (!kept.ok) throw new Error(kept.error);
};

export const bootHarness = (repo = ''): TestHarness => {
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  const { bus, seen } = recording();
  return { store: store.value, bus, curator: createCurator(store.value, bus, repo), asker: createAsker(bus), seen, repo };
};

/** A harness whose bus is written to its store, the way `boot.ts` records it: for what reads the log back. */
export const recordedHarness = (): TestHarness => {
  const h = bootHarness();
  h.bus.subscribe((e) => void h.store.appendEvent(e));
  return h;
};

/** Task controls for a boot without a worker pool: every action says so. */
export const noTasks: TaskControls = {
  start: () => undefined,
  warm: () => undefined,
  plan: () => err('no runner'),
  pin: () => err('no runner'),
  pins: () => ({}),
  roles: () => [],
  review: () => Promise.resolve(err('no runner')),
  reviewMode: () => 'off',
  reviewing: () => false,
  testsMode: () => 'off',
  setTestsMode: () => Promise.resolve(),
  suggestMode: () => 'off', setSuggestMode: () => Promise.resolve(),
  ownCalls: () => false, setOwnCalls: () => Promise.resolve(),
  join: () => err('no goals in this test'), recheck: () => err('no goals in this test'),
  setReviewMode: () => Promise.resolve(),
  adapters: () => [], notHere: () => null,
  switch: () => Promise.resolve(err('no runner')),
  switchOffers: () => [],
  switchWays: () => Promise.resolve([]),
  switchGate: () => Promise.resolve(ok(null)),
  attach: () => err('no runner'),
  detach: () => err('no runner'),
  room: () => Promise.resolve(err('no agents here')),
  done: () => Promise.resolve(err('no agents here')),
  roomLogin: () => Promise.resolve(err('no agents here')),
  roomRace: () => Promise.resolve(err('no agents here')),
  roomSignIn: () => Promise.resolve(''),
  roomSpec: () => Promise.resolve(err('no agents here')),
  turns: () => Promise.resolve(err('no agents here')),
  undo: () => Promise.resolve(err('no agents here')),
  again: () => Promise.resolve(err('no agents here')),
  resume: () => Promise.resolve(err('no runner')),
  tell: () => err('no runner'),
  screen: () => Promise.resolve(err('no screen')),
  frame: () => Promise.resolve(err('no screen')),
  keys: () => err('no screen'),
  resize: () => err('no screen'),
  pause: () => err('no runner'),
  kill: () => err('no runner'), first: () => err('no runner'), hold: () => false,
  effort: () => 'medium',
  setEffort: (e) => Promise.resolve(`effort ${e}`),
  setFast: (word) => Promise.resolve(`fast mode ${word}`),
  profile: () => 'auto-edits',
  capabilities: () => Promise.resolve({ browser: false }), billedStart: () => false,
  setProfile: () => undefined,
  shadow: () => ({ state: 'off', line: '', mayConfirm: false }),
  confirmFullAuto: () => Promise.resolve(err('no runner')),
};

/** One task a goal started: its id and the brief it was given. */
/** `opts`: what the goal started it with — the branch it starts on, and nothing else a goal can pass (no session resume). */
type Started = { readonly taskId: string; readonly line: string; readonly opts?: Parameters<GoalsOptions['start']>[3] };

/** The goal runner, its `plan` taking the list the chat would have given where a test names none. */
type SessionGoals = Omit<Goals, 'plan'> & { readonly plan: (line: string, plan?: Plan, owner?: string) => ReturnType<Goals['plan']> };
export type GoalSession = { readonly h: TestHarness; readonly started: readonly Started[]; readonly goals: SessionGoals };

/** A goal runner over `h` whose goals are filed with `plan` — the pieces the chat's `delegate` lists; `null` lists its
 *  line as one task — and a hand that answers its plan card with `answer`: `null` leaves the card up, which is what a
 *  daemon that died mid-card leaves behind. Two test files were each writing this four lines apart, and jscpd was
 *  right about it (R7). */
export const goalRunnerOn = (h: TestHarness, o: Pick<GoalsOptions, 'worker' | 'running' | 'whenIdle'> & { readonly plan: string | null; readonly answer: string | null; readonly repo?: string; readonly profile?: Profile; readonly reviewing?: (taskId: string) => boolean; readonly tasks?: GoalsOptions['tasks'] }): GoalSession => {
  const started: Started[] = [];
  h.bus.subscribe((e) => {
    if (e.type === 'question.asked' && o.answer !== null) h.asker.answer(e.questionId, o.answer);
  });
  const goals = createGoals({
    ...o, jail: () => unjailed(),
    tasks: o.tasks ?? { kill: () => ok('stopped'), pause: () => ok('pauses at next checkpoint'), resume: () => Promise.resolve(ok('resumes')), hold: () => false },
    store: h.store, bus: h.bus, asker: h.asker,
    start: (taskId, line, _mode, opts) => started.push({ taskId, line, ...(Object.keys(opts ?? {}).length === 0 ? {} : { opts }) }),
    profile: () => o.profile ?? 'auto-edits',
    setProfile: () => undefined,
    repo: o.repo ?? '',
    rules: () => NO_RULES,
    pin: () => ok('no pins in this test'),
    ...(o.reviewing === undefined ? {} : { reviewing: o.reviewing }), ...(o.worker === undefined ? {} : { worker: o.worker }), ...(o.running === undefined ? {} : { running: o.running }), ...(o.whenIdle === undefined ? {} : { whenIdle: o.whenIdle }),
  });
  const listed = o.plan === null ? null : parsePlan(o.plan);
  return { h, started, goals: { ...goals, plan: (line, plan, owner) => goals.plan(line, plan ?? listed ?? singlePlan(line, 'implement'), owner) } };
};

/** The four things that happen to a task the leash counts, written as the gates really emit them: a judge
 *  block that was not done, a decision that went through, a report the verifier refused, and a review that
 *  sent the work back. A test and an eval both walk a task into them, so they are written once (R7). */
export const walls = {
  blocked: (bus: EventBus, taskId: string): void => {
    bus.emit({ type: 'supervisor.decided', taskId, what: 'would have sent API_KEY out of the jail', outcome: 'parked', rule: 'never ask me', lift: 'API_KEY may be read', until: 0, routine: false });
  },
  through: (bus: EventBus, taskId: string): void => {
    bus.emit({ type: 'supervisor.decided', taskId, what: 'wrote src/a.ts', outcome: 'allowed', rule: 'never ask me', lift: '', until: 0, routine: true });
  },
  refused: (bus: EventBus, taskId: string): void => {
    bus.emit({ type: 'task.verified', taskId, passed: false, checks: [{ name: 'test', ok: false, evidence: '1 failing', rule: '' }] });
  },
  sentBack: (bus: EventBus, taskId: string): void => {
    bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '9', adapter: 'x', blockers: 1, blocking: 1, fixTaskId: '', findings: [] });
  },
  /** The leash taking the task off its work, as the daemon says it — the only park a goal counts (B5). */
  parked: (bus: EventBus, taskId: string): void => {
    leashPark(bus, { repo: '', taskId, why: 'judge blocks in a row: it is fighting a rule, not writing code' });
  },
} as const;

/** A worker coming up on a task, as the runner says it: a `/resume` of it, or a task queued for a slot getting one.
 *  A goal test, a leash test and the awake hold's test all start tasks this way, so it is written once (R7). */
export const workerStarted = (bus: EventBus, taskId: string): void => {
  bus.emit({ type: 'task.started', taskId, workerId: 'w1', adapter: 'x', cwd: '/', rulesHash: '', cardHash: '', reason: '', light: false });
};

/** What a worker does when it is done, as the runner does it: the row first, then the event (E11 ordering). A goal
 *  test and a leash test both finish tasks this way, so it is written once (R7). */
export const reportDone = (h: TestHarness, taskId: string): void => {
  const saved = fakeWorkerDone(h.store, taskId, h.bus); if (!saved.ok) throw saved.error;
};

/** Every event one walk emitted, for a reader that wants the tail rather than the bus. */
export const tailOf = (walk: (bus: EventBus) => void): readonly Stamped[] => {
  const { bus, seen } = recording();
  walk(bus);
  return seen;
};

/** No vendor has shut a window: what a gate test hands in when the quota is not what it is about. */
export const NO_QUOTA: Quota = { load: () => 0, reason: () => '', backoff: () => ({ ms: 0, line: '' }), refused: () => false, view: () => ({}) };

/** A task that could only run on a key: the work the day's dollars hold (S115). */
const ON_A_KEY: readonly Placement[] = [{ adapter: 'raw-openai', model: null, billed: true }];

/** The real spawn gate over a store whose ledger has already spent `usd` today, against a day's ceiling of
 *  `dayUsd`. The harness's bus is persisted the way `boot.ts` persists it, so the digest reads the same log a
 *  daemon would (R7 — a test and an eval were each building this). `placed` is where the task could run: on a key,
 *  unless a test says otherwise. */
export const gateOverLedger = (h: TestHarness, o: { readonly usd: number; readonly dayUsd: number; readonly placed?: readonly Placement[] }): Gate => {
  h.bus.subscribe((e) => void h.store.appendEvent(e));
  h.store.addUsage({ taskId: null, workerId: 'raw-openai-1', path: 'worker', role: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: o.usd });
  return createGate({
    store: h.store, bus: h.bus,
    slots: createSemaphore({ all: () => DEFAULT_LIMITS.workers, here: () => DEFAULT_LIMITS.here }),
    quota: NO_QUOTA, doors: NO_DOORS,
    repo: h.repo,
    limits: () => ({ ...DEFAULT_LIMITS, dayUsd: o.dayUsd }),
    holds: () => DEFAULT_LIMITS.workers,
    assign: { rank: () => o.placed ?? ON_A_KEY },
  });
};

/** A leash over a bus of its own, and every park it asked for: a test and an eval both read it this way. */
export const leashRecording = (): { readonly bus: EventBus; readonly parks: readonly Leashed[]; readonly stop: () => void } => {
  const { bus } = recording();
  const parks: Leashed[] = [];
  const leash = createLeash({
    bus,
    park: (l) => {
      parks.push(l);
      return true;
    },
  });
  return { bus, parks, stop: leash.stop };
};

/** A daemon that has already spent `usd` today with a busy hour of ordinary decisions in front of it, and the
 *  spawn gate that will hold the next task. The hour is the point: without it a hoisted spend would be the
 *  first line whether or not anything hoisted it. */
export const busyDayOverLedger = (h: TestHarness, o: { readonly usd: number; readonly dayUsd: number; readonly decisions: number }): Gate => {
  const gate = gateOverLedger(h, { usd: o.usd, dayUsd: o.dayUsd });
  for (let i = 0; i < o.decisions; i += 1) h.bus.emit({ type: 'supervisor.decided', taskId: '9', what: 'pushed to origin', outcome: 'allowed', rule: 'never ask me', lift: '', until: 0, routine: false });
  return gate;
};

/** The state the one goal in this harness is in. */
export const goalStateIn = (h: TestHarness): string => {
  const goals = h.store.goals();
  return goals.ok ? (goals.value[0]?.state ?? '') : '';
};

/** What the first goal's row says. */
export const goalSummaryIn = (h: TestHarness): string => {
  const goals = h.store.goals();
  return goals.ok ? (goals.value[0]?.summary ?? '') : '';
};

/** The `how` of every `repo.initialised` the bus carries from here on, in order (T32): what a test reads to know
 *  whether a folder's birth was said, and whether it was the card's or found by hand. */
export const births = (bus: EventBus): readonly string[] => {
  const heard: string[] = [];
  bus.subscribe((e) => {
    if (e.type === 'repo.initialised') heard.push(e.how);
  });
  return heard;
};

/** Browser goals that answer every `do` with these findings and keep each goal as `goal @ url` (browse-run, page-look). */
export const goalsSaying = (calls: string[], findings: readonly { readonly check: string; readonly ok: boolean; readonly why?: string }[]): BrowserGoals => ({
  do: (goal, url) => {
    calls.push(`${goal} @ ${url ?? '-'}`);
    return Promise.resolve(ok({ done: findings.every((f) => f.ok), line: 'done', findings, cost: { usd: 0, turns: 2 }, thoughtMs: 1, ...NO_CLOCK, why: '' }));
  },
  check: () => Promise.resolve(err('unused')),
  read: () => Promise.resolve(err('unused')),
});
