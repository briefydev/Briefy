// What the owner saw on 2026-09-16: the picker drew the dated rows while the plan login's own catalog had more
// ("i see missing astra and other models"). The front is built before discovery lands — that is the boot — so
// the proof is a front that already exists listing the new row once the refresh has landed, and the bus
// carrying the event an open client redraws on (R29), and the file the next daemon opens from (R1).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { NO_AUTH } from '../evals/scripted.js';
import { catalog, discovered, EMPTY_CATALOG, keepCatalog, setCatalog, type Catalog } from '../providers/catalog.js';
import type { Probes } from '../providers/discover.js';
import { tempDir } from '../workers/fixture.js';
import { bootFront, type Booted } from './boot.js';
import { asking, fitDiscovered, keepEndpoint, landOne, loadDiscovered, refreshDiscovered, serveDiscovery, STALE_MS, type Asking } from './discovery.js';
import { KEYS } from '../providers/keys.js';
import { held, recording, savedConfig, turnText } from './fixture.js';
import type { Picks } from './model-moves.js';
import { roleRows } from './roles.js';
import * as providers from '../providers/index.js';
import { offlineCandidate } from '../providers/offline.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { endpointsNow, NOTHING_SIGNED_IN, setEndpoints, type AuthStatus } from '../providers/auth.js';
import { candidates, OWN_CLI_CHAT } from '../providers/index.js';
import { chooseFront } from '../providers/front.js';

/** `codex debug models`, cut to what is read: the owner's catalog, with the row the picker was missing. */
const CATALOG = JSON.stringify({ models: [{ slug: 'gpt-6-astra', visibility: 'list', priority: 1 }, { slug: 'gpt-reserve', visibility: 'hide', priority: 3 }, { slug: 'gpt-5.6-luna', visibility: 'list', priority: 8 }] });
const never = (): Promise<never> => Promise.reject(new Error('not asked'));
const PROBES: Probes = { pick: () => Promise.resolve(null), session: never, codex: () => Promise.resolve(CATALOG), messagesKey: never, responsesKey: never };

/** A front on the one plan login `NO_AUTH` has (or `auth`), from whatever the catalog file says right now — the boot. */
const bootedFrom = async (file: string, auth: AuthStatus = NO_AUTH): Promise<Booted> => {
  await loadDiscovered(file);
  const booted = await bootFront({ cwd: await tempDir(), db: ':memory:', auth, preferred: null });
  if (!booted.ok) throw new Error(booted.error);
  return booted.value;
};

describe('discovery around the boot', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    setCatalog(EMPTY_CATALOG);
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });
  const scratch = async (): Promise<string> => {
    const dir = await tempDir();
    dirs.push(dir);
    return join(dir, 'models.json');
  };

  it('loads the pinned native catalog before choosing a first front, without asking another login or changing the pick', async () => {
    const file = await scratch();
    const previous = { at: 'before', families: { 'codex-thread': ['gpt-5.6-luna'] }, bins: { codex: '/kept/codex' }, facts: { 'gpt-5.6-luna': { efforts: ['high'], fast: true } } } as const;
    await keepCatalog(file, previous);
    const auth = { ...NOTHING_SIGNED_IN, nativeCodex: ok({ command: '/not-run', args: [] }) };
    const ctx = { prefix: '', cwd: '/tmp', tools: [], dispatch: never };
    const preferred = 'codex-native-thread:gpt-6.1-sol';
    let asks = 0;
    const probes: Probes = { pick: () => Promise.resolve(null), session: never, codex: never, messagesKey: never, responsesKey: never, nativeCodex: () => { asks += 1; return Promise.resolve(JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] }] })); } };
    const heard = recording();
    const load = { auth, probes, bus: heard.bus, log: () => undefined };
    for (let boot = 0; boot < 2; boot += 1) {
      setCatalog(EMPTY_CATALOG);
      await loadDiscovered(file, load);
      expect(chooseFront(candidates(auth, ctx), preferred)?.candidate.id).toBe(preferred);
      expect(asks).toBe(1);
    }
    expect(chooseFront(candidates(auth, ctx), 'codex-native-thread:gpt-missing')).toBeNull();
    // One door's answer is not the sign-ins': the day they were asked stays, so a list they never answered is asked.
    expect(catalog()).toMatchObject({ at: previous.at, families: { ...previous.families, 'codex-native-thread': ['gpt-6.1-sol'] }, bins: previous.bins, facts: { ...previous.facts, 'gpt-6.1-sol': { efforts: ['high'], fast: false } } });
    expect(heard.seen.map((e) => e.type)).toEqual(['models.discovered']);
    await loadDiscovered(file, { ...load, auth: NOTHING_SIGNED_IN });
    expect(asks).toBe(1);
  });

  it('a pick on a model the login answered without moves to its line’s newest, saved, logged and said once (row 63)', async () => {
    const picks = savedConfig({ front: 'codex-thread:gpt-5.5', roles: { '': { worker: 'codex:gpt-6-luna' } } });
    const heard = recording();
    const lines: string[] = [];
    const refresh = { auth: NO_AUTH, bus: heard.bus, file: await scratch(), log: (l: string) => lines.push(l), picks };
    // The catalog answers gpt-6-astra and gpt-5.6-luna: gpt-5.5 is gone and its line has nothing newer; gpt-6-luna is
    // gone and gpt-5.6-luna is older — neither moves to an older model, nor to another line.
    await refreshDiscovered({ ...refresh, probes: PROBES });
    expect(picks.saved).toEqual([]);
    expect(heard.seen[0]?.type === 'models.discovered' && heard.seen[0].moved).toBeUndefined();
    const newer = JSON.stringify({ models: [{ slug: 'gpt-7-luna', visibility: 'list', priority: 1 }] });
    await refreshDiscovered({ ...refresh, probes: { ...PROBES, codex: () => Promise.resolve(newer) } });
    expect(picks.config().roles['']).toEqual({ worker: 'codex:gpt-7-luna' });
    expect(heard.seen[1]?.type === 'models.discovered' && heard.seen[1].moved).toBe('gpt-6-luna is no longer offered · your picks now use gpt-7-luna');
    expect(lines).toEqual(['models: gpt-6-luna is no longer offered · your picks now use gpt-7-luna']);
  });

  it('takes the live machine catalog through direct initialize wherever the CLI is installed', async () => {
    let asked = 0;
    const probes: Probes = { ...PROBES,
      pick: () => Promise.resolve('/installed/vendor-cli'),
      session: () => { asked += 1; return Promise.resolve([{ value: 'installed-model', displayName: 'Installed model', description: '' }]); },
    };
    const seen = recording();
    await refreshDiscovered({ auth: NOTHING_SIGNED_IN, bus: seen.bus, file: await scratch(), log: () => undefined, picks: savedConfig({}), probes });
    expect(asked).toBe(1);
    expect(Object.values(catalog().families)).toEqual([['installed-model']]);
    expect(seen.seen.map((event) => event.type)).toEqual(['models.discovered']);
  });

  it('picks that will not save are a line in the log, and the list still lands on the bus (row 63 review)', async () => {
    const picks = { ...savedConfig({ front: 'codex-thread:gpt-6-luna' }), save: () => Promise.reject(new Error('read-only home')) };
    const heard = recording();
    const lines: string[] = [];
    const newer = JSON.stringify({ models: [{ slug: 'gpt-7-luna', visibility: 'list', priority: 1 }] });
    await refreshDiscovered({ auth: NO_AUTH, bus: heard.bus, file: await scratch(), log: (l) => lines.push(l), probes: { ...PROBES, codex: () => Promise.resolve(newer) }, picks });
    expect(heard.seen.map((e) => e.type)).toEqual(['models.discovered']);
    expect(lines).toEqual(['models: the moved picks were not saved — read-only home']);
  });

  it('keeps in the file which vendors refused their key, and clears it when the key answers (2026-12-11)', async () => {
    // `briefy doctor` is a process of its own: the file is how it hears what the daemon's last ask was told.
    const file = await scratch();
    const o = { bus: createBus(), file, log: () => undefined, probes: PROBES };
    const openai = KEYS.find((k) => k.vendor === 'openai');
    if (openai === undefined) throw new Error('OpenAI takes a key');
    await landOne(o, { catalog: EMPTY_CATALOG, answered: [], failed: [`${openai.family}: it said no`], noes: { 'openai-api': 'refused' } });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ refused: ['openai'] });
    await landOne(o, { catalog: EMPTY_CATALOG, answered: [openai.family], failed: [], noes: {} });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ refused: [] });
  });

  it('the next daemon opens from the file the last one kept — the picker never waits on a sign-in (R1)', async () => {
    const file = await scratch();
    await refreshDiscovered({ auth: NO_AUTH, bus: createBus(), file, log: () => undefined, probes: PROBES });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ families: { 'codex-thread': ['gpt-6-astra', 'gpt-5.6-luna'] } });
    setCatalog(EMPTY_CATALOG);
    const booted = await bootedFrom(file);
    expect(catalog().families['codex-thread']).toContain('gpt-6-astra');
    await booted.stop();
  });

  // `/model add` (D18): the endpoint written, detected, asked now, and its rows beside the sign-ins' — never a restart.
  it('returns an endpoint write failure without registering, probing or announcing it', async () => {
    const picks = savedConfig({ endpoints: [{ name: 'box', url: 'http://old/v1', keyEnv: '' }] });
    const save = vi.fn().mockRejectedValue(new Error('read-only home'));
    const probe = vi.fn(PROBES.responsesKey);
    const { bus, seen } = recording();
    const before = catalog();
    const keep = keepEndpoint({ config: picks.config, save }, { bus, file: await scratch(), log: () => undefined, probes: { ...PROBES, responsesKey: probe } });
    const endpoint = { name: 'box', url: 'http://new/v1', keyEnv: '' };
    await expect(keep(endpoint)).resolves.toEqual({ ok: false, error: 'box was not written — read-only home' });
    expect(save).toHaveBeenCalledExactlyOnceWith({ endpoints: [endpoint] });
    expect(picks.config().endpoints).toEqual([{ name: 'box', url: 'http://old/v1', keyEnv: '' }]);
    expect(endpointsNow()).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
    expect(catalog()).toEqual(before);
    expect(seen).toEqual([]);
  });

  it('an endpoint named while the daemon runs is written, asked, and listed on the same front', async () => {
    const file = await scratch();
    // Not the scripted login: a scripted boot offers the chat no row of its own.
    const booted = await bootedFrom(file, NOTHING_SIGNED_IN);
    setCatalog({ at: 'before', families: { 'codex-thread': ['gpt-6-astra'] } });
    let held: Config = DEFAULT_CONFIG;
    const { bus, seen } = recording();
    const asked: string[] = [];
    const probes: Probes = { ...PROBES, responsesKey: (key, url) => { asked.push(`${key} ${url}`); return Promise.resolve(['llama-4']); } };
    const keep = keepEndpoint({ config: () => held, save: (patch) => { held = { ...held, ...patch }; return Promise.resolve(); } }, { bus, file, log: () => undefined, probes });
    const added = await keep({ name: 'box', url: 'http://box:8080/v1', keyEnv: '' });
    expect(added).toEqual({ ok: true, value: ['llama-4'] });
    expect(held.endpoints).toEqual([{ name: 'box', url: 'http://box:8080/v1', keyEnv: '' }]);
    expect(asked).toEqual(['none http://box:8080/v1']);
    expect(endpointsNow()).toEqual([{ name: 'box', url: 'http://box:8080/v1', key: 'none' }]);
    // The endpoint's rows join the front; the bus says the list changed; the file keeps the sign-in's rows and its own.
    expect(booted.front.list().map((f) => f.id)).toContain('openai-compat:box:llama-4');
    expect(seen.map((e) => e.type)).toEqual(['models.discovered']);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ families: { 'codex-thread': ['gpt-6-astra'], 'openai-compat:box': ['llama-4'] } });
    // One whose key's variable is not set is written and not listed, and the answer says which variable.
    const unset = await keep({ name: 'paid', url: 'http://paid/v1', keyEnv: 'BRIEFY_TEST_UNSET_KEY' });
    expect(unset.ok).toBe(false);
    expect(!unset.ok && unset.error).toContain('BRIEFY_TEST_UNSET_KEY is not set');
    expect(held.endpoints.map((e) => e.name)).toEqual(['box', 'paid']);
    expect(endpointsNow().map((e) => e.name)).toEqual(['box']);
    setEndpoints([]);
    await booted.stop();
  });

  it('a door that does not answer is a line in the log, not a smaller picker', async () => {
    const file = await scratch();
    const logged: string[] = [];
    await refreshDiscovered({ auth: NO_AUTH, bus: createBus(), file, log: (l) => logged.push(l), probes: { ...PROBES, codex: () => Promise.reject(new Error('spawn ENOENT')) } });
    expect(logged).toEqual(['models: codex-thread: spawn ENOENT']);
  });
});

describe('asked again when the list is read on an old catalog (task row 58: "these models should be automatically updated")', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });
  // The clock the catalog's own `at` is written by: a landed ask stamps the real time.
  const NOW = Date.now();
  /** A door that counts its asks and answers when told: the ask is out until `land` is called. */
  const counted = (): { readonly probes: Probes; readonly asks: () => number; readonly land: () => void } => {
    const door = held(CATALOG);
    return { probes: { ...PROBES, codex: door.call }, asks: door.calls, land: door.land };
  };
  const at = (ms: number): void => {
    setCatalog({ at: new Date(ms).toISOString(), families: { 'codex-thread': ['gpt-5.6-luna'] } });
  };
  /** The ask is out once the binary it is asked on is picked (task row 63) — a turn of the event loop. */
  const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

  it('a catalog asked within the hour is not asked again; one older is', async () => {
    const door = counted();
    const file = join(await tempDir(), 'models.json');
    const models = asking({ auth: NO_AUTH, bus: createBus(), file, log: () => undefined, probes: door.probes, clock: () => NOW });
    at(NOW - STALE_MS + 1);
    models.ifStale();
    await settled();
    expect(door.asks()).toBe(0);
    at(NOW - STALE_MS);
    models.ifStale();
    await settled();
    expect(door.asks()).toBe(1);
  });

  it('one ask at a time: the boot’s ask out, a read of the list asks nothing more', async () => {
    const door = counted();
    const { bus, seen } = recording();
    const file = join(await tempDir(), 'models.json');
    const models = asking({ auth: NO_AUTH, bus, file, log: () => undefined, probes: door.probes, clock: () => NOW });
    at(NOW - 2 * STALE_MS);
    models.now();
    models.ifStale();
    models.now();
    await settled();
    expect(door.asks()).toBe(1);
    door.land();
    await expect.poll(() => seen.length).toBe(1);
    // Landed: the catalog is fresh, so the next read asks nothing; a vendor's new row is in it.
    models.ifStale();
    await settled();
    expect(door.asks()).toBe(1);
    expect(seen[0]?.type).toBe('models.discovered');
  });

  // 2026-11-16: a pick on a model the kept list lacks was "not installed any more" until the list's hour was up.
  it('a young list that lacks a saved pick is asked once on a read, and not again while its sign-in still lacks it', async () => {
    const door = counted();
    const picks = savedConfig({ roles: { '/repo': { worker: 'codex:gpt-9-nova' } } });
    const models = asking({ auth: NO_AUTH, bus: createBus(), file: join(await tempDir(), 'models.json'), log: () => undefined, probes: door.probes, clock: () => NOW, picks });
    const asksOnRead = async (): Promise<number> => {
      models.ifStale();
      await settled();
      return door.asks();
    };
    at(NOW);
    expect(await asksOnRead()).toBe(1);
    door.land();
    // Landed: the sign-in's list today, which still lacks the pick.
    await expect.poll(() => catalog().families['codex-thread']).toContain('gpt-6-astra');
    expect(catalog().families['codex-thread']).not.toContain('gpt-9-nova');
    expect(await asksOnRead()).toBe(1);
  });

  /** A door that answers at once and counts its asks. */
  const answering = (): { readonly probes: Probes; readonly asks: () => number } => {
    let asks = 0;
    return { probes: { ...PROBES, codex: () => { asks += 1; return Promise.resolve(CATALOG); } }, asks: () => asks };
  };

  // 2026-11-24: a folder on an installed CLI saves that CLI's own row, whose `cli` was looked up as a model: every boot on a
  // young list said it "is not in its sign-in's list", and a pick of it asked every sign-in before it was taken.
  it('a folder on an installed CLI is no reason to ask: no read and no pick of it asks, and the boot asks without one', async () => {
    const door = answering();
    const heard = recording();
    const lines: string[] = [];
    const picks = savedConfig({ front: OWN_CLI_CHAT, roles: { '/repo': { front: OWN_CLI_CHAT } } });
    const models = asking({ auth: NO_AUTH, bus: heard.bus, file: join(await tempDir(), 'models.json'), log: (line) => lines.push(line), clock: () => NOW, picks, probes: door.probes });
    at(NOW);
    models.ifStale();
    await models.fit([OWN_CLI_CHAT]);
    expect(door.asks()).toBe(0);
    models.now();
    await expect.poll(() => heard.seen.length).toBe(1);
    expect([door.asks(), lines, picks.saved]).toEqual([1, [], []]);
  });

  /** A booted front on a young list that lacks gpt-6-astra, the daemon's refresher serving it on a counted door, and the
   *  first line of what a typed line answers. */
  type Served = { readonly door: ReturnType<typeof answering>; readonly booted: Booted; readonly models: Asking; readonly said: (line: string) => Promise<string> };

  /** Runs `body` on a served front, then undoes the lot (the refresher, the spies, the front) whatever it threw: the
   *  teardown is this helper's, so no test repeats it (2026-11-16, the duplicate-code gate on two tests' own). */
  const onServedFront = async (body: (served: Served) => Promise<void>, picks?: Picks): Promise<void> => {
    const door = answering();
    const booted = await bootedFrom(join(await tempDir(), 'models.json'));
    const models = asking({ auth: NO_AUTH, bus: createBus(), file: join(await tempDir(), 'models.json'), log: () => undefined, probes: door.probes, ...(picks === undefined ? {} : { picks }) });
    const stop = serveDiscovery(models);
    at(NOW);
    const said = async (line: string): Promise<string> => turnText(await booted.front.run(line)).split('\n')[0] ?? '';
    try {
      await body({ door, booted, models, said });
    } finally {
      stop();
      vi.restoreAllMocks();
      await booted.stop();
    }
  };

  // 2026-11-16: `/role worker <model>` said "is not installed any more" for a model the sign-in offers. The answer read
  // the kept list, and a refresh came only on the next read of the list.
  it('a /role pin waits for the daemon’s one ask where the list lacks it, and is judged on what the sign-in offers', async () => {
    const picks = savedConfig({});
    await onServedFront(async ({ door, booted, models, said }) => {
      // The role table is the real one, on the live list; the pick is saved where the refresher reads the saved picks.
      vi.spyOn(booted.front, 'chooseRole').mockImplementation((role, model) => picks.save({ roles: { [booted.folder]: { [role]: model } } }));
      vi.spyOn(booted.tasks, 'roles').mockImplementation(() => roleRows({ chosen: picks.config().roles[booted.folder] ?? {}, taskPin: '', repoPin: '', measured: [], adapters: [{ id: 'codex', models: discovered('codex-thread') }], fronts: [], front: 'codex-thread:gpt-5.6-luna' }));
      expect(await said('/role worker codex:gpt-6-astra')).toBe('worker is codex:gpt-6-astra');
      expect(door.asks()).toBe(1);
      expect(await said('/role worker codex:gpt-9-nova')).toMatch(/^worker is codex:gpt-9-nova — but nothing here has it, so \S+ answers: codex:gpt-9-nova is not installed any more$/u);
      expect(door.asks()).toBe(2);
      // Not more: the same pin typed again, and a read of the list, ask nothing — its sign-in was asked about it.
      await said('/role worker codex:gpt-9-nova');
      models.ifStale();
      await settled();
      expect(door.asks()).toBe(2);
    }, picks);
  });

  it('a name typed for a role or a pin is judged on a fresh list, where a key row no longer looks like the only one', async () => {
    await onServedFront(async ({ door, booted }) => {
      const row = (id: string, quota: 'api' | 'plan'): providers.Candidate => ({ ...offlineCandidate(), id, model: 'gpt-6-astra', short: 'gpt-6-astra', quota });
      vi.spyOn(providers, 'candidates').mockImplementation(() => [...discovered('codex-thread').filter((m) => m === 'gpt-6-astra').map((m) => row(`codex-thread:${m}`, 'plan')), row('openai-api:gpt-6-astra', 'api')]);
      const role = vi.spyOn(booted.front, 'chooseRole'), pin = vi.spyOn(booted.tasks, 'pin');
      for (const command of ['/role worker', '/pin 4']) {
        at(NOW - STALE_MS - 1);
        expect(turnText(await booted.front.run(`${command} gpt-6-astra`))).toContain(`2 models are called gpt-6-astra: codex-thread:gpt-6-astra (your ChatGPT plan), openai-api:gpt-6-astra (your API key) · ${command} <id> picks one`);
      }
      expect([door.asks(), role.mock.calls, pin.mock.calls]).toEqual([2, [], []]);
    });
  });

  // 2026-11-16: `/use <id>` said "no such front" off the kept list, the same gap as `/role`'s.
  it('a /use pick waits for the same one ask, and an id nobody offers keeps today’s words after one ask', async () => {
    await onServedFront(async ({ door, booted, said }) => {
      // The chat's rows are the live list's, each an offline stand-in, so no vendor opens for a test.
      vi.spyOn(providers, 'candidates').mockImplementation(() => discovered('codex-thread').map((model) => ({ ...offlineCandidate(), id: `codex-thread:${model}`, model })));
      expect(await said('/use codex-thread:gpt-6-astra')).toBe('Chat model is now gpt-6-astra');
      expect(booted.front.candidate).toBe('codex-thread:gpt-6-astra');
      expect(door.asks()).toBe(1);
      expect(await said('/use codex-thread:gpt-9-nova')).toBe('No chat model named codex-thread:gpt-9-nova');
      expect(door.asks()).toBe(2);
      await said('/use codex-thread:gpt-9-nova');
      expect(door.asks()).toBe(2);
    });
  });

  // 2026-11-16: the boot's ask marks every saved pick it answers as asked about. A pick, or a task placed, while that
  // ask is out read the list it was about to replace, and fell back.
  it('a pick made while an ask is out for it waits for that ask, and asks no second time', async () => {
    const door = counted();
    const picks = savedConfig({ roles: { '/repo': { worker: 'codex:gpt-6-astra' } } });
    const models = asking({ auth: NO_AUTH, bus: createBus(), file: join(await tempDir(), 'models.json'), log: () => undefined, probes: door.probes, clock: () => NOW, picks });
    at(NOW);
    models.now();
    let judged = false;
    const fitted = models.fit(['codex:gpt-6-astra']).then(() => { judged = true; });
    await settled();
    expect(judged).toBe(false);
    expect(door.asks()).toBe(1);
    door.land();
    await fitted;
    expect(catalog().families['codex-thread']).toContain('gpt-6-astra');
    expect(door.asks()).toBe(1);
  });

  // 2026-11-16: the owner's daemon kept a three-day-old list. Its clients did not read the list, and only a read asked.
  it('a daemon whose list nobody reads asks on age alone, at most once an hour, and not after it stops', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const door = answering();
    const heard = recording();
    const stop = serveDiscovery(asking({ auth: NO_AUTH, bus: heard.bus, file: join(await tempDir(), 'models.json'), log: () => undefined, probes: door.probes }));
    /** The clock moved on, and whatever it asked has landed. */
    const later = async (ms: number): Promise<number> => {
      vi.advanceTimersByTime(ms);
      await settled();
      await expect.poll(() => heard.seen.length).toBe(door.asks());
      return door.asks();
    };
    try {
      at(Date.now());
      expect(await later(STALE_MS)).toBe(1);
      expect(await later(STALE_MS)).toBe(2);
      // A read of the list asked it again half an hour in: the timer's next look finds it young and asks nothing.
      await later(STALE_MS / 2);
      at(Date.now());
      expect(await later(STALE_MS)).toBe(2);
      stop();
      expect(await later(3 * STALE_MS)).toBe(2);
      // Stopped, the daemon's refresher no longer serves: a pick asks nothing.
      await fitDiscovered(['codex:gpt-9-nova']);
      expect(await later(0)).toBe(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});

// 2026-11-16: two bench runs stopped on a pin "is not installed any more" — their home's file carried no list of that
// sign-in, and nothing but the daemon ever asked — and the home was then written by hand.
describe('a kept list that does not fit is asked again before a pick is judged by it, where the caller can wait', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });
  const NOW = Date.now();
  const SIGNED_IN: AuthStatus = { ...NOTHING_SIGNED_IN, codexLogin: true };
  /** A list asked just now of the one sign-in. */
  const young = (models: readonly string[]): Catalog => ({ at: new Date(NOW).toISOString(), families: { 'codex-thread': models } });
  /** One wait as a boot that can wait makes it: how often the sign-in was asked, and what the log said. */
  const healed = async (kept: Catalog, o: { readonly wanted?: readonly string[]; readonly auth?: AuthStatus; readonly probes?: Partial<Probes> } = {}): Promise<{ readonly asks: number; readonly lines: readonly string[] }> => {
    setCatalog(kept);
    let asks = 0;
    const lines: string[] = [];
    const probes: Probes = { ...PROBES, codex: () => { asks += 1; return Promise.resolve(CATALOG); }, ...o.probes };
    await asking({ auth: o.auth ?? SIGNED_IN, bus: createBus(), file: join(await tempDir(), 'models.json'), log: (l) => lines.push(l), clock: () => NOW, probes }).fit(o.wanted ?? []);
    return { asks, lines };
  };

  it('asks nothing of a list asked within the hour that carries every pick', async () => {
    expect(await healed(young(['gpt-5.6-luna']), { wanted: ['codex:gpt-5.6-luna', 'codex', 'codex-thread:gpt-5.6-luna'] })).toEqual({ asks: 0, lines: [] });
  });

  it('asks once where the list is an hour old or was never asked, and says which', async () => {
    const old = new Date(NOW - STALE_MS).toISOString();
    expect(await healed({ ...young(['gpt-5.6-luna']), at: old })).toEqual({ asks: 1, lines: [`models: asking every sign-in again — last asked ${old}`] });
    expect(await healed(EMPTY_CATALOG)).toEqual({ asks: 1, lines: ['models: asking every sign-in again — never asked'] });
  });

  it('asks once where the list lacks a pick’s model, and the pick is then one the sign-in lists', async () => {
    const said = await healed(young(['gpt-5.6-luna']), { wanted: ['codex:gpt-6-astra', 'codex:gpt-6-astra'] });
    expect(said).toEqual({ asks: 1, lines: ["models: asking every sign-in again — codex:gpt-6-astra is not in its sign-in's list"] });
    expect(catalog().families['codex-thread']).toEqual(['gpt-6-astra', 'gpt-5.6-luna']);
  });

  it('asks once where the binary a list came from is not the file it was', async () => {
    const bin = join(await tempDir(), 'codex');
    await writeFile(bin, 'updated since its list was asked');
    const said = await healed({ ...young(['gpt-5.6-luna']), bins: { codex: bin }, stamps: { codex: 'the file it was' } });
    expect(said.asks).toBe(1);
    expect(said.lines).toEqual([expect.stringContaining(`codex: ${bin} has changed since it was kept`)]);
  });

  it('an ask that fails is a line in the log, never a failed boot', async () => {
    const failed = await healed(EMPTY_CATALOG, { probes: { pick: () => Promise.reject(new Error('no PATH')) } });
    expect(failed).toEqual({ asks: 0, lines: ['models: asking every sign-in again — never asked', 'models: discovery did not finish — no PATH'] });
  });
});
