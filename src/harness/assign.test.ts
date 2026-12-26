// A9: every finished task already recorded which adapter ran it and how it ended, and nothing read those rows
// back — the learning wire was built at both ends and connected at neither (R29). This is the reading half; the
// ordering itself is E28's subject.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { adapterOf, bootScriptedMany, mustBoot, NO_AUTH, quietWorker, quotaStub, reportEvent, runOne, taskState } from '../evals/kit.js';
import { createAssign, successRate, tasksHere, type Assign, type AssignOptions, type AssignTask, type Policy } from './assign.js';
import { asking, serveDiscovery } from './discovery.js';
import { freshStore, held, savedConfig } from './fixture.js';
import { clearRole, commandNamed, formOf } from '../core/commands.js';
import { createBus } from '../core/events.js';
import { discovered, EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { KEYS, useKeyRing } from '../providers/keys.js';
import { codexAdapterFor } from '../workers/codex.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { useOpenaiToken } from '../workers/openai-plan.js';
import { fixLineOf } from './fix-line.js';
import type { WorkerModel } from './worker-model.js';
import type { Mode } from '../core/intent.js';
import { asAdapterId, familyOfAdapter, NO_CONTROLS, type AdapterId, type Capability, type WorkerAdapter } from '../workers/adapter.js';
import type { Quota } from './quota.js';
import type { RepoPolicy } from './light.js';
import { roleRunsSaid, type Role } from './roles.js';
import { onHost } from '../workers/jail-fixture.js';
import { fakeDone } from './completion-fixture.js';

const row = (adapter: string | null, state: string, repo = '/r'): { readonly adapter: string | null; readonly state: string; readonly repo: string | null } => ({ adapter, state, repo });
const outcomesFrom = (rows: readonly ReturnType<typeof row>[], repo: string) => {
  const store = freshStore();
  for (const [i, row] of rows.entries()) {
    store.ensureTask(String(i), 'outcome', 'implement');
    const { state, ...metadata } = row;
    expect((state === 'done' ? fakeDone(store, String(i), metadata) : store.updateTask(String(i), row)).ok).toBe(true);
  }
  const out = store.taskOutcomes(repo);
  store.close();
  if (!out.ok) throw out.error;
  return out.value;
};

// 2026-11-27: the new-task box read only keys, so a machine signed in to its coding CLI and nothing else was told Briefy
// "needs a key". The daemon now says whether a filed task has a worker, and says nothing where it cannot know.
describe('whether a task filed here has a worker', () => {
  const ranks = (placed: number): Pick<Assign, 'rank'> => ({ rank: () => Array.from({ length: placed }, () => ({ adapter: 'codex', model: null })) });

  it('is said with a pool: yes where one would take it, no where none would', () => {
    expect([tasksHere({ assign: ranks(1) }), tasksHere({ assign: ranks(0) })]).toEqual([{ tasks: true }, { tasks: false }]);
  });

  it('is not said with no pool: the box keeps its own rule there', () => {
    expect(tasksHere({ assign: null })).toEqual({});
  });
});

describe('what this repo has seen an adapter do', () => {
  it('counts done and merged as done, failed as failed', () => {
    const seen = outcomesFrom([row('codex', 'done'), row('codex', 'merged'), row('codex', 'failed')], '/r');
    expect(seen.get('codex')).toEqual({ done: 2, failed: 1 });
  });

  it('is scoped to this repo — another repo teaches this one nothing', () => {
    const seen = outcomesFrom([row('codex', 'done', '/other'), row('codex', 'done', '/r')], '/r');
    expect(seen.get('codex')?.done).toBe(1);
  });

  it('ignores rows with no adapter and states still in flight', () => {
    const seen = outcomesFrom([{ adapter: null, state: 'done', repo: '/r' }, row('codex', 'running')], '/r');
    expect(seen.size).toBe(0);
  });
});

// Step 3 of the learning plan (2026-10-06): the measured rung ranked by finished count, so the adapter run most stayed
// first however often it failed. It ranks by a smoothed success rate now, still below the pins and the family rule.
describe('the measured rung', () => {
  it('reads success smoothed: two of two is not taken for better than nine of ten', () => {
    expect(successRate({ done: 9, failed: 1 })).toBeGreaterThan(successRate({ done: 2, failed: 0 }));
    expect(successRate({ done: 0, failed: 0 })).toBe(0.5);
  });

  it('puts the adapter likeliest to finish first, not the one run most', () => {
    const run = (outcomes: ReadonlyMap<AdapterId, { done: number; failed: number }>): string => {
      const assign = createAssign({ adapters: [VENDOR, LIGHT], quota: quotaOf(), outcomes: () => new Map(outcomes), saved: { policy: 'balanced', pin: '' }, save: () => Promise.resolve(), repoPolicy: () => 'balanced', chosen: () => ({}), front: () => '', fronts: () => [] });
      return assign.roles().find((r) => r.role === 'worker')?.model ?? '';
    };
    // Codex finished more, and failed half of what it was given; the light worker finished every one.
    expect(run(new Map([['codex', { done: 9, failed: 9 }], ['raw-ollama', { done: 4, failed: 0 }]]))).toContain('raw-ollama');
    expect(run(new Map([['codex', { done: 9, failed: 0 }], ['raw-ollama', { done: 4, failed: 0 }]]))).toContain('codex');
  });

  // Task row 125: a measurement is Briefy's word, so it never puts your API key to work — only you do.
  it('never measures your key into the worker’s seat', () => {
    const assign = createAssign({ adapters: [VENDOR, KEYED], quota: quotaOf(), outcomes: () => new Map([['codex', { done: 1, failed: 9 }], ['raw-openai', { done: 9, failed: 0 }]]), saved: { policy: 'balanced', pin: '' }, save: () => Promise.resolve(), repoPolicy: () => 'balanced', chosen: () => ({}), front: () => '', fronts: () => [] });
    expect(assign.roles().find((r) => r.role === 'worker')?.model ?? '').not.toContain('raw-openai');
  });
});

// P16: the light placement. Briefy's own worker goes first where the repo asks for `policy: light`; the vendor's keeps
// everything else, whatever files a spec names — and the reason the row shows says what earned it, or `light` is an
// adjective.
const capabilityOf = (id: AdapterId, over: Partial<Capability> = {}): Capability => ({
  id,
  controls: NO_CONTROLS,
  window: 200_000,
  toolReliability: 'high',
  structuredOutput: true,
  cacheSemantics: 'automatic',
  rulesFile: 'AGENTS.md',
  quota: 'plan',
  bootMs: 0,
  network: 'daemon',
  screen: 'stream',
  attach: false,
  models: [],
  ...over,
});

/** Declared, never spawned: the ranking is a table, and this reads the table. */
const declared = (id: AdapterId, over: Partial<Capability> = {}): WorkerAdapter => ({
  capability: capabilityOf(id, over),
  spawn: () => {
    throw new Error('the ranking never spawns');
  },
});

const quotaOf = (load: Readonly<Record<string, number>> = {}): Quota => quotaStub({ load: (id) => load[id] ?? 0, reason: () => '' });

const VENDOR = declared('codex', { bootMs: 9000, screen: 'pty', attach: true });
/** Briefy's own worker on this machine: free, so light may put it first. */
const LIGHT = declared('raw-ollama');
/** Briefy's own worker on an API key: billed, so only a role that names it puts it first (task row 109). */
const KEYED = declared('raw-openai', { quota: 'api' });

/** A placement with nothing saved, nothing measured and no front: each test says only what it is about. */
const optionsOf = (over: Partial<AssignOptions> & Pick<AssignOptions, 'adapters'>): AssignOptions => ({
  quota: quotaOf(),
  outcomes: () => new Map(),
  saved: { policy: 'balanced', pin: '' },
  save: () => Promise.resolve(),
  repoPolicy: () => 'balanced',
  chosen: () => ({}),
  front: () => '',
  fronts: () => [],
  ...over,
});

const assignOf = (adapters: readonly [WorkerAdapter, ...WorkerAdapter[]], policy: RepoPolicy = 'balanced', load: Readonly<Record<string, number>> = {}, chosen: Readonly<Partial<Record<Role, string>>> = {}): Assign =>
  createAssign(optionsOf({ adapters, quota: quotaOf(load), repoPolicy: () => policy, chosen: () => chosen }));

const SMALL = 'rename the export in src/harness/light.ts and its one call in src/harness/assign.ts';
const LARGE = 'rework the placement across src/harness/assign.ts, src/harness/light.ts, src/harness/boot.ts and src/harness/tasks.ts';
/** A spec no light worker takes under any policy: its jail has no network. */
const OUTWARD = 'rework the placement in src/harness/assign.ts, then check it on https://staging.example';

const taskOf = (spec: string, mode: Mode = 'implement'): AssignTask => ({ taskId: '1', mode, spec });

// F-e28 ledger — E28/A6/A9, task row 125, audit 2026-10-22. Each original
// CASES.name, load, policy, pin, against/front and exact reason below maps to
// "E28 assignment table > $name"; "a measured outcome is cited" keeps both
// 3/4 outcomes and the no-history negative. The original "on the row" execution
// maps to "on the row" below: all three original capabilities, e28-live input,
// API task pin, real boot/run and done/started-reason predicates survive.
// E70 also reads the chosen worker's reason off task.started; S-e70 and host
// proof remain pending, so the original E28 execution and registrations stay.
// Existing quota reason/refusal and all placement/model regressions survive.
describe('E28 assignment table', () => {
  type Settings = { readonly policy?: Policy; readonly pin?: readonly [string, string]; readonly against?: AdapterId; readonly front?: AdapterId };
  const cases: readonly (readonly [string, Readonly<Record<string, number>>, AdapterId, string, Settings?])[] = [
    ['headroom decides', { codex: 0.8, 'raw-ollama': 0.1 }, 'raw-ollama', 'unused in the window'],
    ['the busier one waits', { codex: 0.1, 'raw-ollama': 0.9 }, 'codex', 'headroom 20%'],
    ['a refused route waits for the owner', { codex: Number.POSITIVE_INFINITY, 'raw-ollama': 0.9 }, 'codex', 'headroom 20%'],
    ['your key takes no work you did not give it', { codex: Number.POSITIVE_INFINITY, 'raw-ollama': Number.POSITIVE_INFINITY, 'raw-openai': 0 }, 'codex', 'headroom 20%'],
    ['a pin beats better headroom', { codex: 0.9, 'raw-ollama': 0.1 }, 'codex', 'worker: pinned to this task · headroom 20%', { pin: ['1', 'codex'] }],
    ['a repo pin holds for every task', { codex: 0.9, 'raw-ollama': 0.1 }, 'codex', 'worker: pinned for this repo · headroom 20%', { pin: ['repo', 'codex'] }],
    ['plan-only demotes the paid path', { codex: 0.9, 'raw-openai': 0.1 }, 'raw-openai', 'worker: follows the model you chose · policy plan-only · unused in the window', { policy: 'plan-only', front: 'raw-openai' }],
    ['fastest takes the quickest to boot', { codex: 0.1, 'raw-ollama': 0.9 }, 'raw-ollama', 'policy fastest · unused in the window', { policy: 'fastest' }],
    ['a review stays in the family it reviews', { codex: 0.1, 'raw-openai': 0.9 }, 'codex', 'reviewer: follows the model you chose · headroom 20%', { against: 'codex' }],
    ['a review ignores a pin on the task it reviews', { codex: 0.1, 'raw-openai': 0.9 }, 'codex', 'reviewer: follows the model you chose · headroom 20%', { pin: ['1', 'raw-openai'], against: 'codex' }],
    ['the model you chose decides over headroom alone', { codex: 0.1, 'raw-openai': 0.9 }, 'raw-openai', 'worker: follows the model you chose · unused in the window', { front: 'raw-openai' }],
    ['a pin still wins over the model you chose', { codex: 0.9, 'raw-openai': 0.1 }, 'codex', 'worker: pinned to this task · headroom 20%', { pin: ['1', 'codex'], front: 'raw-openai' }],
  ];
  const ranked = (load: Readonly<Record<string, number>>, settings: Settings = {}, outcomes = new Map<AdapterId, { done: number; failed: number }>()): Assign =>
    createAssign(optionsOf({ adapters: [declared('codex', { window: 100_000, cacheSemantics: 'hidden', bootMs: 9000 }), declared('raw-ollama', { window: 100_000 }), declared('raw-openai', { quota: 'api' })],
      quota: quotaStub({ load: (id) => load[id] ?? 0, reason: (id) => id === 'codex' ? 'headroom 20%' : 'unused in the window' }),
      saved: { policy: settings.policy ?? 'balanced', pin: '' }, outcomes: () => outcomes,
      front: () => settings.front === undefined ? '' : `${familyOfAdapter(settings.front) ?? settings.front}:a-model` }));
  it.each(cases.map(([name, load, want, reason, settings = {}]) => ({ name, load, want, reason, settings })))('$name', ({ load, want, reason, settings }) => {
    const assign = ranked(load, settings);
    if (settings.pin !== undefined) assign.pin(...settings.pin);
    const task: AssignTask = { taskId: '1', mode: settings.against === undefined ? 'implement' : 'review', ...(settings.against === undefined ? {} : { against: settings.against }) };
    const actual = assign.rank(task).map((p) => p.adapter);
    expect(actual[0]).toBe(want);
    expect(assign.reason(want, task)).toBe(reason);
    const eligible = want === 'raw-openai' ? ['raw-openai', 'raw-ollama'] : load['codex'] === Number.POSITIVE_INFINITY ? ['codex'] : ['codex', 'raw-ollama'];
    expect(actual.filter((id) => !eligible.includes(id))).toEqual([]);
    expect(actual.includes('raw-openai')).toBe(want === 'raw-openai');
  });
  it('answers a repo pin with the worker choice that outranks it, and the command that clears that choice', () => {
    const assign = createAssign(optionsOf({ adapters: [declared('codex'), LIGHT], chosen: () => ({ worker: 'raw-ollama' }) }));
    expect(assign.pin('repo', 'codex')).toEqual({ ok: true, value: 'this repo is pinned to codex — /role worker raw-ollama outranks it until /role worker clear' });
    expect(formOf(commandNamed('/role') ?? { name: '', args: '', takes: [], help: '', group: 'model' }, clearRole('worker').split(' ').slice(1))).not.toBeNull();
  });
  // The first task spent on the CLI and finished nothing, as one ended by your no on its card does.
  it('keeps the next task on the CLI answering you after one that did not finish', () => {
    const plan = KEYS[0]?.plan, id = asAdapterId(plan?.adapter ?? '');
    if (plan === undefined || id === null) throw new Error('an installed CLI answers the chat');
    const placed = (load: number, outcomes: ReadonlyMap<AdapterId, { done: number; failed: number }>) => {
      const assign = createAssign(optionsOf({ adapters: [declared(id), LIGHT], quota: quotaOf({ [id]: load }), outcomes: () => outcomes, front: () => `${plan.installed.family}:cli` }));
      return { order: assign.rank(taskOf(SMALL)), row: assign.roles().find((r) => r.role === 'worker') };
    };
    const after = placed(0.3, new Map([[id, { done: 0, failed: 1 }]]));
    expect(after).toEqual(placed(0, new Map()));
    expect([after.order[0]?.adapter, after.row?.by, after.row?.why]).toEqual([id, 'follows the model you chose', 'the family answering you, on the model its CLI is set to']);
  });
  // The installed CLI's own login runs no task, so its chat names a worker only through the plan Briefy holds.
  describe('a chat on installed Codex', () => {
    const other = asAdapterId(KEYS.find((k) => k.plan.adapter !== 'codex')?.plan.adapter ?? '');
    if (other === null) throw new Error('another installed CLI runs tasks');
    const OTHER = declared(other, { models: ['x-one'] }), CODEX = declared('codex', { models: ['gpt-a', 'gpt-b'] });
    afterEach(() => { useKeyRing(null); });
    const on = (o: { readonly plan: boolean }, over: Partial<AssignOptions> = {}): Assign => {
      useKeyRing({ sealed: () => (o.plan ? null : 'sk-kept-in-briefy-0123456789'), off: () => false, plan: () => o.plan });
      return createAssign(optionsOf({ adapters: [OTHER, CODEX], front: () => 'codex-native-thread:cli', ...over }));
    };
    const first = (assign: Assign): string | undefined => assign.rank(taskOf(LARGE))[0]?.adapter;
    const said = (assign: Assign): string => assign.roles().flatMap((r, _i, rows) => (r.role === 'worker' ? [roleRunsSaid(r, rows)] : [])).join('\n');

    it('is followed by the worker on the ChatGPT plan, and the reviewer stays off the writer’s model', () => {
      const assign = on({ plan: true });
      expect(first(assign)).toBe('codex');
      expect(said(assign)).toBe('worker: its own default model — the same as your chat');
      expect(assign.roles().find((r) => r.role === 'worker')?.why).toBe('the family answering you, on the model its CLI is set to');
      expect(assign.roles().find((r) => r.role === 'reviewer')?.model).toBe('codex:gpt-a');
    });

    it('is not followed onto an OpenAI key, which runs only what the user puts on it', () => {
      const assign = on({ plan: false });
      expect(assign.rank(taskOf(LARGE)).map((p) => p.adapter)).toEqual([other]);
      expect(said(assign)).toMatch(/^worker: /u);
      expect(said(assign)).not.toContain('the same as your chat');
      expect(first(on({ plan: false }, { chosen: () => ({ worker: 'codex' }) }))).toBe('codex');
    });

    it('gives way to a chosen worker, a repo pin and a task pin', () => {
      expect(first(on({ plan: true }, { chosen: () => ({ worker: `${other}:x-one` }) }))).toBe(other);
      expect(first(on({ plan: true }, { saved: { policy: 'balanced', pin: other } }))).toBe(other);
      const pinned = on({ plan: true });
      expect(pinned.pin('1', other).ok).toBe(true);
      expect(first(pinned)).toBe(other);
    });
  });

  // One Codex worker runs on the plan or on a key, and either can come or go while the daemon runs.
  describe('Codex, by what pays for it now', () => {
    const KEY = 'sk-kept-in-briefy-0123456789';
    const pays = (o: { readonly plan?: 'held' | 'lapsed'; readonly key?: boolean }): void => {
      useKeyRing({ sealed: (door) => (o.key === true && door === 'api-key:openai' ? KEY : null), off: () => false, plan: () => o.plan !== undefined });
      useOpenaiToken({ token: () => Promise.resolve(null), held: () => o.plan !== undefined, lapsed: () => o.plan === 'lapsed' });
    };
    beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', ''); });
    afterEach(() => { useKeyRing(null); useOpenaiToken(null); vi.unstubAllEnvs(); });
    const codex = codexAdapterFor(null);
    const placed = (assign: Assign) => assign.rank(taskOf(LARGE)).map((p) => [p.adapter, p.billed === true]);

    it('takes work nobody chose it for on the plan, held or lapsed, with or without a key, and never on a key alone', () => {
      const alone = createAssign(optionsOf({ adapters: [codex] })), beside = createAssign(optionsOf({ adapters: [codex, LIGHT], outcomes: () => new Map([['codex', { done: 9, failed: 0 }]]) }));
      for (const on of [{ plan: 'held' }, { plan: 'held', key: true }, { plan: 'lapsed', key: true }] as const) {
        pays(on);
        expect(placed(alone)).toEqual([['codex', false]]);
      }
      pays({ key: true });
      expect(placed(alone)).toEqual([]);
      expect(placed(beside)).toEqual([['raw-ollama', false]]);
    });

    it('keeps a user’s choice of it on a key, billed', () => {
      pays({ key: true });
      expect(placed(createAssign(optionsOf({ adapters: [codex, LIGHT], chosen: () => ({ worker: 'codex' }) })))[0]).toEqual(['codex', true]);
      pays({ plan: 'held', key: true });
      expect(placed(createAssign(optionsOf({ adapters: [codex, LIGHT], chosen: () => ({ worker: 'codex' }) })))[0]).toEqual(['codex', false]);
    });

    it('asks before saved work goes onto a key, unless the user chose Codex for its role or put the task there', () => {
      const store = freshStore();
      try {
        const following = createAssign(optionsOf({ store, adapters: [codex, LIGHT] })), chosen = createAssign(optionsOf({ store, adapters: [codex, LIGHT], chosen: () => ({ worker: 'codex' }) }));
        const asks = (assign: Assign, mode: Mode = 'implement', id = '1') => assign.onKey?.({ taskId: id, mode }, 'codex')?.role ?? null;
        store.ensureTask('1', 'build it', 'implement');
        store.updateTask('1', { workerId: 'codex-1', adapter: 'codex' });
        for (const on of [{ plan: 'held', key: true }, { plan: 'lapsed', key: true }] as const) {
          pays(on);
          expect(asks(following)).toBeNull();
        }
        pays({ key: true });
        expect([asks(following), asks(following, 'review'), asks(chosen), asks(chosen, 'review')]).toEqual(['worker', 'reviewer', null, 'reviewer']);
        store.updateTask('1', { taskPin: 'codex' });
        expect(asks(following)).toBeNull();
        store.updateTask('1', { taskPin: '', switchAdapter: 'codex' });
        expect(asks(following)).toBeNull();
        const planned = store.addTaskFrom({ kind: 'goal', ref: '1' }, 'a part of the plan', 'implement');
        if (!planned.ok) throw planned.error;
        store.updateTask(planned.value, { taskPin: 'codex' });
        expect(asks(following, 'implement', planned.value)).toBe('worker');
      } finally { store.close(); }
    });

    it('asks nothing more before a start on Codex a user chose, and still asks before one on a key worker', async () => {
      const on = (id: AdapterId): WorkerAdapter => ({ ...quietWorker(), capability: capabilityOf(id, { quota: 'api' }) });
      const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, adapters: [on('codex'), on('raw-openai')] });
      try {
        await b.front.chooseRole('worker', 'codex');
        expect(b.tasks.billedStart('implement')).toBe(false);
        await b.front.chooseRole('worker', 'raw-openai');
        expect(b.tasks.billedStart('implement')).toBe(true);
      } finally { await b.stop(); }
    });
  });

  it('a measured outcome is cited', () => {
    const measured = ranked({}, {}, new Map([['codex', { done: 3, failed: 1 }]]));
    expect(measured.reason('codex', { taskId: '1', mode: 'run' })).toContain('3/4 done here');
    expect(ranked({}).reason('codex', { taskId: '1', mode: 'run' })).not.toContain('done here');
  });
  onHost('on the row', async () => {
    const capabilities = [
      capabilityOf('codex', { window: 100_000, cacheSemantics: 'hidden', bootMs: 9000 }),
      capabilityOf('raw-ollama', { window: 100_000 }),
      capabilityOf('raw-openai', { quota: 'api' }),
    ];
    const b = await bootScriptedMany(capabilities.map((capability) => adapterOf(
      () => async function* () { yield await Promise.resolve(reportEvent('not spawned in this eval')); },
      capability,
    )));
    const seen: { readonly taskId: string; readonly adapter: string; readonly reason: string }[] = [];
    const off = b.bus.subscribe((e) => {
      if (e.type === 'task.started') seen.push(e);
    });
    try {
      b.store.ensureTask('e28-live', 'add a health endpoint', 'implement');
      b.tasks.pin('e28-live', 'raw-openai');
      await runOne(b, 'e28-live', 'add a health endpoint');
      expect(taskState(b, 'e28-live')).toBe('done');
      expect(seen.map(({ taskId, adapter }) => [taskId, adapter])).toEqual([['e28-live', 'raw-openai']]);
      expect(seen[0]?.reason).toMatch(/^worker: pinned to this task/u);
    } finally {
      off();
      await b.stop();
    }
  });
});

describe('the light placement (P16)', () => {
  it('puts Briefy\'s own worker first where the repo asks for light and nothing reaches outward, and says why', () => {
    const assign = assignOf([VENDOR, LIGHT], 'light');
    const first = assign.rank(taskOf(SMALL))[0];
    expect(first?.adapter).toBe('raw-ollama');
    expect(first?.light).toBe(true);
    expect(assign.reason('raw-ollama', taskOf(SMALL))).toContain('light: the repo asks for policy light, nothing outward');
  });

  // No size guess from the files a spec names: a repo that declares nothing keeps every task on the vendor's worker.
  it('leaves a small spec and a large one alike with the vendor\'s worker under balanced, and says nothing about light', () => {
    const assign = assignOf([VENDOR, LIGHT]);
    for (const spec of [SMALL, LARGE]) {
      const first = assign.rank(taskOf(spec))[0];
      expect([first?.adapter, first?.light]).toEqual(['codex', undefined]);
      expect(assign.reason('codex', taskOf(spec))).not.toContain('light');
    }
  });

  it('keeps saved routes first with fallback placements, even after a login disappears or light work resumes', () => {
    const store = freshStore();
    let adapters: readonly WorkerAdapter[] = [VENDOR, LIGHT, KEYED];
    const assign = createAssign(optionsOf({ store, adapters: () => adapters, chosen: () => ({ worker: 'codex' }), repoPolicy: () => 'light' }));
    try {
      expect(assign.rank(taskOf(SMALL)).map((p) => p.adapter)).toEqual(['raw-ollama', 'codex']);
      expect(assign.rank(taskOf(OUTWARD)).map((p) => p.adapter)).toEqual(['codex', 'raw-ollama']);
      store.ensureTask('1', 'inspect the saved route', 'implement');
      for (const saved of [
        { workerId: 'old-1', adapter: 'codex-native', model: 'saved-model' },
        { taskPin: 'codex-native:saved-model' },
        { switchAdapter: 'codex-native', switchModel: 'saved-model' },
      ]) {
        store.updateTask('1', { workerId: '', adapter: '', model: '', taskPin: '', switchAdapter: '', switchModel: '', ...saved });
        expect(assign.rank(taskOf(OUTWARD))).toEqual([{ adapter: 'codex', model: null }, { adapter: 'raw-ollama', model: null }]);
        expect(assign.reason('codex', taskOf(OUTWARD))).toBe('worker wanted codex-native:saved-model — it could not take this');
      }
      store.updateTask('1', { switchAdapter: '', switchModel: '', workerId: 'old-1', adapter: 'codex', model: 'saved-vendor' });
      expect(assign.rank(taskOf(SMALL))).toEqual([
        { adapter: 'codex', model: 'saved-vendor' },
        { adapter: 'raw-ollama', model: null, light: true },
      ]);
      store.updateTask('1', { adapter: 'raw-ollama', model: 'saved-local' });
      expect(assign.rank(taskOf(SMALL))).toEqual([
        { adapter: 'raw-ollama', model: 'saved-local', light: true },
        { adapter: 'codex', model: null },
      ]);
      adapters = [VENDOR, KEYED];
      expect(assign.rank(taskOf(SMALL))).toEqual([{ adapter: 'codex', model: null }]);
      adapters = [];
      expect(assign.rank(taskOf(SMALL))).toEqual([]);
      adapters = [VENDOR, LIGHT, KEYED];
      store.updateTask('1', { adapter: 'raw-openai', model: 'saved-key' });
      expect(assign.rank(taskOf(OUTWARD))).toEqual([
        { adapter: 'raw-openai', model: 'saved-key', billed: true },
        { adapter: 'codex', model: null },
        { adapter: 'raw-ollama', model: null },
      ]);
    } finally { store.close(); }
  });

  it('has nothing to promote when no light worker is signed in here', () => {
    expect(assignOf([VENDOR], 'light').rank(taskOf(SMALL))[0]?.light).toBeUndefined();
  });

  it('will not promote one the vendor has refused: an adapter with no quota left is not a placement', () => {
    const assign = assignOf([VENDOR, LIGHT], 'light', { 'raw-ollama': Number.POSITIVE_INFINITY });
    expect(assign.rank(taskOf(SMALL))[0]?.adapter).toBe('codex');
  });

  it('never takes a review off the vendor, however small the spec', () => {
    expect(assignOf([VENDOR, LIGHT], 'light').rank(taskOf(SMALL, 'review'))[0]?.light).toBeUndefined();
  });

  it('obeys the repo: full and balanced keep the vendor, light takes a spec that names no file', () => {
    expect(assignOf([VENDOR, LIGHT], 'full').rank(taskOf(SMALL))[0]?.light).toBeUndefined();
    expect(assignOf([VENDOR, LIGHT], 'balanced').rank(taskOf(SMALL))[0]?.light).toBeUndefined();
    expect(assignOf([VENDOR, LIGHT], 'light').rank(taskOf('tidy the module'))[0]?.light).toBe(true);
  });

  it('never puts a key in front by itself (task row 109): a small task stays on your plan until a role picks the key', () => {
    const assign = assignOf([VENDOR, KEYED], 'light');
    expect(assign.rank(taskOf(SMALL))[0]?.adapter).toBe('codex');
    expect(assign.rank(taskOf(SMALL)).some((p) => p.light === true)).toBe(false);
  });

  // Task row 125: your plan out, a key at hand — the task waits; it never moves to your key unless you put it there.
  it('never places a task on your key by itself, even with your plan out — only where you named it', () => {
    expect(assignOf([VENDOR, KEYED], 'balanced', { codex: Number.POSITIVE_INFINITY }).rank(taskOf(LARGE)).map((p) => p.adapter)).toEqual(['codex']);
    expect(assignOf([VENDOR, KEYED], 'balanced', { codex: Number.POSITIVE_INFINITY }, { worker: 'raw-openai' }).rank(taskOf(LARGE))[0]?.adapter).toBe('raw-openai');
  });

  it('keeps a refused subscription on its chosen login until the owner selects another', () => {
    const other = declared('gemini');
    for (const load of [0, Number.POSITIVE_INFINITY]) {
      const assign = assignOf([VENDOR, other, KEYED], 'balanced', { codex: load }, { worker: 'codex' });
      expect(assign.rank(taskOf(LARGE)).map((p) => p.adapter)).toEqual(['codex']);
    }
    const changed = assignOf([VENDOR, other, KEYED], 'balanced', { codex: Number.POSITIVE_INFINITY }, { worker: 'gemini' });
    expect(changed.rank(taskOf(LARGE)).map((p) => p.adapter)).toEqual(['gemini']);
  });

  // S115: the day's dollars hold a task that could land on a key, and a task on plans alone only on what they billed.
  it('marks the placement that bills your key, and no other', () => {
    const placed = assignOf([VENDOR, KEYED], 'balanced', {}, { worker: 'raw-openai' }).rank(taskOf(LARGE));
    expect(placed.map((p) => [p.adapter, p.billed ?? false]).toSorted()).toEqual([['raw-openai', true]]);
  });

  it('runs light on the key the worker role names', () => {
    const first = assignOf([VENDOR, KEYED], 'light', {}, { worker: 'raw-openai' }).rank(taskOf(SMALL))[0];
    expect(first).toMatchObject({ adapter: 'raw-openai', light: true });
  });
});


// The worker model: a task is placed on your own model whatever its spec says of its size, a review on the middle
// line, and the placement carries the model the row names. Made-up models (R18).
describe('the worker model a task is placed on', () => {
  const OPUS = 'x-opus-5-5', SONNET = 'x-sonnet-5', HAIKU = 'x-haiku-5-5';
  const PLAN = declared('codex', { models: [OPUS, SONNET, HAIKU] });
  const front = `${familyOfAdapter('codex') ?? 'codex'}:${HAIKU}`;
  const placed = (spec: string, o: { readonly mode?: Mode; readonly pick?: WorkerModel } = {}): string | null | undefined =>
    createAssign(optionsOf({ adapters: [PLAN], repoPolicy: () => 'full', front: () => front, fronts: () => [front], ...(o.pick === undefined ? {} : { workerModel: () => o.pick ?? 'auto' }) }))
      .rank({ ...taskOf(spec, o.mode), ...(o.mode === 'review' ? { against: `codex:${OPUS}` } : {}) })[0]?.model;
  const sized = (size: string): string => `change it\nSpec:\nSize: ${size}`;

  it('places work of every size, and a fix round, on the model answering you, with no guess from its spec', () => {
    const fix = fixLineOf({ id: '3', brief: sized('large') }, [{ path: 'a.ts', line: 1, severity: 'must-fix', claim: 'wrong' }]);
    expect([sized('trivial'), sized('small'), sized('large'), LARGE, fix].map((spec) => placed(spec))).toEqual([HAIKU, HAIKU, HAIKU, HAIKU, HAIKU]);
  });

  it('places a review on sonnet', () => {
    expect(placed(sized('small'), { mode: 'review' })).toBe(SONNET);
    expect(placed(sized('large'), { mode: 'review' })).toBe(SONNET);
  });

  it('places an explicit pick whatever the size says', () => {
    expect(placed(sized('large'), { pick: 'sonnet' })).toBe(SONNET);
    expect(placed(sized('large'), { pick: 'haiku' })).toBe(HAIKU);
    expect(placed(sized('trivial'), { pick: 'opus' })).toBe(OPUS);
  });
});

// 2026-11-16: a goal resumed at boot placed its next task before the boot's ask of the sign-ins went out, and a pin the
// kept list lacked ran on the model it fell back to.
// A chosen worker that is gone, with nothing else named for the role: the table's row named no model, so no card was
// asked and the task ran on the first worker signed in, without a word.
describe('a role choice this machine no longer has', () => {
  const GONE = 'gone-cli:big';
  const lostOn = (over: Partial<AssignOptions> = {}): ReturnType<NonNullable<Assign['lost']>> =>
    createAssign(optionsOf({ adapters: [VENDOR], chosen: () => ({ worker: GONE }), ...over })).lost?.(taskOf(LARGE)) ?? null;

  it('is a move to ask about, naming the route that will run, where the table named none of its own', () => {
    expect(lostOn()).toMatchObject({ role: 'worker', by: 'fell back', model: 'codex', why: `${GONE} is not installed any more` });
  });

  it('is the same move where the table does name one, and none where the choice is here or nothing can run', () => {
    expect(lostOn({ saved: { policy: 'balanced', pin: 'codex' } })).toMatchObject({ by: 'fell back', model: 'codex' });
    expect(lostOn({ chosen: () => ({ worker: 'codex' }) })).toBeNull();
    expect(lostOn({ chosen: () => ({}) })).toBeNull();
    expect(lostOn({ adapters: [KEYED] })).toBeNull();
  });
});

describe('a task whose pin the kept list lacks', () => {
  onHost('waits for the boot’s one ask about the pin, and is placed on the pin', async () => {
    const offered = JSON.stringify({ models: [{ slug: 'gpt-6-astra', visibility: 'list', priority: 1 }, { slug: 'gpt-5.6-luna', visibility: 'list', priority: 2 }] });
    const door = held(offered);
    const unasked = (): Promise<never> => Promise.reject(new Error('only the one list door is asked here'));
    setCatalog({ at: new Date().toISOString(), families: { 'codex-thread': ['gpt-5.6-luna'] } });
    // The vendor's worker reads its models off the live list, as `workers/codex.ts` does.
    const codex: Capability = { ...capabilityOf('codex'), get models() { return discovered('codex-thread'); } };
    const b = await bootScriptedMany([adapterOf(() => async function* () { yield await Promise.resolve(reportEvent('placed')); }, codex)]);
    const pin = 'codex:gpt-6-astra';
    const models = asking({ auth: NO_AUTH, bus: createBus(), file: join(await tempDir(), 'models.json'), log: () => undefined, probes: { pick: () => Promise.resolve(null), session: unasked, codex: door.call, messagesKey: unasked, responsesKey: unasked }, picks: savedConfig({ roles: { [b.folder]: { worker: pin } } }) });
    // The daemon's refresher, with what each pick asked it.
    const fits: (readonly string[])[] = [];
    const stop = serveDiscovery({ ...models, fit: (wanted) => { fits.push(wanted); return models.fit(wanted); } });
    const started: string[] = [];
    const off = b.bus.subscribe((e) => { if (e.type === 'task.started' && e.taskId === 'p1') started.push(`${e.adapter}:${e.model ?? ''}`); });
    try {
      await b.front.chooseRole('worker', pin);
      // The boot's ask, out and not yet answered.
      models.now();
      b.store.ensureTask('p1', 'add a health endpoint', 'implement');
      const ran = runOne(b, 'p1', 'add a health endpoint');
      await expect.poll(() => fits).toEqual([[pin]]);
      expect(started).toEqual([]);
      door.land();
      await ran;
      expect(started).toEqual([pin]);
      expect(door.calls()).toBe(1);
    } finally {
      off();
      stop();
      setCatalog(EMPTY_CATALOG);
      await b.stop();
    }
  });
});
