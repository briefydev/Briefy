// Row 1, step 10: when a video is made, what proves a change, and how it reaches the PR — the parts that need no
// browser. The film itself is `pr-film.test.ts`, the app `pr-app.test.ts`, the whole road E149.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeDone } from './completion-fixture.js';
import { err, ok, type Result } from '../core/result.js';
import { createBus } from '../core/events.js';
import { createSemaphore } from '../core/semaphore.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mustBoot, NO_AUTH, SCRIPTED } from '../evals/scripted.js';
import { quietWorker } from '../evals/kit.js';
import { tempRepo } from '../workers/fixture.js';
import { answering, bareOrigin, board, git, readyTask, type Ready } from './task-fixture.js';
import { videoBlock } from './pr-body.js';
import { callerOf, filmed, filmer, filmFlows, type FilmDeps, type Filmer, filmerFor, followed, ghAttaches, keepFilmer, proves, routesOf, runs, stepsBlock } from './pr-video.js';
import { prTask } from './pr-open.js';
import { publicationGh } from './pr-publication-fixture.js';
import type { Gh } from './gh.js';
import type { PlanStep } from '../drive/plan.js';
import type { Backend } from '../browser/backend.js';
import { BROWSER_WORDS } from '../browser/words.js';
import { driveGoal } from '../drive/drive.js';
import { createTrees } from '../drive/tree.js';
import { workerDrive } from '../drive/worker.js';
import { goalToolReply, runBrowserTool, type BrowserAccess, type BrowserReply } from '../workers/browser-tool.js';
import type { Store } from '../memory/store.js';
import { claimNativeAssignment, type NativeAssignment } from '../memory/task-owner.js';
import { nativeSessionRevision } from './native-authority.js';
import { seedStore } from '../memory/fixture.js';
import { storeSeed } from '../browser/goals.js';
import { denialOf, type PermissionRequest, type SpawnOptions, type Worker, type WorkerEvent } from '../workers/adapter.js';
import type { Leased, Pool } from '../workers/pool.js';
import { jailForCheckout } from '../workers/jail.js';
import { chatBrowseOn, workerFilmer } from './pr-video-worker.js';
import { permissionGate } from './permissions.js';
import { answerAsk } from '../workers/browser-asks.js';
import { adaptersFor } from '../workers/index.js';
import * as config from '../core/config.js';
import { createAsker } from './ask.js';
import { worldChangeReach } from '../workers/describe.js';
import { reviewPr } from './pr-review.js';
import * as results from './results.js';

type Said = { readonly create?: Result<string, string>; readonly lists?: string[]; readonly view?: string; readonly committed?: boolean };

/** GitHub as far as `/pr` can tell: `lists` answers each `pr list` in turn, `view` is the body GitHub holds. */
const ghSaying = (version: string, calls: string[][] = [], o: Said = {}): Gh => publicationGh((_cwd, args): Promise<Result<string, string>> => {
  calls.push([...args]);
  if (args[0] === '--version') return Promise.resolve(ok(`gh version ${version} (2026-09-15)\n`));
  if (args[1] === 'create') return Promise.resolve(o.create ?? ok('https://github.com/o/r/pull/3\n'));
  if (args[1] === 'list') return Promise.resolve(ok(o.lists?.shift() ?? '[]'));
  if (args[1] === 'view') return Promise.resolve(ok(o.view ?? ''));
  return Promise.resolve(ok(''));
}, { committed: o.committed ?? false, url: 'https://github.com/o/r/pull/3' });

const noDoors = { once: () => Promise.resolve(ok('')), cheap: () => Promise.resolve(ok('')), zoom: null };
const replyText = (reply: BrowserReply | undefined): string => reply?.content.flatMap((p) => p.type === 'text' ? [p.text] : []).join('\n') ?? '';

/** A film's recorder and worker tool loop, with no app process, browser or account. */
const filmRig = (o: { readonly name?: string; readonly profile?: 'manual' | 'full-auto'; readonly capability?: NonNullable<FilmDeps['worker']>['capability'] } = {}) => {
  const store = seedStore([]);
  const dir = mkdtempSync(join(tmpdir(), 'briefy-film-turn-'));
  onTestFinished(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const name = o.name ?? 'Add';
  const calls: string[] = [];
  const image = Buffer.from('the filmed control').toString('base64');
  const link: Backend = {
    onFact: () => () => undefined,
    ask: (c) => {
      calls.push(c.type);
      if (c.type === 'navigate') return Promise.resolve(ok({ of: 'navigate', tabId: 7, url: c.url }));
      if (c.type === 'capture') return Promise.resolve(ok({ of: 'capture', image, width: 20, height: 20 }));
      if (c.type === 'close') return Promise.resolve(ok({ of: 'closed', tabId: 7 }));
      return Promise.resolve(ok({ of: 'viewport', width: 1280, height: 800 }));
    },
  };
  const plan = JSON.stringify({ steps: [{ step: 'click', ref: 'e1', outcome: 'the requested change, safe to proceed' }] });
  const doors = { once: vi.fn(() => Promise.resolve(ok(plan))), cheap: vi.fn(() => Promise.resolve(ok('{"pass":true,"reason":"the page shows milk"}'))), zoom: vi.fn(() => Promise.resolve(ok(name))) };
  const drive = workerDrive();
  const access: BrowserAccess = { session: () => Promise.resolve(null), goals: () => null, device: () => null, gate: () => null, worker: vi.fn(() => drive) };
  const capability: NonNullable<FilmDeps['worker']>['capability'] = o.capability ?? { id: 'codex-native' };
  const tool = async (input: Parameters<typeof runBrowserTool>[1]): Promise<BrowserReply> =>
    capability.hostsTools === true ? runBrowserTool(access, input) : goalToolReply(await answerAsk(access, { hands: 'browser', kind: 'act', text: JSON.stringify(input) }));
  const requests: BrowserReply[] = [];
  const turn = vi.fn(async (input: string, signal: AbortSignal) => {
    expect(input).toContain('Continue the drive for this task in this same session');
    expect(signal.aborted).toBe(false);
    let reply: BrowserReply = input.includes('action "pending"') ? await tool({ action: 'pending' }) : { content: [{ type: 'text', text: input }] };
    for (;;) {
      const text = replyText(reply);
      const decision = /decision "(\d+)"/u.exec(text)?.[1];
      if (decision === undefined) return reply.isError === true ? err(text) : ok(undefined);
      requests.push(reply);
      const answer = reply.content.some((p) => p.type === 'image') ? name : text.includes('You judge whether a goal') ? '{"pass":true,"reason":"the page shows milk"}' : plan;
      reply = await tool({ action: 'answer', decision, text: answer });
    }
  });
  const cards: PermissionRequest[] = [];
  const client = answering('n');
  const events: string[] = [];
  /** Each side worker's end, `task:worker`: the crew drops it on this alone (the owner, 2026-10-28). */
  const ended: string[] = [];
  client.bus.subscribe((e) => {
    if (e.type === 'permission.request' || e.type === 'supervisor.decided') events.push(`${e.type}:${e.taskId}:${e.type === 'supervisor.decided' ? e.outcome : e.workerId}`);
    if (e.type === 'worker.ended') ended.push(`${e.taskId}:${e.workerId}`);
  });
  const profile = (): 'manual' | 'full-auto' => o.profile ?? 'manual';
  const gate = permissionGate({ store, bus: client.bus, asker: client.asker, profile, repo: '/film' });
  const permissions = { profile, card: async (req: PermissionRequest) => { cards.push(req); return denialOf(await gate({ taskId: '7', workerId: 'film-worker', mode: 'implement' }, req)) === null; }, question: vi.fn(() => Promise.resolve('')) };
  const deps: FilmDeps = { store, repo: '/film', cwd: '/film', gh: ghSaying('2.101.0'), doors, link: () => link, worker: { access, capability, turn, permissions: () => permissions } };
  const run = (at: { readonly word?: string; readonly keptOnly?: boolean } = {}, work = walkFilm(store)) =>
    filmed({ ...deps, ownCalls: () => at.word !== 'off' }, { frames: dir, keptOnly: at.keptOnly === true }, work);
  return { deps, dir, drive, turn, gate, permissions, cards, requests, calls, image, run, access, client, events, ended, counts: () => Object.values(doors).map((door) => door.mock.calls.length) };
};

/** The real driver's plan, click and validation, using the doors and permission channels the film supplies. */
const expectNoModelCalls = (rig: Pick<ReturnType<typeof filmRig>, 'counts'>): void => { expect(rig.counts()).toEqual([0, 0, 0]); };

const walkFilm = (store: Store): Parameters<typeof filmed>[2] => async (w) => {
  const where = 'https://app.example/list';
  await w.link.ask({ type: 'navigate', url: where, caller: w.caller });
  const shot = await w.link.ask({ type: 'capture', tabId: 7 });
  if (!shot.ok || shot.value.of !== 'capture' || w.zoom === null) return err('no film screenshot');
  const seen = await w.zoom('Name this filmed control', { mediaType: 'image/png', data: shot.value.image }, 100);
  if (!seen.ok) return seen;
  const trees = createTrees();
  let text = 'List\nnothing yet';
  return driveGoal({
    ...storeSeed(store, '/film', 0),
    open: () => Promise.resolve(ok({
      where: () => where, navigate: () => Promise.resolve(ok(true)), close: () => undefined, facts: () => [],
      look: () => Promise.resolve(ok({ ...trees.took(7, { of: 'snapshot', text: `button "${seen.value}" [e1]\n${text}`, more: 0, refs: [{ ref: 'e1', role: 'button', name: seen.value, box: { x: 0, y: 0, w: 20, h: 20 } }] }), text, title: 'List', where })),
      run: (steps) => { text = 'List\nmilk'; w.stepping(steps); return Promise.resolve(ok({ done: steps.length, error: '' })); },
    })),
    words: BROWSER_WORDS, flows: filmFlows().flows, replay: null, sites: null, workflows: null,
    once: w.once, cheap: w.cheap, profile: () => 'full-auto', card: () => Promise.resolve(true), question: () => Promise.resolve(''),
    log: () => undefined, ...w.policy,
  }, { goal: `click ${seen.value} to add milk`, start: where, kind: 'do', mode: 'browse' });
};

describe('a film borrows its existing worker session', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { word: 'off', capability: { id: 'raw-openai' } },
    ...adaptersFor({ ...NO_AUTH, sessionLogin: true, nativeCodex: ok({ command: '/not-run', args: [] }), messagesKey: 'stand-in' }).filter((a) => a.capability.network === 'self').map(({ capability }) => ({ word: 'on', capability })),
  ] satisfies readonly { readonly word: string; readonly capability: NonNullable<FilmDeps['worker']>['capability'] }[])('$word retains the driver result through $capability.id’s existing tools', async ({ word, capability }) => {
    const r = filmRig({ capability });
    const walked = await r.run({ word });
    expect(walked.ok && walked.value).toMatchObject({ done: true, why: '', reel: { marks: [{ said: 'click e1' }] } });
    expect(r.calls.filter((c) => c === 'close')).toHaveLength(1);
    expect(r.counts()).toEqual(word === 'on' ? [0, 0, 0] : [1, 1, 1]);
    expect(r.turn).toHaveBeenCalledTimes(word === 'on' ? 1 : 0);
    if (word === 'off') expect(r.access.worker).toHaveBeenCalledTimes(0);
    expect(r.requests).toHaveLength(word === 'on' ? 3 : 0);
    if (word === 'on') {
      expect(r.requests[0]?.content).toContainEqual({ type: 'image', data: r.image, mimeType: 'image/png' });
      expect(replyText(r.requests[1])).toContain('Goal: click Add to add milk');
      expect(replyText(r.requests[2])).toContain('Words:\nList\nmilk');
    }
  });

  it.each((['manual', 'full-auto'] as const).flatMap((profile) => ['Submit', 'Send', 'Buy', 'Delete', 'Publish'].map((name) => ({ profile, name }))))('keeps $name unsettled on $profile despite the worker’s predicted allow', async ({ profile, name }) => {
    const r = filmRig({ name, profile });
    const walked = await r.run();
    expect(walked.ok && walked.value.done).toBe(false);
    expect(walked.ok && walked.value.why).toContain(profile === 'full-auto' ? 'not pressed' : 'you refused');
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]?.reversible).toBe(false);
    expect(r.cards[0]?.what).toContain(name === 'Buy' ? 'it pays, and nothing here prices that' : 'irreversible action needs your decision');
    expect(r.client.cards).toHaveLength(profile === 'full-auto' ? 0 : 1);
    expect(r.events).toEqual([profile === 'full-auto' ? 'supervisor.decided:7:parked' : 'permission.request:7:film-worker']);
    expect(walked.ok && walked.value.reel.marks).toEqual([]);
    expectNoModelCalls(r);
  });

  it('leaves the base side no model doors and takes no worker turn, while keeping its permission channels', async () => {
    const r = filmRig();
    const walked = await r.run({ keptOnly: true }, async (w) => {
      expect(await w.once('plan again', 1)).toEqual(err('the base side runs the branch side’s steps, with no model'));
      expect(await w.cheap('judge again', 1)).toEqual(err('the base side runs the branch side’s steps, with no model'));
      expect(w.zoom).toBeNull();
      expect(w.policy?.card).toBe(r.permissions.card);
      expect(w.policy?.question).toBe(r.permissions.question);
      return err('base replay stopped at the absent feature');
    });
    expect(walked).toEqual(err('base replay stopped at the absent feature'));
    expect(r.turn).toHaveBeenCalledTimes(0);
    expect(r.requests).toHaveLength(0);
    expectNoModelCalls(r);
  });

  it.each(['missing', 'unbound', 'raw', 'room'] as const)('refuses a %s worker before starting any film', async (kind) => {
    const capability: NonNullable<FilmDeps['worker']>['capability'] = kind === 'raw' ? { id: 'raw-openai' } : kind === 'room' ? { id: 'gemini', roomOnly: true } : { id: 'codex-native' };
    const r = filmRig({ capability });
    const deps = { ...r.deps, ownCalls: () => true };
    if (kind === 'missing') delete deps.worker;
    else deps.worker = { access: kind === 'unbound' ? {} : r.access, capability, turn: r.turn, permissions: () => r.permissions };
    const f = filmer(deps);
    const refused = await f.take({ id: '1', base: 'main', branch: 'change', line: 'show the change' });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toContain(kind === 'raw' ? 'raw-openai: its tool loop cannot receive screenshots' : kind === 'room' ? 'gemini: this CLI is yours to drive in a room' : 'screenshots and drive continuations are unavailable');
    expect(!refused.ok && refused.error).toContain('no film ran');
    expect({ browser: r.calls, models: r.counts(), turns: r.turn.mock.calls }).toEqual({ browser: [], models: [0, 0, 0], turns: [] });
  });

  it.each(['disconnect', 'deadline', 'unresponsive'])('releases waiting decisions and the recorded tab on %s', async (how) => {
    const r = filmRig();
    const late = new AbortController();
    if (how !== 'disconnect') vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    r.turn.mockImplementation((...args) => {
      if (how !== 'disconnect') {
        expect(args[1]).toBe(late.signal);
        late.abort();
      }
      if (how === 'unresponsive') return new Promise(() => undefined);
      return Promise.resolve(err('the worker disconnected'));
    });
    expect(await r.run()).toEqual(err(how === 'disconnect' ? 'the worker disconnected' : 'the walk took over 90 s'));
    expect(r.drive.pending().isError).toBe(true);
    expect(r.calls.filter((c) => c === 'close')).toHaveLength(1);
    expect(r.turn).toHaveBeenCalledTimes(1);
  });
});

/** A ready task whose branch changed `file` (a UI file unless told), in a repo that declares an app. */
const changed = async (o: { readonly file?: string | null; readonly app?: boolean } = {}): Promise<Ready & { readonly base: string }> => {
  const r = await readyTask({ before: (repo) => {
    if (o.app === false) return;
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'app']);
  } });
  const file = o.file === undefined ? 'Button.tsx' : o.file;
  if (file !== null) {
    mkdirSync(join(r.path, dirname(file)), { recursive: true });
    writeFileSync(join(r.path, file), 'export const x = 1;\n');
    git(r.path, ['add', file]);
    git(r.path, ['commit', '-q', '-m', 'change']);
  }
  return { ...r, base: git(r.repo, ['symbolic-ref', '--short', 'HEAD']).trim() };
};

const whyOf = async (r: Ready & { readonly base: string }, version: string): Promise<string> =>
  filmer({ store: r.store, repo: r.repo, cwd: r.repo, gh: ghSaying(version), doors: noDoors }).why(board(r.store, r.id)?.branch ?? '', r.base);

/** A parked task's production dispatch, with its existing CLI/tool loop standing in for a logged-in process. */
const dispatchFilm = (o: Parameters<typeof filmRig>[0] = {}) => {
  const r = filmRig(o);
  const store = r.deps.store;
  const filed = store.addTask('click Add to add milk', 'implement');
  if (!filed.ok) throw filed.error;
  const id = filed.value;
  const branch = 'briefy/task-film';
  const finished = fakeDone(store, id, { branch });
  if (!finished.ok) throw finished.error;
  const signals: (AbortSignal | undefined)[] = [];
  const { worker: session, ...deps } = r.deps;
  const capability = { ...SCRIPTED, ...session?.capability, ...o.capability };
  const worker: Worker = {
    id: 'film-worker', capability,
    close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
    send: async function* (input, signal): AsyncGenerator<WorkerEvent> {
      signals.push(signal);
      if (signal === undefined) throw new Error('film send has no deadline');
      yield { type: 'tool', name: 'browser', input: { action: 'pending' }, id: 'decision', parent: null };
      const done = await r.turn(input, signal);
      yield { type: 'usage', usage: { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, contextTokens: 42, costUsd: 0, model: 'film-test', window: 1000 };
      if (!done.ok) yield { type: 'error', message: done.error };
    },
  };
  const lease: Leased = { worker, adapter: capability.id, taskId: id, mode: 'browse', model: null, worktree: { repo: '/film', path: '/film/task', branch, base: 'main' }, jail: jailForCheckout('off', '/film/task', { writable: [], guarded: [] }), port: 0, warm: true };
  const env = {
    pool: { acquire: vi.fn((p: Parameters<Pool['acquire']>[0]): Promise<Result<Leased, string>> => Promise.resolve(ok({ ...lease, taskId: p.taskId }))), park: vi.fn(() => Promise.resolve()), release: vi.fn(() => Promise.resolve()) },
    slots: { take: vi.fn(() => Promise.resolve()), release: vi.fn(), cancel: vi.fn(() => false) },
    browsers: { accessFor: vi.fn(() => r.access), close: vi.fn(() => Promise.resolve()), bind: vi.fn((): Result<void, string> => ok(undefined)) },
    assign: { rank: vi.fn(() => [{ adapter: capability.id, model: null }]) },
    adapters: () => [{ capability, spawn: () => worker }], bus: r.client.bus, profile: r.permissions.profile,
    channels: vi.fn((ref: Parameters<typeof r.gate>[0]): Pick<SpawnOptions, 'onPermission' | 'onAsk'> => ({ onPermission: (req, signal) => r.gate(ref, req, signal), onAsk: r.permissions.question })),
  } satisfies Parameters<typeof workerFilmer>[1];
  const make = vi.fn((d: FilmDeps): Filmer => ({
    why: () => Promise.resolve(''),
    take: async () => {
      const walked = await filmed(d, { frames: r.dir, keptOnly: false }, walkFilm(store));
      return walked.ok ? ok({ attach: [], section: walked.value.why, line: walked.value.done ? 'shown' : 'stopped', drop: () => Promise.resolve() }) : walked;
    },
  }));
  return { ...r, id, branch, store, worker, signals, env, make, deps, job: { id, branch, base: 'main', line: 'add milk' } };
};

/** Keep the rig's other pool operations while a case supplies how its browse lease is acquired. */
const withFilmAcquire = (r: ReturnType<typeof dispatchFilm>, acquire: Pool['acquire']) => ({
  ...r.env, pool: { ...r.env.pool, acquire: vi.fn(acquire) },
});

describe('a chat drive on the browse lease', () => {
  it.each([false, true])('owns and binds native chat browsing through retirement (cleanup fails: %s)', async (cleanupFails) => {
    const r = dispatchFilm({ capability: { ...SCRIPTED, id: 'codex-native' } });
    r.env.browsers.bind.mockImplementation(() => err('this card already holds browser work; no second film ran'));
    const line = 'search one-way flights from Zürich to London';
    const request = r.store.takeRequest('/film', 'native-chat', line);
    if (!request.ok) throw request.error;
    let assignment: NativeAssignment | undefined;
    let id = '';
    const tune = vi.fn(() => Promise.resolve());
    const send = vi.fn<Worker['send']>(async function* (input, signal, report, options) {
      expect(options?.nativeRequest?.current()).toEqual(ok(options?.nativeRequest?.expected));
      expect(options?.nativeRequest?.expected).not.toBe('');
      yield* r.worker.send(input, signal, report, options);
    });
    const env = withFilmAcquire(r, async (claim) => {
      id = claim.taskId;
      const owned = claimNativeAssignment({ store: r.store, bus: r.env.bus }, id);
      if (!owned.ok) return owned;
      assignment = owned.value;
      expect(nativeSessionRevision(r.store, '/film', id)).toEqual(ok(0));
      const acquired = await r.env.pool.acquire(claim);
      return acquired.ok ? ok({ ...acquired.value, worker: { ...acquired.value.worker, send, tune } }) : acquired;
    });
    env.pool.release = vi.fn(() => {
      if (cleanupFails) { assignment?.failed(); return Promise.reject(new Error('native retirement unconfirmed')); }
      assignment?.closing(); assignment?.retired(); return Promise.resolve();
    });
    const run = chatBrowseOn({ repo: '/film', store: r.store, effort: () => 'high' }, env)({ turnId: 'native-chat', line, parentRequest: { repo: '/film', ref: 'native-chat', at: request.value.request.at }, signal: new AbortController().signal });
    const result = await run((drive) => drive.once('Plan a page', 100));
    expect(result.ok).toBe(!cleanupFails);
    expect(send).toHaveBeenCalledTimes(1);
    expect(tune).toHaveBeenCalledExactlyOnceWith({ effort: 'high' });
    expect(env.pool.release).toHaveBeenCalledTimes(1);
    expect(env.browsers.bind).toHaveBeenCalledTimes(0);
    const row = r.store.task(id);
    if (!row.ok || row.value === null) throw new Error('native chat request evidence was lost');
    expect(row.value.brief).toBe(line);
    expect(row.value.stopReason).not.toBe('');
    expect(Boolean(row.value.ownerToken)).toBe(cleanupFails);
  });

  it('removes its synthetic branch after releasing the browse lease', async () => {
    const r = dispatchFilm({ capability: { id: 'codex' } });
    const alerts: string[] = [];
    r.client.bus.subscribe((event) => {
      if (event.type === 'task.alert' && event.kind === 'reclaim') alerts.push(event.detail);
    });
    const repo = await tempRepo();
    let checkout = '/film/task';
    const env = withFilmAcquire(r, async (claim) => {
      git(repo, ['branch', claim.branch]);
      const acquired = await r.env.pool.acquire(claim);
      return acquired.ok ? ok({ ...acquired.value, worktree: { ...acquired.value.worktree, repo, branch: claim.branch, path: checkout } }) : acquired;
    });
    const run = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'branch-chat' });
    expect(await run(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(env.pool.release).toHaveBeenCalledTimes(1);
    expect(git(repo, ['branch', '--list', 'briefy/chat-*']).trim()).toBe('');
    checkout = join(repo, 'retained');
    mkdirSync(checkout);
    const retained = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'retained-chat' });
    expect(await retained(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(alerts).toEqual([expect.stringContaining('checkout still holds work')]);
    expect(env.pool.release).toHaveBeenCalledTimes(2);
    expect(git(repo, ['branch', '--list', 'briefy/chat-*']).trim()).toMatch(/^briefy\/chat-/u);
    // A release that throws still ends its worker in the crew, and says why on the alert.
    r.env.pool.release.mockRejectedValueOnce(new Error('pool closed'));
    const unreleased = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'unreleased-chat' });
    expect(await unreleased(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(alerts.at(-1)).toBe('chat browse cleanup failed: pool closed');
    expect(new Set(r.ended).size).toBe(3);
    expect(r.ended).toHaveLength(3);
  });

  it('answers planner, cheap and screenshot decisions on one image-capable worker and books the chat turn', async () => {
    const r = dispatchFilm({ capability: { id: 'codex' } });
    const before = r.store.tasks();
    const run = chatBrowseOn({ repo: '/film', store: r.store }, r.env)({ turnId: 't42', signal: new AbortController().signal });
    const image = { mediaType: 'image/png' as const, data: r.image };
    const result = await run(async (drive) => {
      const plan = await drive.once('Plan a page', 100);
      const validation = await drive.once('You judge whether a goal held', 100);
      const eye = await drive.zoom('Name the screenshot', image, 100);
      return plan.ok && validation.ok && eye.ok ? ok([plan.value, validation.value, eye.value]) : err('drive decisions failed');
    });
    expect(result).toEqual(ok([expect.stringContaining('"steps"'), '{"pass":true,"reason":"the page shows milk"}', 'Add']));
    expect(r.requests.map((reply) => reply.content.some((part) => part.type === 'image'))).toEqual([false, false, true]);
    expectNoModelCalls(r);
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(1);
    const claim = r.env.pool.acquire.mock.calls[0]?.[0];
    expect(claim?.mode).toBe('browse');
    expect(claim?.taskId).toMatch(/^chat-/u);
    expect(r.env.pool.release).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([`${claim?.taskId ?? ''}:film-worker`]);
    expect(r.env.browsers.close).toHaveBeenCalledTimes(1);
    expect(r.env.slots.release).toHaveBeenCalledTimes(1);
    expect(r.store.tasks()).toEqual(before);
    const usage = r.store.usage({ path: 'chat-browse:t42' });
    expect(usage.ok && usage.value.map((row) => [row.taskId, row.workerId, row.input, row.toolCalls])).toEqual([[null, 'film-worker', 31, 1]]);
  });

  it('reports a failed chat usage write to the originating call', async () => {
    const r = dispatchFilm({ capability: { id: 'codex' } });
    const store = { ...r.store, addUsage: () => err(new Error('ledger unavailable')) };
    const run = chatBrowseOn({ repo: '/film', store }, r.env)({ turnId: 'unbooked-chat', signal: new AbortController().signal });
    expect(await run((drive) => drive.once('Plan a page', 100))).toEqual(err('cannot count chat browse usage: ledger unavailable'));
    expect(r.env.pool.release).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([expect.stringMatching(/^chat-[\da-f-]+:film-worker$/u)]);
  });

  it('stops the continuation and releases its lease when its chat turn is canceled', async () => {
    const r = dispatchFilm({ capability: { id: 'codex' } });
    const cut = new AbortController();
    let started = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      started = (): void => { resolve(); };
    });
    r.turn.mockImplementationOnce((_input, signal) => new Promise((resolve) => {
      started();
      signal.addEventListener('abort', () => { resolve(err('worker stopped')); }, { once: true });
    }));
    const run = chatBrowseOn({ repo: '/film', store: r.store }, r.env)({ turnId: 't43', signal: cut.signal });
    const result = run((drive) => drive.once('Plan a page', 100));
    await asked;
    cut.abort();
    expect((await result).ok).toBe(false);
    expect([r.env.pool.release.mock.calls.length, r.env.browsers.close.mock.calls.length]).toEqual([1, 1]);
    expect(r.ended).toEqual([expect.stringMatching(/^chat-[\da-f-]+:film-worker$/u)]);
  });

  it('removes a canceled chat drive from the worker slot queue before claiming a lease', async () => {
    const r = dispatchFilm({ capability: { id: 'codex' } });
    const cut = new AbortController();
    const queue = createSemaphore({ all: () => 1, here: () => 1 });
    await queue.take('occupied', '/film');
    const env = {
      ...r.env,
      slots: {
        take: vi.fn((...args: Parameters<typeof queue.take>) => queue.take(...args)),
        release: vi.fn((...args: Parameters<typeof queue.release>) => { queue.release(...args); }),
        cancel: vi.fn((id: string) => queue.cancel(id)),
      },
    };
    const run = chatBrowseOn({ repo: '/film', store: r.store }, env)({ turnId: 'queued-chat', signal: cut.signal });
    const result = run((drive) => drive.once('Plan a page', 100));
    expect(queue.state().waiting).toBe(1);
    cut.abort();
    expect(await result).toEqual(err('the originating turn stopped'));
    expect(env.slots.cancel).toHaveBeenCalledTimes(1);
    expect(queue.state().waiting).toBe(0);
    expect(env.pool.acquire).toHaveBeenCalledTimes(0);
    expect(r.ended).toEqual([]);
    expect(env.slots.release).toHaveBeenCalledTimes(0);
    queue.release('/film', 'occupied');
  });
});

describe('production film dispatch', () => {
  it.each([
    ['off', 'task'], ['on', 'task'], ['off', 'pr'], ['on', 'pr'],
  ] as const)('keeps the result and original card with worker calls %s for a %s', async (word, card) => {
    const r = dispatchFilm();
    const job = { ...r.job, id: { task: r.id, pr: 'pr-7' }[card] };
    const expected = word === 'on' ? { models: [0, 0, 0], leases: 1, ended: [`${job.id}:film-worker`] } : { models: [1, 1, 1], leases: 0, ended: [] };
    const f = workerFilmer({ ...r.deps, ownCalls: () => word === 'on' }, r.env, r.make);
    const result = await f.take(job);
    expect(result.ok && result.value.line).toBe('shown');
    expect(r.counts()).toEqual(expected.models);
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(expected.leases);
    expect(r.env.pool.park).toHaveBeenCalledTimes(expected.leases);
    expect(r.ended).toEqual(expected.ended);
    expect(r.env.slots.release).toHaveBeenCalledTimes(expected.leases);
    expect(board(r.store, r.id)?.state).toBe('done');
    expect(r.env.browsers.bind.mock.calls).toEqual(word === 'on' && card === 'pr' ? [[job.id, job.line]] : []);
    if (word === 'on') {
      expect(r.env.slots.take).toHaveBeenCalledWith(`pr-video:${job.id}`, '/film', 'review');
      expect(r.env.pool.acquire).toHaveBeenCalledWith({ adapter: 'codex-native', taskId: job.id, mode: 'browse', branch: r.branch, fresh: false, ...(card === 'pr' ? { from: job.branch } : {}) });
      expect(r.env.channels).toHaveBeenCalledWith({ workerId: 'film-worker', taskId: job.id, mode: 'browse' });
      expect(r.env.browsers.close).toHaveBeenCalledWith(job.id);
      expect(r.signals).toHaveLength(1);
      expect(r.signals[0]?.aborted).toBe(false);
      expect(r.requests[0]?.content).toContainEqual({ type: 'image', data: r.image, mimeType: 'image/png' });
      expect(r.store.usage({ taskId: job.id })).toMatchObject({ ok: true, value: [{ path: 'worker', role: 'pr-video', input: 31, output: 7, cacheRead: 4, toolCalls: 1, model: 'film-test' }] });
    }
  });

  it.each(['off', 'on'] as const)('returns a reviewed PR’s film and posting result through the existing caller with worker calls %s', async (word) => {
    const r = dispatchFilm();
    const posted: string[][] = [];
    const gh: Gh = (_cwd, args) => {
      if (args[0] === 'pr' && args[1] === 'comment') posted.push([...args]);
      return Promise.resolve(ok(args[1] === 'diff' ? 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n' : ''));
    };
    const reviewer = vi.fn(() => Promise.resolve(ok('{"summary":"changed","files":[],"findings":[]}')));
    const fetched = vi.spyOn(results, 'git').mockResolvedValue(ok(''));
    keepFilmer('/film', workerFilmer({ ...r.deps, ownCalls: () => word === 'on' }, r.env, r.make));
    try {
      const reviewed = await reviewPr({ gh, cwd: '/film', repo: '/film', rungs: () => [{ name: 'review', ask: reviewer }] }, { number: 7, title: 'add milk', body: '', author: 'person', head: r.branch });
      expect(reviewed).toEqual(ok('reviewed PR #7 — 0 findings, 0 on its lines · shown'));
      expect(reviewer).toHaveBeenCalledTimes(1);
      expect(r.counts()).toEqual(word === 'on' ? [0, 0, 0] : [1, 1, 1]);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.slice(0, 3)).toEqual(['pr', 'comment', '7']);
      expect(posted[0]?.[4]).toContain('Briefy ran this PR — the app before and after it.');
      expect(r.env.channels.mock.calls.map(([ref]) => ref.taskId)).toEqual(word === 'on' ? ['pr-7'] : []);
      expect(r.env.pool.park).toHaveBeenCalledTimes(word === 'on' ? 1 : 0);
    } finally { fetched.mockRestore(); }
  });

  it('revokes a PR card’s tool binding when the existing pool cannot acquire its worker', async () => {
    const r = dispatchFilm();
    r.env.pool.acquire.mockResolvedValueOnce(err('the pool closed'));
    const result = await workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, r.make).take({ ...r.job, id: 'pr-7' });
    expect(result).toEqual(err('the pool closed'));
    expectNoModelCalls(r);
    expect(r.env.browsers.bind).toHaveBeenCalledExactlyOnceWith('pr-7', r.job.line);
    expect(r.env.browsers.close).toHaveBeenCalledExactlyOnceWith('pr-7');
    expect(r.env.slots.release).toHaveBeenCalledExactlyOnceWith('/film', 'pr-video:pr-7');
    expect(r.env.pool.park).toHaveBeenCalledTimes(0);
    expect(r.ended).toEqual([]);
    expect(r.turn).toHaveBeenCalledTimes(0);
  });

  it.each([
    ['manual', 'task'], ['full-auto', 'task'], ['manual', 'pr'], ['full-auto', 'pr'],
  ] as const)('keeps the original card’s irreversible permission on %s for a %s', async (profile, card) => {
    const r = dispatchFilm({ name: 'Publish', profile });
    const job = card === 'pr' ? { ...r.job, id: 'pr-7' } : r.job;
    const f = workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, r.make);
    const result = await f.take(job);
    expect(result.ok && result.value.line).toBe('stopped');
    expect(r.events).toEqual([profile === 'full-auto' ? `supervisor.decided:${job.id}:parked` : `permission.request:${job.id}:film-worker`]);
    expect(r.ended).toEqual([`${job.id}:film-worker`]);
    expectNoModelCalls(r);
    expect(r.env.pool.park).toHaveBeenCalledTimes(1);
  });

  it.each(['raw', 'room'] as const)('refuses %s before claiming or filming', async (kind) => {
    const r = dispatchFilm({ capability: kind === 'raw' ? { id: 'raw-openai' } : { id: 'gemini', roomOnly: true } });
    const result = await workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, r.make).take(r.job);
    expect(result.ok ? '' : result.error).toContain(kind === 'raw' ? 'cannot receive screenshots' : 'cannot take an autonomous film job');
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(0);
    expect({ browser: r.calls, models: r.counts() }).toEqual({ browser: [], models: [0, 0, 0] });
  });

  it('returns the slot on a failed acquisition and rechecks a task that resumes while queued', async () => {
    const r = dispatchFilm();
    r.env.pool.acquire.mockResolvedValueOnce(err('pool closed'));
    const f = workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, r.make);
    expect(await f.take(r.job)).toEqual(err('pool closed'));
    expect(r.env.slots.release).toHaveBeenCalledTimes(1);
    expect(r.env.pool.park).toHaveBeenCalledTimes(0);
    r.env.slots.take.mockImplementationOnce(() => {
      r.store.updateTask(r.id, { state: 'running' });
      return Promise.resolve();
    });
    expect(await f.take(r.job)).toEqual(err('cannot film: the task changed while waiting for its worker slot; no film ran'));
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([]);
    expect(r.env.slots.release).toHaveBeenCalledTimes(2);
    expectNoModelCalls(r);
  });

  it.each(['worker', 'ledger'] as const)('passes cancellation and returns the lease on a %s error', async (failure) => {
    const r = dispatchFilm();
    const cut = new AbortController();
    if (failure === 'ledger') {
      r.turn.mockResolvedValueOnce(ok(undefined));
      vi.spyOn(r.store, 'addUsage').mockReturnValue(err(new Error('ledger unavailable')));
    }
    else r.turn.mockImplementationOnce((_input, signal) => {
      expect(signal).toBe(cut.signal);
      cut.abort();
      return Promise.resolve(err('worker stopped'));
    });
    const make: typeof filmer = (d) => ({ why: () => Promise.resolve(''), take: async () => {
      const result = await d.worker?.turn('continue', cut.signal);
      return result?.ok === false ? result : err('the film unexpectedly continued');
    } });
    const f = workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, make);
    expect(await f.take(r.job)).toEqual(err(failure === 'worker' ? 'worker stopped' : 'cannot count worker usage: ledger unavailable'));
    expect(r.ended).toEqual([`${r.id}:film-worker`]);
    expect(r.signals).toEqual([cut.signal]);
    expect(r.env.browsers.close).toHaveBeenCalledTimes(1);
    expect(r.env.pool.park).toHaveBeenCalledTimes(1);
    expect(r.env.slots.release).toHaveBeenCalledTimes(1);
  });

  it('withdraws a film’s actual permission card when its deadline cancels', async () => {
    const r = dispatchFilm();
    const bus = createBus();
    const asker = createAsker(bus);
    const cut = new AbortController();
    const asked = new Promise<void>((resolve) => {
      bus.subscribe((event) => { if (event.type === 'question.asked') resolve(); });
    });
    const gate = permissionGate({ store: r.store, bus, asker, profile: () => 'manual', repo: '/film' });
    r.env.channels.mockImplementation((ref) => ({ onPermission: (req, signal) => gate(ref, req, signal), onAsk: () => Promise.resolve('') }));
    const make: typeof filmer = (d) => ({ why: () => Promise.resolve(''), take: async () => {
      if (d.worker === undefined) return err('no worker was bound');
      const permission = d.worker.permissions(cut.signal).card({ tool: 'mcp__briefy__browser', input: { step: 'Publish' }, what: 'publish this page', blastRadius: worldChangeReach('https://app.example'), reversible: false });
      await asked;
      expect(asker.waitedOn(r.id)).toHaveLength(1);
      cut.abort();
      return err(await permission ? 'an irreversible act was allowed' : 'film cancelled');
    } });
    expect(await workerFilmer({ ...r.deps, ownCalls: () => true }, r.env, make).take(r.job)).toEqual(err('film cancelled'));
    expect(asker.waitedOn(r.id)).toEqual([]);
    expect(r.env.pool.park).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([`${r.id}:film-worker`]);
    expectNoModelCalls(r);
  });
});

describe('when a video is made', () => {
  it('reads gh’s version: --attach arrived in 2.99', () => {
    expect(ghAttaches('gh version 2.96.0 (2026-07-02)')).toBe(false);
    expect(ghAttaches('gh version 2.99.0 (2026-09-01)')).toBe(true);
    expect(ghAttaches('gh version 2.101.0 (2026-09-15)')).toBe(true);
    expect(ghAttaches('gh version 3.0.0')).toBe(true);
  });

  it('whatever the app runs counts; tests, CI, locks, the root’s notes and dotfiles do not', () => {
    for (const path of ['src/Button.tsx', 'src/price.ts', 'app/api/route.js', 'public/index.html', 'docs/guide.md', 'locales/en.json', 'server/views.py']) expect([path, runs(path)]).toEqual([path, true]);
    for (const path of ['README.md', 'src/price.test.ts', 'tests/e2e.spec.ts', '.github/workflows/ci.yml', 'package-lock.json', '.briefy.json', 'LICENSE', 'src/__tests__/a.ts', '']) expect([path, runs(path)]).toEqual([path, false]);
  });

  it('films a change the app runs, a `.ts` as much as a `.tsx`, on a gh that attaches', async () => {
    expect(await whyOf(await changed(), '2.101.0')).toBe('');
    expect(await whyOf(await changed({ file: 'src/price.ts' }), '2.101.0')).toBe('');
  });

  // 2026-09-25: the owner's checkout sat on an empty first commit while the branch was a whole dashboard, and the
  // app was looked for in the checkout only — "nothing to see", twice, and no video on either PR.
  it('finds the app on the branch when the owner’s checkout has none yet', async () => {
    const r = await changed({ app: false, file: null });
    writeFileSync(join(r.path, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    writeFileSync(join(r.path, 'App.tsx'), 'export const App = () => null;\n');
    git(r.path, ['add', '-A']);
    git(r.path, ['commit', '-q', '-m', 'the app, on the branch only']);
    expect(await whyOf(r, '2.101.0')).toBe('');
  });

  it('a change with nothing to see gets no video', async () => {
    expect(await whyOf(await changed({ file: null }), '2.101.0')).toContain('nothing to see');
    expect(await whyOf(await changed({ file: 'src/price.test.ts' }), '2.101.0')).toContain('nothing to see');
    expect(await whyOf(await changed({ app: false }), '2.101.0')).toContain('nothing to see');
  });

  it('an older gh says to update, and the owner’s "never attach videos" turns it off', async () => {
    expect(await whyOf(await changed(), '2.96.0')).toContain('update gh to attach videos');
    const r = await changed();
    r.store.insertMemory({ kind: 'rule', text: 'never attach videos', source: 'test' });
    expect(await whyOf(r, '2.101.0')).toContain('your rule');
    const one = await changed();
    one.store.insertMemory({ kind: 'rule', text: "don't attach a video", source: 'test' });
    expect(await whyOf(one, '2.101.0')).toContain('your rule');
  });
});

describe('what a film proves', () => {
  const shot = (o: { readonly done?: boolean; readonly end?: string; readonly why?: string } = {}): { readonly file: string; readonly usd: number; readonly done: boolean; readonly why: string; readonly end: string; readonly moves: number } => ({ file: '/tmp/x.mp4', usd: 0, done: o.done ?? true, why: o.why ?? '', end: o.end ?? 'a', moves: 2 });

  it('the branch side must reach the change; the base side is the bug and may not', () => {
    expect(proves(shot({ done: false, end: 'a' }), shot({ end: 'b' })).ok).toBe(true);
    const failed = proves(shot({ end: 'a' }), shot({ done: false, end: 'b', why: 'the button was not there' }));
    expect(failed.ok ? '' : failed.error).toBe('after: the change could not be shown — the button was not there');
  });

  it('reads the routes a change adds or links off its diff, for the walk to open by address (proof run 10)', () => {
    const diff = ['+++ b/src/App.tsx', "+      <Route path=\"/orders\" element={<Orders />} />", "+  { to: '/users', label: 'Users' },", '+  <a href="/">home</a>', " -  { path: '/old' },", "+const x = { path: '/orders' };"].join('\n');
    expect(routesOf(diff)).toEqual(['/orders', '/users']);
  });

  it('each film walks in its own tab: two PRs filmed at once never share one (proof run 7)', () => {
    expect(callerOf()).not.toBe(callerOf());
    expect(callerOf()).toMatch(/^video-/u);
  });

  it('two sides that end on the same picture show nothing', () => {
    const same = proves(shot({ end: 'a' }), shot({ end: 'a' }));
    expect(same.ok ? '' : same.error).toContain('the same picture');
  });
});

describe('the branch plans, the base follows (2026-10-05)', () => {
  const reach = { hands: 'browser', origin: 'http://127.0.0.1:5173', goal: 'In this app, go to where this change can be seen' };
  const use = { ...reach, goal: 'On this page, show this change working' };
  const flow = (steps: readonly PlanStep[]) => ({ start: 'http://127.0.0.1:5173/', steps, prints: steps.map(() => null), requests: [] });

  it('keeps what the branch side ran for this film alone, by its goal, its addresses moved to the port the base side came up on', () => {
    const film = filmFlows();
    film.flows.put(reach, flow([{ step: 'navigate', url: 'http://127.0.0.1:5173/orders?tab=all' }, { step: 'wait', signal: 'idle' }]));
    film.flows.put(use, flow([{ step: 'click', role: 'tab', name: 'Pending' }]));
    expect(film.flows.get({ ...reach, origin: 'http://127.0.0.1:6001' })?.steps[0]).toEqual({ step: 'navigate', url: 'http://127.0.0.1:6001/orders?tab=all' });
    expect(film.flows.get(use)?.steps).toEqual([{ step: 'click', role: 'tab', name: 'Pending' }]);
    // The base side renewing a flow it ran is no new step for the PR to list.
    film.flows.put(use, flow([{ step: 'click', role: 'tab', name: 'Done' }]));
    expect(film.walked().map((x) => x.step)).toEqual(['navigate', 'wait', 'click']);
    expect(filmFlows().flows.get(reach)).toBeNull();
  });

  it('lists the steps filmed under the players — no waits, no step twice running, a path for an address — and none that carry a secret', () => {
    const block = stepsBlock([{ step: 'navigate', url: 'http://127.0.0.1:5173/orders' }, { step: 'wait', signal: 'idle' }, { step: 'click', role: 'tab', name: 'Pending' }, { step: 'click', role: 'tab', name: 'Pending' }, { step: 'type', role: 'textbox', name: 'Search', text: 'ada' }], { onBase: true });
    expect(block.join('\n')).toContain('1. `open /orders`\n2. `click "Pending"`\n3. `type "Search" "ada"`');
    expect(block.join('\n')).not.toContain('](/');
    expect(stepsBlock([{ step: 'type', role: 'textbox', name: 'Key', text: '$API_KEY' }], { onBase: true })).toEqual([]);
    expect(stepsBlock([], { onBase: true })).toEqual([]);
    expect(stepsBlock([{ step: 'click', role: 'tab', name: 'Pending' }], { onBase: false })[0]).toBe('<details><summary>The steps filmed</summary>');
  });

  it('says beside the base\'s player that it walked the same steps, and where they stopped', () => {
    expect(followed({ done: true, why: '' })).toBe(' · the same steps');
    expect(followed({ done: false, why: 'click tab "Pending": no element called "Pending" — tried nothing else in 2 s' })).toBe(' · the same steps — the code before parts at: click tab "Pending": no element called "Pending"');
  });
});

describe('the video reaches the PR', () => {
  const SECTION = videoBlock(['### Before / after', '**Before** — `main`', '![](/tmp/before.mp4)', '**After** — `feat/x`', '![](/tmp/after.mp4)']);

  /** A film that always comes out — or never does — so the PR's own flags and body are what is read. */
  const stubFilm = (took: string[], fails = ''): Filmer => ({
    why: () => Promise.resolve(''),
    take: (w) => {
      took.push(w.branch);
      return Promise.resolve(fails !== '' ? err(fails) : ok({ attach: ['--attach', '/tmp/before.mp4', '--attach', '/tmp/after.mp4'], section: SECTION, line: 'before/after video · $0.01', drop: () => Promise.resolve() }));
    },
  });

  type Opened = { readonly calls: string[][]; readonly took: string[]; readonly said: string; readonly r: Ready; readonly gh: Gh };
  const opened = async (o: { readonly video?: 'auto' | 'ask'; readonly answer?: string; readonly fails?: string; readonly gh?: Said; readonly films?: () => boolean } = {}): Promise<Opened> => {
    const r = await readyTask();
    bareOrigin(r.repo);
    const took: string[] = [];
    keepFilmer(r.repo, stubFilm(took, o.fails), o.films);
    const calls: string[][] = [];
    const card = answering(o.answer ?? 'without');
    const gh = ghSaying('2.101.0', calls, o.gh);
    const said = await prTask({ store: r.store, bus: o.answer === undefined ? createBus() : card.bus, ...(o.answer === undefined ? {} : { asker: card.asker }), gh }, r.repo, r.id, o.video === undefined ? {} : { video: o.video });
    return { calls, took, said: said.ok ? said.value : said.error, r, gh };
  };
  const bodyOf = (call: readonly string[] | undefined): string => call?.[(call.indexOf('--body') + 1)] ?? '';

  it('full-auto attaches both sides, and the body names which is which where each player goes', async () => {
    const { calls, said } = await opened({ video: 'auto' });
    const create = calls.find((c) => c[1] === 'create') ?? [];
    expect(create).toEqual(expect.arrayContaining(['--attach', '/tmp/before.mp4', '/tmp/after.mp4']));
    expect(bodyOf(create)).toContain(SECTION);
    expect(said).toContain('before/after video');
  });

  it('a film that could not be made says why in the PR itself', async () => {
    const { calls, said } = await opened({ video: 'auto', fails: 'after: the change could not be shown' });
    const create = calls.find((c) => c[1] === 'create') ?? [];
    expect(create).not.toContain('--attach');
    expect(bodyOf(create)).toContain('_No before/after video: after: the change could not be shown._');
    expect(said).toContain('no video: after: the change could not be shown');
  });

  it('a second /pr keeps the players GitHub already put in the body', async () => {
    const first = await opened({ video: 'auto' });
    expect(first.said).toContain('opened PR #3');
    // GitHub replaces upload links with players on the same remote PR; retain its identity and head.
    const players = 'x <!-- briefy:video -->\n\nplayers\n\n<!-- /briefy:video --> y';
    expect((await first.gh(first.r.repo, ['pr', 'edit', '3', '--body', players])).ok).toBe(true);
    const before = first.calls.length;
    const again = await prTask({ store: first.r.store, bus: createBus(), gh: first.gh }, first.r.repo, first.r.id);
    expect(again.ok && again.value).toContain('updated PR #3');
    const updates = first.calls.slice(before);
    expect(updates.filter((c) => c[1] === 'create')).toHaveLength(0);
    expect(updates.filter((c) => c[1] === 'edit')).toHaveLength(1);
    expect(bodyOf(updates.find((c) => c[1] === 'edit'))).toContain('<!-- briefy:video -->\n\nplayers\n\n<!-- /briefy:video -->');
  });

  it('an upload that failed still keeps the PR it made, and the body says so', async () => {
    const pr = JSON.stringify([{ number: 3, url: 'https://github.com/o/r/pull/3', baseRefName: 'main' }]);
    const { calls, said, r } = await opened({ video: 'auto', gh: { create: err('failed to upload after.mp4'), committed: true, lists: ['[]', pr] } });
    expect(said).toContain('opened PR #3');
    expect(said).toContain('no video: the upload failed — failed to upload after.mp4');
    expect(bodyOf(calls.find((c) => c[1] === 'edit'))).toContain('_No before/after video: the upload failed');
    expect(r.store.prOf(r.id).ok).toBe(true);
  });

  it('a typed /pr asks, and "without" films nothing', async () => {
    const { calls, took } = await opened({ answer: 'without' });
    expect(took).toHaveLength(0);
    expect(calls.find((c) => c[1] === 'create')).not.toContain('--attach');
  });

  it('"with video" films it', async () => {
    const { took } = await opened({ answer: 'with video' });
    expect(took).toHaveLength(1);
  });

  // The person's switch (`/settings films off`, `core/config.ts featureOn`): read each time a film would start.
  it('films nothing while PR films are off: full-auto attaches none, a typed /pr is offered none, and on again it films', async () => {
    let on = false;
    const auto = await opened({ video: 'auto', films: () => on });
    expect(auto.took).toHaveLength(0);
    expect(auto.calls.find((c) => c[1] === 'create')).not.toContain('--attach');
    expect(auto.said).toContain('opened PR #3');
    expect(auto.said).not.toContain('video');
    expect(filmerFor(auto.r.repo)).toBeNull();
    const typed = await opened({ answer: 'with video', films: () => on });
    expect(typed.took).toHaveLength(0);
    on = true;
    expect(filmerFor(typed.r.repo)).not.toBeNull();
    expect((await opened({ video: 'auto', films: () => on })).took).toHaveLength(1);
  });
});

describe('the boot', () => {
  it('keeps a filmer under the repo its task rows carry — the one `/pr`, full-auto and a fix look up', async () => {
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: null });
    const filed = b.store.addTask('a change', 'implement');
    const repo = filed.ok ? (board(b.store, filed.value)?.repo ?? '') : '';
    expect(repo).not.toBe('');
    expect(await filmerFor(repo)?.why('HEAD', 'HEAD')).toContain('nothing to see');
    await b.stop();
  });

  it('reads the switch at the production filmer and refuses a CLI without screenshot tools before acquiring it', async () => {
    const switchOn = vi.spyOn(config, 'ownCallsInWorkers').mockReturnValue(true);
    onTestFinished(() => { switchOn.mockRestore(); });
    const once = vi.fn(() => Promise.resolve(ok('no supporting call should run')));
    const adapter = quietWorker();
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [{ ...adapter, capability: { ...adapter.capability, id: 'gemini' } }], preferred: null, once });
    onTestFinished(() => b.stop());
    const filed = b.store.addTask('show this change', 'implement');
    if (!filed.ok) throw filed.error;
    expect(fakeDone(b.store, filed.value, { branch: 'HEAD' }).ok).toBe(true);
    const repo = board(b.store, filed.value)?.repo ?? '';
    const result = await filmerFor(repo)?.take({ id: filed.value, branch: 'HEAD', base: 'main', line: 'show this change' });
    expect(result?.ok === false ? result.error : '').toContain('cannot film in gemini: its tool loop cannot receive screenshots');
    expect(once).toHaveBeenCalledTimes(0);
  });
});
