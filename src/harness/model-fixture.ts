// A model a front test can read (task row 52, task row 62): the one candidate a machine has, writing down what each
// turn sent it. A test mocks `providers/index.js` `candidates` with `onlyModel`, so the front opens on this model and
// nothing a test does reaches a vendor.
import type { Candidate } from '../providers/index.js';
import { offlineCandidate } from '../providers/offline.js';
import { EMPTY_USAGE, lastUserContent, type Provider, type Reading } from '../providers/types.js';
import { vi, type Mock } from 'vitest';
import { err, ok } from '../core/result.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { createSemaphore } from '../core/semaphore.js';
import { emptyReport } from '../workers/report.js';
import type { Leased, Pool } from '../workers/pool.js';
import type { Booted } from './boot.js';
import type { TestHarness } from './fixture.js';
import { NO_DOORS, NO_QUOTA } from './fixture.js';
import { createTaskRunner, type TaskRunner, type TaskRunnerOptions } from './tasks.js';
import { answerInWorker, type WorkerAnswer } from './worker-answer.js';
import * as credit from './credit.js';
import * as results from './results.js';
import * as verify from './verify.js';
import * as completions from './task-completion.js';
import { capabilityNamed } from '../evals/kit.js';
import { unjailed } from '../workers/jail.js';
import type { WorkerEvent } from '../workers/adapter.js';
import * as workerBoot from '../workers/index.js';
import * as workerEnv from '../workers/env.js';
import * as providers from '../providers/index.js';
import * as daemon from '../workers/daemon-git.js';

/** Scripted boots use an offline front and neither key-forwarding listeners nor the host's busy ports. */
export const withoutHostDoors = (): void => {
  vi.spyOn(workerBoot, 'loginMasksReady').mockResolvedValue();
  vi.spyOn(workerEnv, 'lookDoors').mockReturnValue(null);
  vi.spyOn(providers, 'candidates').mockReturnValue([]);
};

/** A synthetic checkout supplies the same stable revision around its scripted checks. */
export const fakeCompletionTree = (scope?: { readonly cwd: '/stand-in' }): void => {
  const length = 40;
  const revision = { head: 'a'.repeat(length), tree: 'b'.repeat(length) };
  vi.spyOn(completions, 'completionRevision').mockResolvedValue(ok(revision));
  if (scope === undefined) return;
  const run = daemon.daemonGit;
  const command = ['rev-parse', 'HEAD', 'HEAD^{tree}'];
  // Same-module completion helpers call through daemonGit rather than the exported revision spy.
  vi.spyOn(daemon, 'daemonGit').mockImplementation((cwd, args, options) => cwd === scope.cwd && args.length === command.length && args.every((arg, i) => arg === command[i])
    ? Promise.resolve(ok(`${revision.head}\n${revision.tree}\n`)) : run(cwd, args, options));
};

/** Record each turn before yielding its scripted events, so controls can react without clock races. */
export const answerEvents = (inputs: string[], events: (input: string, turn: number) => readonly WorkerEvent[]): Leased['worker']['send'] => async function* (input) {
  inputs.push(input);
  for (const event of events(input, inputs.length)) yield await Promise.resolve(event);
};

/** A read-only answer session whose interrupts are observable at deterministic tool boundaries. */
export const answerLease = (send: Leased['worker']['send'], mode: 'investigate' | 'review' = 'investigate') => ({
  worker: { id: 'reader', capability: capabilityNamed('codex', 'plan'), send, interrupt: vi.fn(() => Promise.resolve()), close: () => Promise.resolve() },
  worktree: { path: '/stand-in', repo: '', base: 'base', branch: 'feat/reader' },
  adapter: 'codex', model: null, taskId: '1', mode, answer: true, jail: unjailed(), port: 0, warm: true,
} as const);

/** Read-only in-process sessions neither sign commits nor reclaim a real checkout. */
export const answerStandins = (): Mock<typeof verify.verifyWorktree> => {
  vi.spyOn(credit, 'leasedCredit').mockResolvedValue({ attribution: 'none', coauthor: false });
  vi.spyOn(results, 'reclaim').mockResolvedValue('gone');
  return vi.spyOn(verify, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [] });
};

/** A plan login's shape — it keeps its own thread — that pushes the newest message of every turn onto `sent` and
 *  answers with `answer` of it, saying the thread's size as `reading` gives it, when given. */
export const listeningModel = (sent: string[], answer: (content: string) => string, reading?: () => Reading): Provider => ({
  ...offlineCandidate().open(),
  keepsHistory: true,
  // eslint-disable-next-line @typescript-eslint/require-await
  async *stream(req) {
    const content = lastUserContent(req.messages);
    sent.push(content);
    yield { type: 'delta', text: answer(content) };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0, ...(reading === undefined ? {} : { reading: reading() }) };
  },
});

/** What a machine whose one model is `open`, named `id`, lists as its candidates: a test's mocked `candidates`. */
export const onlyModel = (id: string, open: () => Provider): Candidate[] => [{ ...offlineCandidate(), id, open, sealed: null }];

/** A worker report carrying structured JSON, through the production report-to-answer bridge. */
export const workerReplies = (h: Pick<TestHarness, 'store' | 'bus'>, replies: readonly string[]): { readonly run: Mock<TaskRunner['run']>; readonly worker: WorkerAnswer } => {
  let at = 0;
  const run = vi.fn<TaskRunner['run']>().mockImplementation(() => Promise.resolve(ok(emptyReport({ summary: 'Read the code', notes: replies[at++] ?? '' }))));
  return { run, worker: answerInWorker({ ...h, runner: { run } }) };
};

/** The full in-process runner with a pooled session stand-in; no vendor, git process or host login. */
export const answerRunner = (h: TestHarness, lease: Leased): { readonly options: TaskRunnerOptions; readonly runner: TaskRunner; readonly acquire: Mock<Pool['acquire']>; readonly rotate: Mock<Pool['rotate']>; readonly park: Mock<Pool['park']>; readonly slots: TaskRunnerOptions['slots']; readonly compile: Mock<NonNullable<TaskRunnerOptions['compile']>> } => {
  const acquire = vi.fn<Pool['acquire']>().mockResolvedValue(ok(lease));
  const park = vi.fn<Pool['park']>().mockResolvedValue(undefined);
  const rotate = vi.fn<Pool['rotate']>().mockResolvedValue(err('unexpected rotation'));
  const slots = createSemaphore({ all: () => 1, here: () => 1 });
  const compile = vi.fn<NonNullable<TaskRunnerOptions['compile']>>().mockResolvedValue({ brief: 'unexpected compile', refused: '' });
  const pool: Pool = {
    acquire, park, spares: () => 1, warm: () => Promise.resolve(), sessions: () => Promise.resolve([]),
    rotate, dial: () => undefined, release: () => Promise.resolve(),
    renamed: (held) => held, parked: () => null, waitOn: (_held, answer) => answer, inherit: () => undefined, left: { all: () => undefined, before: () => Promise.resolve(ok(undefined)), start: (_id, work) => work(), letBe: () => undefined }, close: () => Promise.resolve(),
  };
  const options: TaskRunnerOptions = {
    ...h, pool, slots, compile, quota: NO_QUOTA, doors: NO_DOORS, limits: () => DEFAULT_LIMITS, holds: () => 1,
    answerer: { answer: () => Promise.resolve(''), ask: () => Promise.resolve(''), gone: () => undefined },
    assign: {
      rank: () => [{ adapter: lease.adapter, model: lease.model }], reason: () => 'the existing reader', roles: () => [], modelOn: () => lease.model,
      policy: () => 'balanced', setPolicy: () => Promise.resolve(), pin: () => ok('pinned'), pins: () => ({}), fitted: () => Promise.resolve(),
    },
  };
  return { options, runner: createTaskRunner(options), acquire, rotate, park, slots, compile };
};

/** A person who moves a task to a fresh worker of its own CLI the moment its row says another model served it
 *  (`kit.ts MODEL_MOVED`): what a test of the hand-over drives it with. */
export const switchesOnMove = (b: Pick<Booted, 'bus' | 'store' | 'tasks'>): void => {
  const adapterIn = (store: Booted['store'], id: string): string => { const row = store.task(id); return row.ok ? row.value?.adapter ?? '' : ''; };
  b.bus.subscribe((e) => {
    if (e.type !== 'task.alert' || e.kind !== 'model-mismatch') return;
    void b.tasks.switch(e.taskId, { adapter: adapterIn(b.store, e.taskId), model: 'm-3' });
  });
};
