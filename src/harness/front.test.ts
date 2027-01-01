import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { pngOf } from '../evals/png-fixture.js';
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createBus, LIVE_EVENTS, type EventBus, type Stamped } from '../core/events.js';
import { formOf } from '../ui/forms.js';
import { commitAll, commitFiles, fixtureRepo, tempDir, tempRepo } from '../workers/fixture.js';
import { createAsker, NO_CLIENT } from './ask.js';
import { WORKER } from '../core/budgets.js';
import { bootFront } from './boot.js';
import { COMMANDS } from '../core/commands.js';
import { ROLE_LABEL } from '../core/roles.js';
import { local } from './front-local.js';
import { route } from '../core/router.js';
import { forcedKind, isAction } from './front-actions.js';
import { PHONE_FROM } from '../core/relay.js';
import { NO_AUTH } from '../evals/scripted.js';
import { createFront, type Front, type FrontOptions } from './front.js';
import { bootHarness, recordedHarness, noTasks, turnText, reportDone } from './fixture.js';
import { CUT_OFF } from '../core/cut-off.js';
import { chatChoice, liveConfig, roleChooser } from './choices.js';
import { modelRowsText } from './front-self.js';
import { DEFAULT_CONFIG, readConfig, writeConfig } from '../core/config.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { DEFAULT_THEME } from '../core/theme.js';
import { err, ok, type Result } from '../core/result.js';
import { diffOf } from './branch-diff.js';
import { cancellationSignal } from '../core/abort.js';
import { CANCELLED } from './dispatch.js';
import { createElsewhere } from './repo-rows.js';
import { createRegistry, type Registry } from '../tools/registry.js';
import { BY_YOU, defineTool } from '../tools/types.js';
import { EMPTY_USAGE, type ChatRequest, type Launch, type OwnDoor, type Provider, type Spoken } from '../providers/types.js';
import { offlineCandidate } from '../providers/offline.js';
import * as providers from '../providers/index.js';
import * as state from './front-state.js';
import { keysChanged } from '../providers/keys.js';
import * as keyStatus from '../providers/keys.js';
import * as bins from '../providers/cli-bins.js';
import type { AppServer } from '../providers/codex-app.js';
import { codexHarness } from '../providers/codex-own.js';
import { QUESTION_ASK } from '../providers/codex-tool-asks.js';
import { scriptedNativeServer } from '../workers/native-fixture.js';
import { keyDoor } from './key-door.js';
import { tools } from '../tools/index.js';
import { ADAPTER_IDS, familyOfAdapter } from '../workers/adapter.js';
import { SUPERVISED, SUPERVISOR } from './answerer.js';
import { createAnswerer } from './answers.js';
import { permissionGate } from './permissions.js';
import { arbiterOn } from './arbiter.js';
import { reviewInOneCall } from './review-call.js';
import { roleRows } from './roles.js';
import * as worktrees from '../workers/worktree.js';
import { CHAT_WAYS, NO_CHAT, NO_INSTALLED_CHAT, PLAN_CHAT_NAME, isPlanChat } from '../providers/logins.js';

/** What types a bus carried, in order — the shape most of these tests read the bus for. */
const typesFrom = (bus: EventBus): string[] => {
  const types: string[] = [];
  bus.subscribe((e) => types.push(e.type));
  return types;
};

/** Which kind each turn was started as: the difference between answering from state and buying a turn. */
const kindsOf = (front: { readonly bus: { readonly subscribe: (l: (e: { readonly type: string; readonly kind?: string | undefined }) => void) => unknown } }): string[] => {
  const kinds: string[] = [];
  front.bus.subscribe((e) => {
    if (e.type === 'turn.started' && typeof e.kind === 'string') kinds.push(e.kind);
  });
  return kinds;
};

/** A front booted at a real directory, unwrapped — every test past the boot itself only wants the value. */
const bootedAt = async (cwd: string): Promise<Extract<Awaited<ReturnType<typeof bootFront>>, { ok: true }>['value']> => {
  const r = await bootFront({ cwd, db: ':memory:', auth: NO_AUTH });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

/** How long a turn or a wait that must succeed may take: only one that hangs gets there. */
const HANG_MS = 30_000;

describe('the repo’s explicit CLI chat choice', () => {
  const closes: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closes.splice(0)) await close();
    vi.restoreAllMocks();
  });
  /** Every installed CLI found under /installed, ready at once; the path lookup's spy, for the names it was asked. */
  const installed = (): MockInstance<typeof bins.onPathAsync> => {
    const lookup = vi.spyOn(bins, 'onPathAsync').mockImplementation((name) => Promise.resolve(`/installed/${name}`));
    vi.spyOn(bins, 'cliInstallation').mockReturnValue({ binary: () => '/installed/codex', ready: () => Promise.resolve() });
    vi.spyOn(bins.planInstallation, 'binary').mockReturnValue('/installed/plan');
    vi.spyOn(bins.planInstallation, 'ready').mockResolvedValue(undefined);
    return lookup;
  };
  const chat = (settings: ReturnType<typeof liveConfig>, repo: string, registry: Registry = createRegistry([]), tasks: Partial<FrontOptions['tasks']> & Pick<Partial<FrontOptions>, 'auth'> & { readonly more?: Partial<FrontOptions> } = {}): { readonly front: Front; readonly h: ReturnType<typeof bootHarness> } => {
    const { auth = NO_AUTH, more = {}, ...controls } = tasks;
    const h = recordedHarness();
    const made = createFront({
      ...h, cwd: repo, repo, auth, segments: [], registry,
      tasks: { ...noTasks, ...controls },
      preferred: settings.config().front, chat: chatChoice(settings), remember: (id) => settings.save({ front: id }),
      keys: keyDoor({ ...h, ...settings, file: '', log: () => undefined, preferred: () => settings.config().front }),
      roles: () => settings.config().roles[repo] ?? {}, chooseRole: roleChooser(settings, repo),
      theme: () => DEFAULT_THEME, chooseTheme: () => Promise.resolve(0),
      offer: () => Promise.resolve(err('not offered')), context: { servers: () => [], keep: () => Promise.resolve() },
      elsewhere: createElsewhere({ ...settings, store: h.store }), addEndpoint: () => Promise.resolve(err('not added')),
      fleet: () => ({ wip: { taken: 0, waiting: 0, limit: 1 }, reviews: { taken: 0, waiting: 0, limit: 1 }, view: { limits: DEFAULT_LIMITS, asked: 1, holds: 1, note: '', settings: {} }, quota: '' }),
      ...more,
    });
    if (!made.ok) throw new Error(made.error);
    closes.push(async () => { await made.value.close(); h.store.close(); });
    return { front: made.value, h };
  };
  const model = (requests: ChatRequest[], failure?: string): Provider => ({
    id: 'openai', toolMode: 'dispatch', keepsHistory: false, close: () => Promise.resolve(),
    async *stream(req) {
      requests.push(req);
      await Promise.resolve();
      if (failure !== undefined) { yield { type: 'error', message: failure }; return; }
      yield { type: 'delta', text: 'same bytes\n' };
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
    },
  });
  const installedCli = (file = '/installed/cli'): void => {
    vi.spyOn(bins, 'onPathAsync').mockResolvedValue(file);
    vi.spyOn(state, 'stateNow').mockResolvedValue('state bytes');
  };
  const scriptedCandidate = (id: string, stream: Provider['stream']): providers.Candidate => ({ ...offlineCandidate(), id, open: () => ({ ...model([]), stream }) });
  /** One whole answer of a model. */
  const answered = async function* (): ReturnType<Provider['stream']> {
    await Promise.resolve();
    yield { type: 'delta', text: 'answered' };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
  };
  /** The installed CLI `id` the only front, its turn one call of `name` with `input`, then done. */
  const callingOnce = (id: string, name: string, input: Readonly<Record<string, unknown>>): void => {
    installedCli();
    vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => [scriptedCandidate(id, async function* () {
      await ctx.dispatch(name, input);
      yield { type: 'delta', text: 'done' };
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
    })]);
  };
  const available = (requests: ChatRequest[], id = 'codex-native-thread:cli', failure?: string): void => {
    installedCli('/installed/codex');
    vi.spyOn(providers, 'candidates').mockImplementation(() => [{ ...offlineCandidate(), id, short: 'Codex · installed CLI', model: 'test-model', open: () => model(requests, failure), sealed: null }]);
    // No chat kept from before: nothing to ask keep or move about.
    vi.spyOn(providers, 'legacyCandidates').mockReturnValue([]);
  };
  const choosing = (settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve())) => {
    const requests: ChatRequest[] = [];
    available(requests);
    return { ...chat(settings, '/a'), requests, settings };
  };

  /** A chat whose pins are heard, on settings that start empty. `over`: the task controls a case needs beside them. */
  const pinning = (over: (settings: ReturnType<typeof liveConfig>) => Parameters<typeof chat>[3] = () => ({})) => {
    const pin = vi.fn((target: string, to: string) => ok(`${target} is pinned to ${to}`));
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve()), requests: ChatRequest[] = [];
    available(requests);
    return { ...chat(settings, '/a', createRegistry([]), { pin, ...over(settings) }), pin, settings, requests };
  };

  it.each(['read', 'write'] as const)('refuses direct model and tool dispatch when request intake cannot %s', async (failure) => {
    const { front, h, requests } = choosing(liveConfig({ ...DEFAULT_CONFIG, planChat: true }, () => Promise.resolve()));
    if (failure === 'read') vi.spyOn(h.store, 'findRequest').mockReturnValue(err(new Error('ledger unreadable')));
    else vi.spyOn(h.store, 'takeRequest').mockReturnValue(err(new Error('ledger unwritable')));
    const before = h.store.tasks();
    expect(turnText(await front.run('why is the sky blue', { ref: 'failed-model' }))).toContain('request intake failed');
    expect(turnText(await front.run('add a README', { as: 'task', ref: 'failed-tool' }))).toContain('request intake failed');
    expect(requests).toHaveLength(0);
    expect(h.store.tasks()).toEqual(before);
  });

  it('takes the picker’s name for a row in /use and /role front, and /model says of it what /use does', async () => {
    const { front, settings } = choosing();
    const row = (id: string, name: string, quota: providers.Candidate['quota']): providers.Candidate => ({ ...offlineCandidate(), id, model: name, short: name, quota, open: () => model([]) });
    const both = ['codex-thread:gpt-5.6-luna', 'openai-api:gpt-5.6-luna'] as const;
    vi.mocked(providers.candidates).mockReturnValue([row('ollama:qwen3:8b', 'qwen3:8b', 'local'), row(both[0], 'gpt-5.6-luna', 'plan'), row(both[1], 'gpt-5.6-luna', 'api')]);
    const asked = (word: string): string => modelRowsText({ tasks: noTasks }, front, word);
    expect(asked('qwen3:8b')).toBe('/model only shows what answers · /use qwen3:8b changes the chat’s model');
    for (const line of ['/use', '/role front']) {
      const several = turnText(await front.run(`${line} gpt-5.6-luna`));
      for (const id of both) expect(several, line).toContain(id);
      expect(asked('gpt-5.6-luna'), line).toBe(several.trim());
      expect(turnText(await front.run(`${line} qwen3:8b`)), line).toMatch(/^Chat model(?: is now|:) qwen3:8b · paid by this machine/u);
      expect([front.candidate, settings.config().roles['/a']], line).toEqual(['ollama:qwen3:8b', { front: 'ollama:qwen3:8b' }]);
    }
  });

  it('takes a shown name with a space in it wherever a model is typed, and leaves a sentence to the chat', async () => {
    const { front, pin, settings, requests } = pinning();
    const row = (id: string, name: string, short: string): providers.Candidate => ({ ...offlineCandidate(), id, model: name, short, quota: 'plan', open: () => model(requests) });
    vi.mocked(providers.candidates).mockReturnValue([row('codex-thread:cli', 'default', 'Some CLI · installed CLI'), row('codex-thread:m-1', 'm-1', 'Model One'), row('ollama:opus', 'opus', 'opus'), row('ollama:clear', 'clear', 'clear')]);
    expect(turnText(await front.run('/use Some CLI', { from: 'briefy say' }))).toContain('Chat model is now Some CLI');
    expect(front.candidate).toBe('codex-thread:cli');
    await front.run('/role worker Some CLI');
    await front.run('/role reviewer Model One');
    expect(settings.config().roles['/a']).toEqual({ front: 'codex-thread:cli', worker: 'codex', reviewer: 'codex:m-1' });
    // A word the role already takes keeps its meaning over a row of the same name.
    await front.run('/role worker opus');
    await front.run('/role reviewer clear');
    expect([settings.config().workerModels['/a'], settings.config().roles['/a']?.['reviewer']]).toEqual(['opus', undefined]);
    for (const [line, to] of [['/pin repo Some CLI', 'codex'], ['/pin 4 Model One', 'codex:m-1'], ['/pin 4 codex-thread:m-1', 'codex:m-1'], ['/pin 4 turbo', 'turbo'], ['/pin 4', '']] as const) {
      await front.run(line);
      expect(pin.mock.lastCall?.[1], line).toBe(to);
    }
    expect(requests).toHaveLength(0);
    await front.run('/use Some CLI for the next task');
    expect(requests).toHaveLength(1);
  });

  it('says what pays where a role or a pin lands on a key, and takes no key for a name another row shares', async () => {
    const { front, pin, settings, requests } = pinning((settings) => ({ roles: () => roleRows({
      chosen: settings.config().roles['/a'] ?? {}, taskPin: '', repoPin: '', measured: [],
      adapters: [{ id: 'raw-openai', models: ['key-1', 'm-2'], billed: true }], fronts: [], front: '',
    }) }));
    const row = (id: string, short: string, quota: 'api' | 'plan'): providers.Candidate => ({ ...offlineCandidate(), id, model: short, short, quota, open: () => model(requests) });
    vi.mocked(providers.candidates).mockReturnValue([row('openai-api:key-1', 'Key One', 'api'), row('acp:cursor:m-2', 'Both', 'plan'), row('openai-api:m-2', 'Both', 'api')]);
    for (const role of ['worker', 'reviewer']) expect(turnText(await front.run(`/role ${role} Key One`))).toContain(`${role} is raw-openai:key-1 · paid by your API key`);
    expect(turnText(await front.run('/pin 4 Key One'))).toContain('4 is pinned to raw-openai:key-1 · paid by your API key');
    const saved = settings.config();
    for (const command of ['/role worker', '/role reviewer', '/pin 4']) {
      expect(turnText(await front.run(`${command} Both`)), command).toContain(`2 models are called Both: acp:cursor:m-2 (your plan, chat only), openai-api:m-2 (your API key) · ${command} <id> picks one`);
    }
    expect([settings.config(), pin.mock.calls.length]).toEqual([saved, 1]);
    expect(requests).toHaveLength(0);
  });

  it('holds a line with an API key in it before it is stored, steered or sent, and sends it only on your word', async () => {
    const { front, h, requests } = choosing(liveConfig({ ...DEFAULT_CONFIG, planChat: true, roles: { '/a': { front: 'codex-native-thread:cli' } } }, () => Promise.resolve()));
    const key = `sk-proj-${'xY_7-'.repeat(8)}`;
    const take = vi.spyOn(h.store, 'takeRequest');
    const ask = vi.spyOn(h.asker, 'ask').mockResolvedValueOnce('Don’t send it').mockResolvedValueOnce('Send the line anyway');
    expect(turnText(await front.run(`use ${key} for the tests`))).toContain('Not sent');
    expect(turnText(await front.run(key, { door: 'remote', ref: 'r1' }))).toContain('Keys are kept at the terminal');
    // The turn of a line that is not as typed says which line it is.
    const named = h.seen.find((e) => e.type === 'turn.doing' && e.ref === 'r1');
    expect(h.seen.filter((e) => e.type === 'turn.started' && named?.type === 'turn.doing' && e.turnId === named.turnId)).toHaveLength(1);
    expect(await front.steer(key)).toEqual({ ok: true, value: false });
    expect([requests.length, take.mock.calls.length, ask.mock.calls.length]).toEqual([0, 0, 1]);
    expect(JSON.stringify(h.seen)).not.toContain(key);
    await front.run(`use ${key} for the tests`);
    expect([requests.length, ask.mock.calls.length]).toEqual([1, 2]);
  });

  it('uses one durable boundary for direct named retries and gives each unnamed call its own UUID', async () => {
    const { front, h, requests } = choosing(liveConfig({ ...DEFAULT_CONFIG, planChat: true, roles: { '/a': { front: 'codex-native-thread:cli' } } }, () => Promise.resolve()));
    const take = vi.spyOn(h.store, 'takeRequest');
    const first = await front.run('why is the sky blue', { ref: 'named' });
    expect(await front.run('why is the sky blue', { ref: 'named' })).toEqual(first);
    expect(await front.join('named')).toEqual(first);
    expect(turnText(await front.run('other words', { ref: 'named' }))).toContain('another line');
    expect(requests).toHaveLength(1);
    const saved = h.store.findRequest('/a', 'named');
    expect(saved.ok && typeof saved.value?.answer).toBe('string');
    if (!saved.ok || saved.value === null) throw new Error('missing named receipt');
    expect(saved.value.answer).not.toContain('\"messages\"');
    await front.run('why is the sea blue');
    await front.run('why are clouds white');
    const refs = take.mock.calls.map((call) => call[1]);
    expect(refs).toHaveLength(3);
    expect(refs[0]).toBe('named');
    expect(refs.slice(1)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/u), expect.stringMatching(/^[0-9a-f-]{36}$/u)]);
    expect(new Set(refs).size).toBe(3);
    for (const ref of refs) { const row = h.store.findRequest('/a', ref); expect(row.ok && typeof row.value?.answer).toBe('string'); }
  });

  it.each([true, false])('applies live opt-out only to a plan turn (cancelled: %s), retaining the saved choice', async (cancelled) => {
    const key = keyStatus.KEYS.find((k) => isPlanChat(`${k.plan.family}:saved-model`));
    if (key === undefined) throw new Error('no plan chat key spec');
    const plan = `${cancelled ? key.plan.family : key.family}:saved-model`;
    const settings = liveConfig({ ...DEFAULT_CONFIG, front: plan, planChat: true, roles: { '/a': { front: plan } } }, () => Promise.resolve());
    const entered = Promise.withResolvers<AbortSignal | undefined>(), released = Promise.withResolvers<undefined>();
    available([], plan);
    vi.mocked(providers.candidates).mockReturnValue([scriptedCandidate(plan, async function* (_req, signal) {
      entered.resolve(signal);
      yield { type: 'delta', text: 'answer started' };
      await released.promise;
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
    })]);
    const { front } = chat(settings, '/a');
    const turn = front.run('hello');
    try {
      const signal = await entered.promise;
      expect(await front.settings.line('/settings plan-chat off')).toEqual(ok(`${PLAN_CHAT_NAME} off`));
      expect(signal?.aborted).toBe(cancelled);
      expect(settings.config().roles['/a']).toEqual({ front: plan });
    } finally { released.resolve(undefined); await turn; }
  });

  // A folder whose only login is the plan: where its CLI is found, that CLI's own chat row answers (its provider's
  // installed-CLI candidates). Where none is found, the first line says why there is no chat and the two ways on —
  // never the plan-chat switch, which only governs a kept chat.
  it('answers a plan-only first turn with why there is no chat where no CLI is found', async () => {
    vi.spyOn(state, 'stateNow').mockResolvedValue('state bytes');
    vi.spyOn(providers, 'candidates').mockReturnValue([]);
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve());
    const { front, h } = chat(settings, '/a', createRegistry([]), { auth: { ...NO_AUTH, sessionLogin: true, codexLogin: false } });
    const ask = vi.spyOn(h.asker, 'ask');
    const cards: unknown[] = [];
    h.bus.subscribe((e) => { if (e.type === 'turn.error') cards.push(e.fault); });
    const said = turnText(await front.run('hello'));
    expect(said.split(NO_INSTALLED_CHAT).length - 1).toBe(1);
    for (const way of CHAT_WAYS) expect(said).toContain(`\n${way}`);
    expect(said).not.toContain('CLI not installed');
    expect(cards).toEqual([expect.objectContaining({ what: NO_CHAT, whole: true })]);
    expect(said).not.toContain('plan chat');
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks status only asynchronously, using the same installed executables as selection', async () => {
    const lookup = installed();
    const status = vi.spyOn(keyStatus, 'cliLoginStatuses').mockResolvedValue({ 'installed:cli': { signedIn: null, billing: null, plan: null } });
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve());
    const { front } = chat(settings, '/a');
    front.list();
    expect(status).toHaveBeenCalledTimes(0);
    expect(await front.loginStatus()).toEqual({ 'installed:cli': { signedIn: null, billing: null, plan: null } });
    expect(status).toHaveBeenCalledTimes(1);
    expect(status.mock.calls[0]?.[0]).toMatchObject({ cli: '/installed/codex', plan: '/installed/plan' });
    expect(status.mock.calls[0]?.[0].acp('cursor')).toBe('/installed/agent');
    expect(status.mock.calls[0]?.[0].acp('copilot')).toBe('/installed/copilot');
    expect(lookup.mock.calls.map(([name]) => name).sort()).toEqual(['agent', 'copilot']);
  });

  it('lets the chat ask for its sandbox as it is opened, while the front is still being made', async () => {
    const asked: Promise<boolean>[] = [];
    available([]);
    vi.mocked(providers.candidates).mockImplementation((_auth, ctx) => [{ ...offlineCandidate(), id: 'codex-native-thread:cli', quota: 'plan', model: 'test', sealed: null, open: () => {
      const box = ctx.own?.sandbox?.();
      if (box !== undefined) asked.push(box.then((b) => { if (b.ok) b.value.done(); return true; }));
      return model([]);
    } }]);
    chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '/a': { front: 'codex-native-thread:cli' } } }, () => Promise.resolve()), '/a');
    expect(await Promise.all(asked)).toEqual([true]);
  });

  it('sends a picture on a chat line to the model, and to the clients to draw under it, and stores none of it', async () => {
    const dir = await tempDir();
    const png = pngOf(6, 4, () => [0, 128, 255]);
    writeFileSync(join(dir, 'shot.png'), png);
    const requests: ChatRequest[] = [];
    available(requests);
    const row = { ...offlineCandidate(), id: 'codex-native-thread:cli', quota: 'plan' as const, model: 'test', open: () => model(requests), sealed: null };
    vi.mocked(providers.candidates).mockImplementation(() => [row]);
    const { front, h } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { [dir]: { front: row.id } } }, () => Promise.resolve()), dir);
    const seen: Stamped[] = [];
    h.bus.subscribe((e) => { if (e.type === 'turn.picture' || e.type === 'turn.started') seen.push(e); });
    expect(turnText(await front.run('@shot.png why is the sky blue'))).toBe('same bytes\n');
    await vi.waitFor(() => { expect(seen).toHaveLength(2); }, { timeout: HANG_MS });
    const turnId = seen.flatMap((e) => (e.type === 'turn.started' ? [e.turnId] : []))[0];
    expect(seen.find((e) => e.type === 'turn.picture')).toMatchObject({ turnId, png: png.toString('base64'), width: 6, height: 4 });
    expect(JSON.stringify(requests)).toContain(png.toString('base64'));
    expect(LIVE_EVENTS.has('turn.picture')).toBe(true);
  });

  it.each(['keep', 'move'] as const)('remembers %s consent across reboot, listing and selection without another question', async (word) => {
    const path = join(await tempDir(), 'chat.json');
    const legacy = 'openai-api:gpt-5.6-luna', newer = 'openai-api:gpt-5-nano', cli = 'codex-native-thread:cli';
    const requests: ChatRequest[] = [];
    available(requests);
    const rows = (ids: readonly string[]): providers.Candidate[] => ids.map((id) => ({
      ...offlineCandidate(), id, model: id, short: id, quota: id === cli ? 'plan' : 'api', open: () => model(requests), sealed: null,
    }));
    vi.mocked(providers.candidates).mockImplementation(() => rows([cli]));
    vi.spyOn(providers, 'legacyCandidates').mockImplementation(() => rows([legacy, newer]));
    const seed = { ...DEFAULT_CONFIG, front: legacy };
    expect((await writeConfig(path, seed)).ok).toBe(true);
    const settings = liveConfig(seed, async (patch) => {
      const kept = await writeConfig(path, patch);
      if (!kept.ok) throw new Error(kept.error);
    });
    const a = chat(settings, '/a');
    const ask = vi.spyOn(a.h.asker, 'ask').mockResolvedValueOnce(word === 'keep' ? 'Keep today’s chat' : 'Move to an installed CLI').mockResolvedValue(cli);
    expect(turnText(await a.front.run('why is the sky blue'))).toBe('same bytes\n');
    expect(ask).toHaveBeenCalledTimes(word === 'keep' ? 1 : 2);
    expect(a.front.list().map((r) => [r.id, r.selected])).toEqual(word === 'keep' ? [[legacy, true], [newer, false]] : [[cli, true]]);
    expect(requests).toHaveLength(1);
    if (word === 'keep') expect((await a.front.select(newer)).ok).toBe(true);
    const saved = await readConfig(path);
    expect(saved.keepChat).toBe(word);
    expect(saved.front).toBe(word === 'keep' ? newer : legacy);
    expect(saved.roles).toEqual(word === 'keep' ? {} : { '/a': { front: cli } });
    const reboot = chat(liveConfig(saved, () => Promise.resolve()), '/a');
    const rebootAsk = vi.spyOn(reboot.h.asker, 'ask');
    expect(reboot.front.candidate).toBe(word === 'keep' ? newer : cli);
    expect(turnText(await reboot.front.run('why is the sea blue'))).toBe('same bytes\n');
    expect(rebootAsk).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
  });

  it.each([false, true])('shares pending global consent and routes only after a durable write (failure: %s)', async (failed) => {
    const requests: ChatRequest[] = [];
    available(requests);
    const row = (id: string): providers.Candidate[] => [{ ...offlineCandidate(), id, quota: 'api', model: 'test', open: () => model(requests), sealed: null }];
    vi.mocked(providers.candidates).mockImplementation(() => row('codex-native-thread:cli'));
    vi.spyOn(providers, 'legacyCandidates').mockImplementation(() => row('openai-api:gpt-5.6-luna'));
    const disk = Promise.withResolvers<undefined>();
    const write = vi.fn(() => disk.promise);
    const settings = liveConfig({ ...DEFAULT_CONFIG, front: 'openai-api:gpt-5.6-luna' }, write);
    const a = chat(settings, '/a'), b = chat(settings, '/b');
    const listed = a.front.list().map((r) => [r.id, r.selected]);
    const askA = vi.spyOn(a.h.asker, 'ask').mockResolvedValue('Keep today’s chat'), askB = vi.spyOn(b.h.asker, 'ask').mockResolvedValue('Keep today’s chat');
    const first = a.front.run('why is the sky blue');
    await vi.waitFor(() => { expect(write).toHaveBeenCalledExactlyOnceWith({ keepChat: 'keep' }); }, { timeout: HANG_MS });
    expect(chatChoice(settings).answer()).toBe('');
    expect(a.front.list().map((r) => [r.id, r.selected])).toEqual(listed);
    const second = b.front.run('why is the sea blue');
    expect(requests).toHaveLength(0);
    if (failed) disk.reject(new Error('disk full'));
    else disk.resolve(undefined);
    const expected = failed ? 'could not remember your chat choice: disk full' : 'same bytes\n';
    expect([turnText(await first), turnText(await second)]).toEqual([expected, expected]);
    if (failed) {
      expect(chatChoice(settings).answer()).toBe('');
      expect(a.front.list().map((r) => [r.id, r.selected])).toEqual(listed);
      expect(turnText(await b.front.run('why are clouds white'))).toBe(expected);
    }
    // A failed write is not sticky: b's next turn asks again and retries the write, here onto the same full disk.
    expect(askA).toHaveBeenCalledTimes(1);
    expect(askB).toHaveBeenCalledTimes(failed ? 1 : 0);
    expect(write).toHaveBeenCalledTimes(failed ? 2 : 1);
    expect(requests).toHaveLength(failed ? 0 : 2);
    expect(settings.config().roles).toEqual({});
  });

  it.each([
    { role: 'reviewer', picked: 'codex-native:picked', fallback: 'codex-native:strong' },
    { role: 'worker', picked: 'codex-native:picked', fallback: 'codex-native:chat' },
    { role: 'front', picked: 'codex-native-thread:picked', fallback: 'codex-native-thread:picked' },
  ] as const)('shows the saved $role choice without writing, and clears only explicitly', async ({ role, picked, fallback }) => {
    const id = 'codex-native-thread:chat';
    const write = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const settings = liveConfig({
      ...DEFAULT_CONFIG, front: id,
      roles: { '/a': { front: id }, '/b': { reviewer: 'codex-native:other' } },
    }, write);
    const requests: ChatRequest[] = [];
    installedCli('/installed/codex');
    vi.spyOn(providers, 'candidates').mockImplementation(() => [id, 'codex-native-thread:picked'].map((name) => ({
      ...offlineCandidate(), id: name, model: name.split(':')[1] ?? '', open: () => model(requests),
    })));
    const current: { front: Front | null } = { front: null };
    const { front } = chat(settings, '/a', createRegistry([]), { roles: () => roleRows({
      chosen: settings.config().roles['/a'] ?? {}, taskPin: '', repoPin: '', measured: [],
      adapters: [{ id: 'codex-native', models: ['strong', 'chat', 'spare', 'picked'] }],
      fronts: [id, 'codex-native-thread:picked'], front: current.front?.candidate ?? id,
    }) });
    current.front = front;
    expect(turnText(await front.run(`/role ${role} ${picked}`))).toContain(role === 'front' ? 'Chat model is now picked' : picked);
    expect(settings.config().roles['/a']?.[role]).toBe(picked);
    const saved = settings.config();
    write.mockClear();

    const shown = turnText(await front.run(`/role ${role}`));
    // A bare /role reviewer must not erase the choice it is meant to inspect.
    expect(settings.config().roles['/a']?.[role]).toBe(picked);
    // In the words `/model` says a role in (walk 2, 2026-11-28): the model by its short name and the one reason.
    expect(shown).toBe(`${ROLE_LABEL[role]}: picked — ${role === 'front' ? '/use changes it' : 'you chose it'}`);
    expect(shown).not.toMatch(/cleared|precedence again/u);
    expect(turnText(await front.run(`/role ${role} auto`))).toBe(`use /role ${role} clear to clear the saved choice`);
    expect(settings.config()).toBe(saved);
    expect(write).not.toHaveBeenCalled();
    expect(turnText(await front.run(`/role ${role} clear`))).toContain(`${role} follows the precedence again: ${fallback}`);
    expect(settings.config().roles['/a']?.[role]).toBeUndefined();
    expect(write).toHaveBeenCalledTimes(1);
    expect(settings.config().roles['/b']).toEqual({ reviewer: 'codex-native:other' });
    const cleared = settings.config();
    write.mockClear();
    expect(turnText(await front.run(`/role ${role}`))).toContain(`${ROLE_LABEL[role]}: ${fallback.split(':')[1] ?? ''} — `);
    expect(settings.config()).toBe(cleared);
    expect(write).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    // Bare /help is the short starting point; /help all lists every command on one line each, and /help role says
    // how /role is used, option by option.
    expect(turnText(await front.run('/help all'))).toContain('/role <role> [model|clear] — Choose the model for a role');
    const help = turnText(await front.run('/help role'));
    expect(help).toContain('/role <role>: show the choice');
    expect(help).toContain('/role <role> clear: clear it');
    expect(help).toContain('/role reviewer clear');
  });

  it('names the model tasks really run on in /status, not the agent that runs them', async () => {
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve());
    const { front } = chat(settings, '/a', createRegistry([]), { adapters: () => ['codex'], roles: () => [{ role: 'worker', model: 'raw-ollama:qwen3:8b', by: 'fell back', why: '' }] });
    expect(turnText(await front.run('/status')).split('\n')[1]).toMatch(/^Chat: .+ · Tasks: qwen3:8b$/u);
  });

  it('says in /models that a CLI signed in with an API key bills the key, its models too, never its plan', async () => {
    installed();
    vi.spyOn(keyStatus, 'cliLoginStatuses').mockResolvedValue({ 'codex-native-thread:cli': { signedIn: true, billing: 'api', plan: null } });
    vi.spyOn(providers, 'candidates').mockReturnValue(['codex-native-thread:cli', 'codex-native-thread:gpt-6-luna'].map((id): providers.Candidate => ({ ...offlineCandidate(), id, quota: 'plan' })));
    const { front } = chat(liveConfig(DEFAULT_CONFIG, () => Promise.resolve()), '/a');
    const rows = turnText(await front.run('/models')).split('\n').filter((line) => line.includes('codex-native-thread:'));
    expect(rows.map((line) => line.slice(line.indexOf('cost: ')))).toEqual(['cost: ? · on your API key', 'cost: ? · on your API key']);
  });

  it('hides the supervisor and refuses to change its five saved folder choices', async () => {
    const id = 'openai-api:chat';
    const supervisor = 'openai-api:supervisor';
    const write = vi.fn(() => Promise.resolve());
    const settings = liveConfig({ ...DEFAULT_CONFIG, front: id, roles: {
      '/a': { supervisor }, '/b': { supervisor: 'openai-api:second' }, '/c': { supervisor: 'ollama:third' },
      '/d': { supervisor: 'openai-api:fourth' }, '/e': { supervisor: 'openai-api:fifth' },
    } }, write);
    const requests: ChatRequest[] = [];
    const sealed = vi.fn(() => model(requests));
    vi.spyOn(state, 'stateNow').mockResolvedValue('state bytes');
    vi.spyOn(providers, 'candidates').mockImplementation(() => [id, supervisor].map((name): providers.Candidate => ({
      ...offlineCandidate(), id: name, model: name.split(':')[1] ?? '', quota: 'api', open: () => model(requests), sealed,
    })));
    const rows = vi.fn(() => roleRows({
      chosen: settings.config().roles['/a'] ?? {}, taskPin: '', repoPin: '', measured: [], adapters: [],
      fronts: [id, supervisor], front: id,
    }));
    const { front } = chat(settings, '/a', createRegistry([]), { roles: rows });
    const choose = vi.spyOn(front, 'chooseRole');
    const saved = JSON.stringify(settings.config().roles);
    const shown = turnText(await front.run('/models'));
    expect(shown.split('\n').slice(0, 3).map((line) => line.split(':')[0])).toEqual(['briefy', 'worker', 'reviewer']);
    expect(shown.split('\n')[0]).toMatch(/ · plans each task too$/u);
    expect(shown.split('\n').filter((line) => line.startsWith('supervisor'))).toEqual([]);
    const read = rows.mock.calls.length;
    for (const suffix of ['', ' clear', ' auto', ` ${id}`, ' not-a-model']) {
      expect(turnText(await front.run(`/role supervisor${suffix}`))).toBe('workers and code rules do this work, so there is no supervisor · your saved choice is unchanged');
    }
    // No role by that word: the typed line is a sentence, and a door that runs it as it is hears the refusal.
    expect(await front.settings.line('/role unknown')).toEqual(ok('no such role: unknown · front · supervisor · worker · reviewer'));
    expect(rows).toHaveBeenCalledTimes(read);
    expect(choose).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(JSON.stringify(settings.config().roles)).toBe(saved);
    expect(sealed).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(settings.config().roles['/b']).toEqual({ supervisor: 'openai-api:second' });
  });

  /** A chat whose next turn calls `act` once, on task 1. */
  const actingOnce = (verb: string): ReturnType<typeof liveConfig> => {
    const id = 'codex-native-thread:cli';
    callingOnce(id, 'act', { verb, id: '1' });
    return liveConfig({ ...DEFAULT_CONFIG, roles: { '/a': { front: id } } }, () => Promise.resolve());
  };

  it('marks only a typed resume as authority to clear durable stop', async () => {
    const settings = actingOnce('resume');
    const resume = vi.fn<FrontOptions['tasks']['resume']>(() => Promise.resolve(ok('resumed')));
    const { front, h } = chat(settings, '/a', tools(), { resume, profile: () => 'full-auto' });
    h.store.ensureTask('1', 'stopped work', 'implement');
    await front.run('resume that task');
    expect(resume).toHaveBeenCalledTimes(1);
    // The chat's resume on a turn the user's typed line opened lifts their pause, never a stop (`task-stop.ts resumeAuthority`).
    expect(resume.mock.calls[0]?.[3]).toBe('hold');
    await front.run('/resume 1');
    expect(resume).toHaveBeenCalledTimes(2);
    expect(resume.mock.calls[1]?.[3]).toBe(true);
  });

  it('keeps a pause the chat makes on a turn the user typed as the user’s own', async () => {
    const settings = actingOnce('pause');
    const pause = vi.fn<FrontOptions['tasks']['pause']>(() => ok('task #1 pauses at next checkpoint'));
    const { front, h } = chat(settings, '/a', tools(), { pause, profile: () => 'full-auto' });
    h.store.ensureTask('1', 'running work', 'implement');
    await front.run('pause that task');
    expect(pause.mock.calls).toEqual([['1', BY_YOU, 'user']]);
  });

  it('takes a card down in time on a turn nobody typed here, the turn going on, and leaves a typed turn’s up', async () => {
    const id = 'codex-native-thread:cli';
    installedCli();
    const came: unknown[] = [], clock = new AbortController(), timed = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal);
    vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => [scriptedCandidate(id, async function* () {
      came.push(await ctx.dispatch('ask_user', { text: 'Which one?', options: ['a', 'b'] }));
      yield { type: 'delta', text: 'went on' };
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
    })]);
    const { front, h } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '/a': { front: id } } }, () => Promise.resolve()), '/a', tools(), { profile: () => 'auto-edits' });
    const card = async (): Promise<string> => { await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); }, { timeout: HANG_MS }); return h.asker.pending()[0]?.questionId ?? ''; };
    const typed = front.run('pick one');
    const first = await card();
    expect(h.asker.pending()[0]?.turnId).toBe('t1');
    expect(timed).not.toHaveBeenCalledWith(WORKER.askTimeoutMs);
    h.asker.answer(first, 'a');
    expect(turnText(await typed)).toBe('went on');
    const phoned = front.run('pick one', { door: 'remote' });
    await card();
    expect(h.asker.pending()[0]?.turnId).toBe('t2');
    expect(timed).toHaveBeenCalledWith(WORKER.askTimeoutMs);
    clock.abort();
    expect(turnText(await phoned)).toBe('went on');
    expect([h.asker.pending(), came]).toEqual([[], [ok({ answer: 'a' }), ok({ unanswered: 'the user has not answered: the card closed before they did.' })]]);
  });

  it('routes a scripted day without resolving or calling the supervisor', async () => {
    const id = 'codex-native-thread:cli';
    const resolveSupervisor = vi.fn(() => 'openai-api:supervisor');
    const roles = { front: id, get supervisor() { return resolveSupervisor(); } };
    const settings = liveConfig({ ...DEFAULT_CONFIG, roles: { '/a': roles } }, () => Promise.resolve());
    const requests: ChatRequest[] = [];
    const supervisor = vi.fn(() => model(requests));
    let filed = false;
    installedCli();
    vi.spyOn(worktrees, 'gitIn').mockResolvedValue(ok('scripted-head'));
    vi.spyOn(worktrees, 'ensureCommitIdentity').mockResolvedValue(ok('configured'));
    vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => [
      scriptedCandidate(id, async function* () {
          if (!filed) {
            filed = true;
            await ctx.dispatch('delegate', { task: 'Fix the parser', doneWhen: ['the parser accepts the input'], constraints: [], mode: 'implement', goal: false });
          }
          yield { type: 'delta', text: 'Task filed.' };
          yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
      }),
      { ...offlineCandidate(), id: 'openai-api:supervisor', model: 'supervisor', quota: 'api', sealed: supervisor },
    ]);
    const start = vi.fn<FrontOptions['tasks']['start']>((taskId) => {
      h.bus.emit({ type: 'task.started', taskId, workerId: 'w1', adapter: 'quiet', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false });
    });
    const { front, h } = chat(settings, '/a', tools(), { start, profile: () => 'full-auto' });
    expect(turnText(await front.run('Fix the parser'))).toBe('Task filed.');
    expect(start).toHaveBeenCalledTimes(1);
    const tasks = h.store.tasks();
    expect(tasks.ok ? tasks.value.map((t) => t.brief) : []).toEqual(['Fix the parser\nDone when: the parser accepts the input']);
    const permission = vi.spyOn(h.asker, 'ask').mockResolvedValue('allow');
    const gate = permissionGate({ ...h, repo: '/a', profile: () => 'manual' });
    expect(await gate({ taskId: '1', workerId: 'w1', mode: 'implement' }, { tool: 'Write', input: { file_path: '/a/parser.ts' }, what: 'write parser.ts', blastRadius: 'one file', reversible: true })).toBe('allow');
    expect(permission).toHaveBeenCalledTimes(1);
    permission.mockRestore();
    const answerer = createAnswerer({ ...h, repo: '/a', supervisor: SUPERVISOR, dial: () => 'full-auto' });
    // On full-auto Briefy's rule answers before anybody is asked (`answers.ts one`).
    expect(await answerer.ask({ taskId: '1', workerId: 'w' }, 'keep the existing format?', ['keep', 'replace'])).toHaveProperty('answer', expect.stringContaining(`Nobody answered; briefy decided for you: ${SUPERVISED.text}`));
    const judge = arbiterOn();
    expect((await judge.recourse({ repeated: false, retries: 0, canAsk: true })).kind).toBe('retry');
    expect(await judge.depth({ size: 'small' })).toBe('one-call');
    const review = await reviewInOneCall({
      line: 'Review the parser', diff: 'parser diff', wrote: 'writer:model-a',
      job: { session: { ...h, start: (taskId) => {
        h.store.updateTask(taskId, { adapter: 'reader', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'reviewed', findings: [], notes: '{"findings":[]}' }) });
        reportDone(h, taskId);
      } } },
    });
    expect(review).toMatchObject({ ok: true, value: { findings: [], by: 'reader:model-b' } });
    expect(resolveSupervisor).toHaveBeenCalledTimes(0);
    expect(supervisor).toHaveBeenCalledTimes(0);
    expect(requests).toEqual([]);
  });

  // The chat's ledger and its guess at the next line made bookkeeping calls after the answer, or a call each outside it
  // (until 2026-12-13): a chat turn is one request now, on every path. A lapsed login is tried once more on a fresh session.
  it.each([
    [`${familyOfAdapter(ADAPTER_IDS[0] ?? '') ?? ''}:test`, 'managed'],
    ['codex-native-thread:cli', 'managed'], ['codex-thread:test', 'managed'],
    ['acp:cursor', 'managed'], ['acp:copilot', 'managed'],
    ['openai-api:test', 'dispatch'], ['ollama:test', 'dispatch'],
    ['codex-native-thread:cli', 'none'],
    ['acp:recovered', 'managed'], ['acp:recovered', 'dispatch'],
    ['acp:recovered', 'none'],
  ] as const)('answers a %s turn (%s) in one request with no bookkeeping call', async (id, toolMode) => {
    installedCli();
    const requests: ChatRequest[] = [];
    // On a tooled path, the turn's tools and cards live on through a recovery (`front.ts keeps`).
    const keeps = toolMode !== 'none';
    const recovering = id.endsWith('recovered');
    let failedSignal: AbortSignal | undefined;
    const steer = vi.fn(() => Promise.resolve(true));
    const failedTurn = (signal: AbortSignal | undefined): void => {
      failedSignal = signal;
      if (keeps) return;
      const started = h.seen.findLast((e) => e.type === 'turn.started');
      if (started?.type !== 'turn.started') throw new Error('no active turn');
      void h.asker.ask('A card left by the failed turn', ['yes', 'no'], { stopsWithTurn: `turn:${started.turnId}` });
    };
    const recoveringTurn = async (signal: AbortSignal | undefined): Promise<void> => {
      if (!recovering || keeps) return;
      expect(h.asker.pending()).toEqual([]);
      expect(signal).not.toBe(failedSignal);
      expect(await front.steer('keep the original request')).toEqual({ ok: true, value: false });
      expect(steer).toHaveBeenCalledTimes(0);
      expect(front.cancel()).toBe(false);
      expect(signal?.aborted).toBe(false);
    };
    vi.spyOn(providers, 'candidates').mockImplementation(() => [{
      ...offlineCandidate(), id, model: 'test', sealed: null,
      open: () => ({
        id: 'openai', toolMode, keepsHistory: false, close: () => Promise.resolve(), steer,
        async *stream(req, signal) {
          requests.push(req);
          if (recovering && requests.length === 1) {
            failedTurn(signal);
            yield { type: 'error', message: 'Failed to authenticate: OAuth session expired and could not be refreshed', cause: { kind: 'login' } };
            return;
          }
          await recoveringTurn(signal);
          yield { type: 'delta', text: 'SQLite fits. Run the tests?' };
          yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
        },
      }),
    }]);
    const settings = liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve());
    const { front, h } = chat(settings, '/a', tools());
    const reply = await front.run('explain sqlite; my laptop has 8 GB');
    expect(reply.ok).toBe(true);
    expect(requests).toHaveLength(recovering ? 2 : 1);
    expect(requests.flatMap((req) => req.tools.map((t) => t.name)).filter((name) => name === 'record_ledger' || name === 'suggest_next')).toEqual([]);
    expect(h.seen.filter((e) => e.type === 'tool.called' || e.type === 'ledger.noted' || e.type === 'front.suggested')).toEqual([]);
    expect(h.seen.filter((e) => e.type === 'front.selected' && e.reason === 'reopened after a failed login')).toHaveLength(Number(recovering));
  });

  it('says a turn is a checked terminal’s for that turn alone, never for one its CLI starts by itself after it', async () => {
    const id = 'acp:cursor:deep-2', seen: unknown[] = [];
    const registry = createRegistry([defineTool({ name: 'probe', description: 'Reads whose turn it is.', schema: z.object({}), permission: 'read', cost: 'free', handler: (_input, ctx) => { seen.push(ctx.turnHere); return Promise.resolve(ok('')); } })]);
    let own: () => Promise<unknown> = () => Promise.resolve();
    installedCli();
    vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => [scriptedCandidate(id, async function* (req) {
      own = () => ctx.dispatch('probe', {});
      await own();
      yield* model([]).stream(req);
    })]);
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve()), '/a', registry);
    for (const [line, by] of [['explain sqlite', { here: true }], ['explain sqlite', {}], ['explain sqlite', { here: true }], ['!true', { here: true }]] as const) await front.run(line, by);
    await own();
    expect(seen).toEqual([true, undefined, true, undefined]);
  });

  it('keeps the answer to a secret question of the CLI’s from every event, row and log, and takes its card down as the turn is stopped', async () => {
    const id = 'codex-native-thread:cli', replies: unknown[] = [], told = vi.fn<AppServer['call']>(() => Promise.resolve(ok({}))), logged = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const questions = ['The password?', 'And again?'].map((question, i) => ({ id: `q${String(i)}`, header: '', question, isOther: true, isSecret: true, options: null }));
    installedCli();
    vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => [scriptedCandidate(id, async function* (req) {
      if (ctx.own !== undefined) replies.push(await codexHarness(ctx.own, '/a').answer(QUESTION_ASK, { threadId: 't', questions }, scriptedNativeServer({ call: told })));
      yield* model([]).stream(req);
    })]);
    const { front, h } = chat(liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve()), '/a');
    const card = async (): Promise<string> => { await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); }); return h.asker.pending()[0]?.questionId ?? ''; };
    const answered = front.run('explain sqlite', { here: true });
    for (const said of ['hunter2-a', 'hunter2-b']) expect(h.asker.answer(await card(), said)).toBe(true);
    expect((await answered).ok).toBe(true);
    const stopped = front.run('explain sqlite', { here: true });
    expect(h.asker.answer(await card(), 'hunter2-c')).toBe(true);
    const left = await card();
    expect(front.cancel()).toBe(true);
    await stopped;
    await vi.waitFor(() => { expect(replies).toHaveLength(2); });
    expect([h.asker.pending(), h.asker.answer(left, 'hunter2-d')]).toEqual([[], false]);
    expect(replies).toEqual([{ answers: { q0: { answers: ['hunter2-a'] }, q1: { answers: ['hunter2-b'] } } }, { answers: { q0: { answers: ['hunter2-c'] } } }]);
    expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(4);
    const kept = h.store.recent([...new Set(h.seen.map((e) => e.type))], 1_000);
    expect(kept.ok && kept.value.some((e) => e.type === 'question.answered')).toBe(true);
    expect(JSON.stringify([h.seen, kept, told.mock.calls, logged.mock.calls, h.asker.closed(left)])).not.toContain('hunter2');
  });

  it('takes no other sender’s line into a turn typed at a checked terminal, and takes one into any other turn', async () => {
    const id = 'acp:cursor:deep-2', heard: string[] = [], took: unknown[] = [];
    const answers = model([]);
    vi.spyOn(providers, 'candidates').mockImplementation(() => [{ ...offlineCandidate(), id, open: () => ({
      ...answers, steer: (line) => { heard.push(line); return Promise.resolve(true); },
      async *stream(req) {
        for (const who of ['window', 'here'] as const) took.push(await front.steer(`from ${who}`, who));
        yield* answers.stream(req);
      },
    }) }]);
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve()), '/a');
    expect((await front.run('explain sqlite', { here: true })).ok).toBe(true);
    expect((await front.run('explain sqlite')).ok).toBe(true);
    expect([took, heard]).toEqual([[ok(false), ok(true), ok(true), ok(true)], ['from here', 'from window', 'from here']]);
  });

  it.each([[true, 'none'], [undefined, 'medium']] as const)('tells a chat whose CLI holds its own level (%s) %s, with no effort chosen', async (ownEffort, effort) => {
    installedCli();
    const requests: ChatRequest[] = [], id = 'acp:cursor:deep-2';
    vi.spyOn(providers, 'candidates').mockImplementation(() => [{ ...offlineCandidate(), id, model: 'deep-2', open: () => ({ ...model(requests), ...(ownEffort === undefined ? {} : { ownEffort }) }) }]);
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve()), '/a');
    expect((await front.run('why is the sky blue')).ok).toBe(true);
    expect(requests.map((r) => r.effort)).toEqual([effort]);
  });

  it('asks once, writes the existing repo role settings, and reopens without asking or changing another repo', async () => {
    const path = join(await tempDir(), 'settings.json');
    expect((await writeConfig(path, { front: null })).ok).toBe(true);
    const settings = liveConfig(DEFAULT_CONFIG, async (patch) => {
      const written = await writeConfig(path, patch);
      if (!written.ok) throw new Error(written.error);
    });
    const requests: ChatRequest[] = [];
    available(requests);
    const a = chat(settings, '/a');
    const asked = vi.spyOn(a.h.asker, 'ask').mockResolvedValue('Codex · installed CLI');
    const bindings: { readonly turn: string | null; readonly stranger: string | null }[] = [];
    a.h.bus.subscribe((e) => {
      if (e.type === 'turn.started') bindings.push({ turn: a.front.tools('cli-owner').turn, stranger: a.front.tools('another-owner').turn });
    });
    expect(a.front.candidate).toBe('none:no-model');
    expect(turnText(await a.front.run('why is the sky blue', { toolOwner: 'cli-owner' }))).toBe('same bytes\n');
    expect(a.h.seen.flatMap((e) => (e.type === 'front.selected' ? [[e.candidate, e.reason]] : []))).toEqual([['none:no-model', 'no chat model is chosen yet'], ['codex-native-thread:cli', 'chosen by the user']]);
    expect(turnText(await a.front.run('why is the sea blue', { toolOwner: 'cli-owner' }))).toBe('same bytes\n');
    expect(bindings).toHaveLength(2);
    for (const { turn, stranger } of bindings) {
      expect(turn).toBeTypeOf('string');
      expect(stranger).toBeNull();
    }
    expect(bindings[1]?.turn).not.toBe(bindings[0]?.turn);
    expect(a.front.tools('cli-owner').turn).toBeNull();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]?.[1]).toEqual(['Codex · installed CLI']);
    expect(requests).toHaveLength(2);
    expect((await readConfig(path)).roles).toEqual({ '/a': { front: 'codex-native-thread:cli' } });
    expect((await readConfig(path)).front).toBeNull();
    const reopened = chat(liveConfig(await readConfig(path), () => Promise.resolve()), '/a');
    const reopenedAsk = vi.spyOn(reopened.h.asker, 'ask');
    expect(reopened.front.candidate).toBe('codex-native-thread:cli');
    expect(turnText(await reopened.front.run('why are clouds white'))).toBe('same bytes\n');
    expect(reopenedAsk).not.toHaveBeenCalled();
    const b = chat(settings, '/b');
    const bAsk = vi.spyOn(b.h.asker, 'ask').mockResolvedValue('codex-native-thread:cli');
    await b.front.run('why are leaves green');
    expect(bAsk).toHaveBeenCalledTimes(1);
    expect((await readConfig(path)).roles).toEqual({ '/a': { front: 'codex-native-thread:cli' }, '/b': { front: 'codex-native-thread:cli' } });
  });

  it('reports missing and failed transports without a second question, retry or automatic key refit', async () => {
    const requests: ChatRequest[] = [];
    available(requests, 'codex-native-thread:cli', '401 unauthorized');
    const settings = liveConfig({ ...DEFAULT_CONFIG, roles: { '/a': { front: 'codex-native-thread:cli' } } }, () => Promise.resolve());
    const a = chat(settings, '/a');
    const ask = vi.spyOn(a.h.asker, 'ask');
    expect(turnText(await a.front.run('why is the sky blue'))).toContain('401 unauthorized');
    expect(requests).toHaveLength(1);
    vi.mocked(providers.candidates).mockReturnValue([]);
    keysChanged();
    await a.front.idle();
    expect(a.front.candidate).toBe('codex-native-thread:cli');
    expect(turnText(await a.front.run('why is the sea blue'))).toContain('is unavailable');
    expect(requests).toHaveLength(1);
    expect(ask).not.toHaveBeenCalled();
    expect(settings.config().roles['/a']).toEqual({ front: 'codex-native-thread:cli' });
    const reopened = chat(settings, '/a');
    expect(turnText(await reopened.front.run('why are clouds white'))).toContain('is unavailable');
    expect(reopened.front.candidate).toBe('none:no-model');
  });

  it.each(['cursor:unbuilt', 'withdrawn'])('shows an empty state and recovers from an unavailable or withdrawn answer (%s)', async (answer) => {
    const a = choosing();
    const ask = vi.spyOn(a.h.asker, 'ask').mockResolvedValueOnce(answer).mockResolvedValue('Codex · installed CLI');
    expect(turnText(await a.front.run('why is the sky blue'))).toContain('No chat model named');
    expect(a.settings.config().roles).toEqual({});
    expect(a.requests).toHaveLength(0);
    expect(turnText(await a.front.run('why is the sea blue'))).toBe('same bytes\n');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(a.requests).toHaveLength(1);
    expect(a.front.candidate).toBe('codex-native-thread:cli');
    expect(a.settings.config().roles).toEqual({ '/a': { front: 'codex-native-thread:cli' } });
    vi.mocked(providers.candidates).mockReturnValue([]);
    const b = chat(a.settings, '/b');
    const bAsk = vi.spyOn(b.h.asker, 'ask');
    expect(turnText(await b.front.run('why are clouds white'))).toContain(NO_INSTALLED_CHAT);
    expect(bAsk).not.toHaveBeenCalled();
    expect((await b.front.select('cursor:unbuilt')).ok).toBe(false);
  });

  it('reports a settings write failure before routing any bytes to the chosen CLI', async () => {
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.reject(new Error('disk full')));
    const a = choosing(settings);
    vi.spyOn(a.h.asker, 'ask').mockResolvedValue('codex-native-thread:cli');
    expect(turnText(await a.front.run('why is the sky blue'))).toContain('could not remember this repo’s chat choice: disk full');
    expect(turnText(await a.front.run('why is the sea blue'))).toContain('could not remember this repo’s chat choice: disk full');
    expect(a.requests).toHaveLength(0);
    expect(a.front.candidate).toBe('none:no-model');
    expect(a.h.seen.filter((e) => e.type === 'turn.error').map((e) => e.message)).toEqual(Array(2).fill('could not remember this repo’s chat choice: disk full'));
  });

  /** The front's choice card raised: the line's turn now waits on it. */
  const cardRaised = (a: ReturnType<typeof choosing>): Promise<void> => new Promise<void>((resolve) => {
    const off = a.h.bus.subscribe((e) => { if (e.type === 'question.asked') { off(); resolve(); } });
  });

  // Front-door E2: on 2026-10-27 ten ^C each stopped whichever waiting line had just begun. A stop names the turn the
  // person saw; one that already ended, or another that began since, is left alone.
  it('stops only the turn a stop names, never another', async () => {
    const a = choosing();
    const waiting = a.front.run('why is the sky blue');
    await cardRaised(a);
    // A fresh front's turns count from t1: this line's turn is t1, and t2 is one that began after it.
    expect(a.front.cancel(undefined, 't2')).toBe(false);
    expect(a.h.asker.pending()).toHaveLength(1);
    expect(a.front.cancel(undefined, 't1')).toBe(true);
    expect(turnText(await waiting)).toBe('Chat choice cancelled');
  });

  // The turn that starts late has no other event until then: its sender could neither name nor stop it.
  it('names a line’s turn to its sender as the turn comes, before anything it waits for, and only a line sent under a name', async () => {
    const a = choosing(), named: unknown[] = [];
    a.h.bus.subscribe((e) => { if (e.type === 'turn.doing' && e.ref !== undefined) named.push([e.turnId, e.ref, e.before]); });
    const waiting = a.front.run('why is the sky blue', { ref: 'line-1' });
    await cardRaised(a);
    expect(named).toEqual([['t1', 'line-1', true]]);
    expect(a.front.cancel(undefined, 't1')).toBe(true);
    await waiting;
    void a.front.run('and the sea');
    await cardRaised(a);
    expect(named).toHaveLength(1);
    a.front.cancel();
  });

  it('ends a phone’s turn and runs none of its waiting lines once the phone is cut off, and no other line', async () => {
    const a = choosing(), phone = new AbortController(), other = new AbortController(), by = { door: 'remote', from: PHONE_FROM, sender: 'phone', signal: phone.signal } as const;
    const running = a.front.run('why is the sky blue', by);
    await cardRaised(a);
    const waiting = a.front.run('and the sea', by), typed = a.front.run('and the grass', { signal: other.signal });
    other.abort();
    expect(a.h.asker.pending()).toHaveLength(1);
    const next = cardRaised(a);
    phone.abort();
    expect([turnText(await running), await waiting, await a.front.run('/status', by)]).toEqual(['Chat choice cancelled', err(CUT_OFF), err(CUT_OFF)]);
    // The line typed at the Mac has its turn, and waits on a card of its own.
    await next;
    expect(a.front.cancel()).toBe(true);
    expect(turnText(await typed)).toBe('Chat choice cancelled');
  });

  it('takes no /merge of a phone already cut off, and keeps none for the next daemon', async () => {
    const a = choosing(), phone = new AbortController(), task = a.h.store.addTask('add it', 'implement'), keep = vi.spyOn(a.h.store, 'keepLater');
    phone.abort();
    expect(await a.front.run(`/merge ${task.ok ? task.value : ''}`, { door: 'remote', from: PHONE_FROM, sender: 'phone', signal: phone.signal })).toEqual(err(CUT_OFF));
    expect(keep).not.toHaveBeenCalled();
  });

  // A `+` box line files with no model turn, so an Esc that stops only a turn would stop nothing and the ⚠ card its
  // folder's setup raised stay up. The line has its own stop: Esc reaches it, a move (`/clear`, the folder grown) never
  // does.
  /** An offer whose card waits on the stop it was raised under, and every such stop it heard. */
  const stopHeard = (): { readonly heard: AbortSignal[]; readonly offer: FrontOptions['offer'] } => {
    const heard: AbortSignal[] = [];
    const offer: FrontOptions['offer'] = () => {
      const stop = cancellationSignal();
      if (stop !== undefined) heard.push(stop);
      return Promise.resolve(ok({ asked: true, settled: new Promise((done) => { stop?.addEventListener('abort', () => { done(err(CANCELLED)); }, { once: true }); }) }));
    };
    return { heard, offer };
  };
  it('stops a + box line on Esc, and never on a move', async () => {
    const { heard, offer } = stopHeard();
    const { front } = chat(liveConfig(DEFAULT_CONFIG, () => Promise.resolve()), '', createRegistry([]), { more: { cwd: await tempDir(), offer } });
    const filed = front.run('add a README to this folder', { as: 'task' });
    await vi.waitFor(() => { expect(heard).toHaveLength(1); }, { timeout: HANG_MS });
    expect([front.cancel({ moved: 'moved' }), heard[0]?.aborted]).toEqual([false, false]);
    expect([front.cancel(undefined, 't9'), front.cancel(undefined, 't1'), heard[0]?.aborted]).toEqual([false, true, true]);
    expect(turnText(await filed)).toContain(CANCELLED);
    expect(front.cancel()).toBe(false);
  });

  // A timer the chat's CLI set fired between lines: Esc stopped nothing, and the screen said nothing had stopped.
  /** A chat on a CLI whose turns of its own it hears, its first line answered, and its listener for those turns. */
  type Speaking = ReturnType<typeof chat> & { readonly spoken: Spoken; readonly owns: (id: string | null, launch?: Launch) => void; readonly own: OwnDoor; readonly hold: (until: Promise<unknown>) => void };
  /** …with what it hears of a command its CLI began on its own (`owns`), its own door, and a way to hold its next answer. */
  const speaking = async (): Promise<Speaking> => {
    const id = 'openai-api:gpt-5-nano', heard = Promise.withResolvers<Spoken>(), owned = Promise.withResolvers<(id: string | null, launch?: Launch) => void>(), door = Promise.withResolvers<OwnDoor>();
    let held: Promise<unknown> = Promise.resolve();
    const stream: Provider['stream'] = async function* (req) { await held; yield* model([]).stream(req); };
    available([], id);
    vi.mocked(providers.candidates).mockImplementation((_auth, ctx) => {
      if (ctx.own !== undefined) door.resolve(ctx.own);
      return [{ ...offlineCandidate(), id, open: () => ({ ...model([]), stream, speaks: heard.resolve, owns: owned.resolve }) }];
    });
    const opened = chosenOn(id);
    expect((await opened.front.run('remind me at 9:55')).ok).toBe(true);
    return { ...opened, spoken: await heard.promise, owns: await owned.promise, own: await door.promise, hold: (until) => { held = until; } };
  };
  /** The newest card's question as the bus told it, and the turn it was raised in. */
  const lastCard = (h: Speaking['h']): Extract<Stamped, { type: 'question.asked' }> => {
    const asked = h.seen.findLast((e) => e.type === 'question.asked');
    if (asked?.type !== 'question.asked') throw new Error('no card');
    return asked;
  };
  it('shows a turn the chat’s CLI began on its own until it ends, stops it on Esc by its id, and waits for it to go idle', async () => {
    const { front, h, spoken } = await speaking(), stop = vi.fn(() => true);
    const end = spoken(stop);
    const own = h.seen.findLast((e) => e.type === 'turn.started');
    if (own?.type !== 'turn.started') throw new Error('no turn of its own');
    let idle = false;
    void front.idle().then(() => { idle = true; });
    expect([own.kind, front.owning(), front.cancel({ moved: 'moved' }), front.cancel(undefined, 't9'), stop.mock.calls.length]).toEqual(['event', true, false, false, 0]);
    expect([front.cancel(undefined, own.turnId), stop.mock.calls.length]).toEqual([true, 1]);
    // A line typed meanwhile runs on its own; the turn of the CLI's ends on its own end.
    expect((await front.run('and the folder')).ok).toBe(true);
    expect([front.owning(), idle]).toEqual([true, false]);
    end({ stopped: true });
    await vi.waitFor(() => { expect(idle).toBe(true); });
    expect([front.owning(), front.cancel(undefined, own.turnId), stop.mock.calls.length]).toEqual([false, false, 1]);
    expect(h.seen.filter((e) => (e.type === 'turn.error' || e.type === 'turn.done') && e.turnId === own.turnId)).toEqual([expect.objectContaining({ type: 'turn.error', message: 'stopped' })]);
  });

  /** The card outlives `line`, a turn of the person's, and goes as the command of the CLI's own that raised it ends. */
  const outlives = async ({ h, owns }: Speaking, line: ReturnType<Front['run']>): Promise<void> => {
    expect((await line).ok).toBe(true);
    expect(h.asker.pending()).toHaveLength(1);
    owns(null);
  };
  it('keeps a card a command of the CLI’s own raised under its shown turn until that command ends, whatever line ends meanwhile', async () => {
    const opened = await speaking(), { front, h, spoken, owns, own } = opened;
    owns('cmd-1');
    const end = spoken(() => true);
    const shown = h.seen.findLast((e) => e.type === 'turn.started');
    const asked = own.question?.('Take the file out?', ['yes', 'no']);
    await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
    const card = lastCard(h);
    expect([card.turnId, 'cliOwn' in card]).toEqual([shown?.type === 'turn.started' ? shown.turnId : null, false]);
    await outlives(opened, front.run('and the folder'));
    // Taken down once with its command, and a late answer to it is refused.
    expect([h.asker.pending(), h.asker.answer(card.questionId, 'yes'), (await asked)?.ok]).toEqual([[], false, false]);
    // The chat's close waits for a turn of the CLI's own to end.
    end({ stopped: true });
  });

  it('keeps a command of the CLI’s own to the seat it runs in: a card the other seat raises meanwhile is not its', async () => {
    const { h, owns, own } = await speaking();
    owns('cmd-3', 'sandbox');
    void own.apart?.(() => true, 'yours').question?.('Push the branch?', ['yes', 'no']);
    await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
    expect('cliOwn' in lastCard(h)).toBe(false);
    owns(null, 'sandbox');
    expect(h.asker.pending()).toHaveLength(1);
  });

  it('marks a card a command of the CLI’s own raised while a line waits as not that line’s, and takes it down with the command', async () => {
    const opened = await speaking(), { front, h, owns, own, hold } = opened, release = Promise.withResolvers<undefined>();
    hold(release.promise);
    const line = front.run('take the file out');
    await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'turn.started' && e.kind === 'chat')).toHaveLength(2); });
    const waiting = h.seen.findLast((e) => e.type === 'turn.started');
    owns('cmd-2');
    void own.question?.('Copy the folder?', ['yes', 'no']);
    await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
    expect(lastCard(h)).toMatchObject({ turnId: waiting?.type === 'turn.started' ? waiting.turnId : null, cliOwn: true });
    release.resolve(undefined);
    await outlives(opened, line);
    expect(h.asker.pending()).toEqual([]);
  });

  it('answers a turn the chat’s CLI began on its own in its words, or its failure, each in its own turn', async () => {
    const { front, h, spoken } = await speaking();
    spoken(() => false)({ words: 'Reminder: check the post.' });
    spoken(() => false)({ failed: 'the CLI ended' });
    await vi.waitFor(() => { expect(front.owning()).toBe(false); });
    const own = new Set(h.seen.flatMap((e) => (e.type === 'turn.started' && e.kind === 'event' ? [e.turnId] : [])));
    expect(h.seen.flatMap((e) => (e.type === 'turn.delta' && own.has(e.turnId) ? [e.text] : e.type === 'turn.error' && own.has(e.turnId) ? [e.message] : []))).toEqual(['Reminder: check the post.', 'the CLI ended']);
  });

  it('tells the offer a line was typed at this machine only where its terminal was checked, for a + box line and a chat line’s filing', async () => {
    const id = 'codex-native-thread:cli', heard: unknown[] = [];
    callingOnce(id, 'delegate', { task: 'add a README', doneWhen: ['a README exists'], constraints: [], mode: 'implement', goal: false });
    const offer: FrontOptions['offer'] = (_folder, by) => { heard.push(by?.atMachine); return Promise.resolve(err('not made')); };
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '': { front: id } } }, () => Promise.resolve()), '', tools(), { more: { cwd: await tempDir(), offer } });
    for (const by of [{ here: true }, { from: 'your phone' }, {}] as const) {
      await front.run('add a README to this folder', { ...by, as: 'task' });
      await front.run('add a README to this folder', by);
    }
    expect(heard).toEqual([true, true, undefined, undefined, undefined, undefined]);
  });

  // The walk of piece 10 (2026-11-30): a chat line's `delegate` raised the ⚠ card outside any stop, so Esc stopped the turn
  // and the card stayed up. The filing runs under its turn's stop now: the card's offer hears it, and Esc reaches it.
  it('stops a chat line’s filing card with its turn', async () => {
    const id = 'codex-native-thread:cli';
    callingOnce(id, 'delegate', { task: 'add a README', doneWhen: ['a README exists'], constraints: [], mode: 'implement', goal: false });
    const { heard, offer } = stopHeard();
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '': { front: id } } }, () => Promise.resolve()), '', tools(), { more: { cwd: await tempDir(), offer } });
    const filed = front.run('add a README to this folder');
    await vi.waitFor(() => { expect(heard).toHaveLength(1); }, { timeout: HANG_MS });
    expect([heard[0]?.aborted, front.cancel(undefined, 't1'), heard[0]?.aborted, heard.length]).toEqual([false, true, true, 1]);
    await filed;
  });

  // "commit this" where no git is runs the chat's own `git init`, which is `/init`. The offer must hear why and which
  // call it holds up, or its card says workers are about to change files and its row reads `running 41s` under it. A
  // restart under an answering turn must not leave "The installed CLI chat is closed." on screen.
  it('ends a turn still answering as a stop that names Briefy stopping, when the front closes under it', async () => {
    const id = 'codex-native-thread:cli';
    installedCli();
    let begun = (): void => undefined;
    const answering = new Promise<void>((resolve) => { begun = resolve; });
    vi.spyOn(providers, 'candidates').mockImplementation(() => [scriptedCandidate(id, async function* (_req, signal) {
      begun();
      await new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });
      yield { type: 'error', message: 'The installed CLI chat is closed.' };
    })]);
    const { front, h } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '': { front: id } } }, () => Promise.resolve()), '', tools(), { more: { cwd: await tempDir() } });
    const turn = front.run('build the deck');
    await answering;
    await front.close();
    await turn;
    const said = h.seen.flatMap((e) => (e.type === 'turn.error' ? [e.message] : []));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Briefy stopped or restarted while it was answering');
  });
  it('asks for git, naming the call it holds up, when the chat runs git init where there is no repo', async () => {
    const id = 'codex-native-thread:cli';
    callingOnce(id, 'git', { args: ['init'] });
    const heard: unknown[] = [];
    const offer: FrontOptions['offer'] = (_folder, by) => { heard.push(by); return Promise.resolve(ok({ asked: false, settled: Promise.resolve(ok('')) })); };
    const { front } = chat(liveConfig({ ...DEFAULT_CONFIG, roles: { '': { front: id } } }, () => Promise.resolve()), '', tools(), { more: { cwd: await tempDir(), offer } });
    await front.run('commit this work');
    const named: unknown = expect.any(String);
    expect(heard).toEqual([{ why: 'git', callId: named, turnId: 't1' }]);
  });

  it.each([
    { cancel: 'Esc' }, { cancel: 'disconnect' },
  ])('lets $cancel close the choice card and asks again on a later turn', async ({ cancel }) => {
    const a = choosing();
    const ask = vi.spyOn(a.h.asker, 'ask');
    const waiting = a.front.run('why is the sky blue');
    // The lane starts in a microtask; wait for the card through its existing event.
    await cardRaised(a);
    if (cancel === 'Esc') expect(a.front.cancel()).toBe(true);
    else expect(a.h.asker.denyAll()).toBe(1);
    expect(turnText(await waiting)).toBe('Chat choice cancelled');
    expect(a.h.asker.pending()).toEqual([]);
    expect(a.settings.config().roles).toEqual({});
    expect(a.front.candidate).toBe('none:no-model');
    expect(a.requests).toHaveLength(0);
    ask.mockResolvedValue('Codex · installed CLI');
    expect(turnText(await a.front.run('why is the sea blue'))).toBe('same bytes\n');
    expect(turnText(await a.front.run('why are clouds white'))).toBe('same bytes\n');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(a.settings.config().roles).toEqual({ '/a': { front: 'codex-native-thread:cli' } });
    expect(a.requests).toHaveLength(2);
    expect(a.h.seen.filter((e) => e.type === 'turn.delta').map((e) => e.text).join('')).toBe('same bytes\nsame bytes\n');
  });

  /** The chat of folder `/a` on `first`, a pick asked through `answers`. */
  const picking = (first: string, answers: (c: providers.Candidate, late: (said: string) => void) => Promise<Result<number, string>>): ReturnType<typeof chat> =>
    chat(liveConfig({ ...DEFAULT_CONFIG, front: first }, () => Promise.resolve()), '/a', undefined, { more: { answers } });

  // Outside test, 2026-12-11: a signed-out CLI was picked as ready, and its first line failed twice. A pick asks one word.
  // Live drive, 2026-12-11: Codex signed in with ChatGPT refused the model its own config names, and the card said
  // "not signed in" — a sign-in card only where the CLI's own status reads signed out.
  it('asks a picked model one word, and offers the sign-in card only where its CLI reads signed out', async () => {
    const requests: ChatRequest[] = [];
    const [first, second] = ['openai-api:gpt-5.6-luna', 'openai-api:gpt-5-nano'] as const;
    vi.spyOn(providers, 'candidates').mockReturnValue([first, second].map((id) => ({ ...offlineCandidate(), id, model: 'test-model', open: () => model(requests), sealed: null, signIn: { command: 'vendor', args: ['login'] } })));
    const asked: string[] = [], bothAsked = Promise.withResolvers<undefined>();
    const answers = (c: providers.Candidate): Promise<Result<number, string>> => { asked.push(c.id); return bothAsked.promise.then(() => (c.id === second ? err('Not logged in · Please run /login') : ok(5))); };
    const { front, h } = picking(first, answers);
    // Read when the answer fails, and matched by the sign-in command: `first` is the row whose CLI the status names.
    const status = vi.spyOn(keyStatus, 'cliLoginStatuses').mockResolvedValueOnce({ [first]: { signedIn: true, billing: 'plan', plan: null } }).mockResolvedValueOnce({ [first]: { signedIn: false, billing: null, plan: null } });
    // The pick answers at once, before the model has (2026-12-13: switching was "very laggy"); what it said follows.
    const unanswered = (): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));
    // Two clients can pick the row at once: its failure is one line.
    expect(await Promise.all([front.select(second), front.select(second)])).toContainEqual(ok('Chat model is now test-model'));
    expect(asked).toEqual([second, second]);
    bothAsked.resolve(undefined);
    await vi.waitFor(() => { expect(unanswered()).toEqual(['test-model did not answer: Not logged in · Please run /login']); }, { timeout: HANG_MS });
    expect(h.seen.filter((e) => e.type === 'login.lapsed')).toEqual([]);
    expect(await front.select(second)).toEqual(ok('Chat model: test-model'));
    await vi.waitFor(() => { expect(unanswered().at(-1)).toBe('test-model did not answer: Not logged in · Please run /login — l on its card signs you in'); }, { timeout: HANG_MS });
    expect(h.seen.filter((e) => e.type === 'login.lapsed')).toEqual([expect.objectContaining({ candidate: second, model: 'test-model', signIn: { command: 'vendor', args: ['login'] }, alternative: null })]);
    // Picked all the same: the choice is the person's, and the card says how it answers.
    expect(front.candidate).toBe(second);
    expect(await front.select(first, { fresh: true })).toEqual(ok('Chat model is now test-model'));
    expect(h.seen.filter((e) => e.type === 'login.lapsed')).toHaveLength(1);
    expect(asked).toEqual([second, second, second, first]);
    expect(status).toHaveBeenCalledTimes(2);
    expect(requests).toEqual([]);
    // A server `/model add` wrote that did not answer is a failed line, not an answer (`briefy say` exited 0 on it).
    const added = await front.run('/model add box http://127.0.0.1:9/v1');
    expect([added.ok, turnText(added)]).toEqual([false, 'not added']);
  });

  /** A chat whose CLI is chosen for this folder, so no line waits on the card that asks for one. */
  const chosenOn = (first: string): ReturnType<typeof chat> => chat(liveConfig({ ...DEFAULT_CONFIG, front: first, roles: { '/a': { front: first } } }, () => Promise.resolve()), '/a', undefined, { more: { answers: () => Promise.resolve(ok(1)) } });

  it('makes a queued choice in its turn among the lines, ending no answer and leaving no line of its own', async () => {
    const [first, second] = ['openai-api:gpt-5.6-luna', 'openai-api:gpt-5-nano'] as const, began = Promise.withResolvers<undefined>(), released = Promise.withResolvers<undefined>(), asked: (readonly [string, boolean])[] = [];
    available([], first);
    vi.mocked(providers.candidates).mockReturnValue([first, second].map((id) => scriptedCandidate(id, async function* (_req, signal) {
      began.resolve(undefined);
      await released.promise;
      asked.push([id, signal?.aborted === true]);
      yield* answered();
    })));
    const { front, h } = chosenOn(first);
    const running = front.run('one');
    await began.promise;
    const before = front.run('two'), chosen = front.select(second, { queued: true }), after = front.run('three');
    expect(front.candidate).toBe(first);
    released.resolve(undefined);
    expect((await Promise.all([running, before, after])).map(turnText)).toEqual(['answered', 'answered', 'answered']);
    expect((await chosen).ok).toBe(true);
    expect(asked).toEqual([[first, false], [first, false], [second, false]]);
    expect(h.seen.flatMap((e) => (e.type === 'turn.started' ? [e.input] : []))).toEqual(['one', 'two', 'three']);
    expect((await front.select('none:such', { queued: true })).ok).toBe(false);
  });

  it('keeps the chat open until its answer is whole where another model is chosen behind it', async () => {
    const [first, second] = ['openai-api:gpt-5.6-luna', 'openai-api:gpt-5-nano'] as const, began = Promise.withResolvers<undefined>(), released = Promise.withResolvers<undefined>(), closed = Promise.withResolvers<undefined>();
    available([], first);
    // A chat closed while it answers ends there, as a CLI's process does.
    const open = (): Provider => ({ ...model([]), close: () => { closed.resolve(undefined); return Promise.resolve(); }, async *stream() {
      yield { type: 'delta', text: 'half' };
      began.resolve(undefined);
      await Promise.race([released.promise, closed.promise.then(() => { throw new Error('the chat was closed'); })]);
      yield { type: 'delta', text: ' and half' };
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
    } });
    vi.mocked(providers.candidates).mockReturnValue([{ ...offlineCandidate(), id: first, open }, { ...offlineCandidate(), id: second, open: () => model([]) }]);
    const { front } = chosenOn(first);
    const running = front.run('one');
    await began.promise;
    const chosen = front.select(second, { queued: true });
    released.resolve(undefined);
    expect([turnText(await running), (await chosen).ok, front.candidate]).toEqual(['half and half', true, second]);
  });

  it.each([['one of its options', 0], ['a model it does not list', 1]] as const)('takes a queued choice of %s as the answer to the choice card a line waits on', async (_what, at) => {
    const asked: string[] = [], ids = ['codex-native-thread:cli', 'openai-api:gpt-5-nano'] as const, id = ids[at];
    available([]);
    const settings = liveConfig(DEFAULT_CONFIG, () => Promise.resolve()), a = { ...chat(settings, '/a', undefined, { more: { answers: () => Promise.resolve(ok(1)) } }), requests: [], settings };
    vi.mocked(providers.candidates).mockReturnValue(ids.map((row) => ({ ...scriptedCandidate(row, async function* () {
      asked.push(row);
      yield* answered();
    }), short: row === ids[0] ? 'Codex · installed CLI' : 'nano' })));
    const waiting = a.front.run('why is the sky blue');
    await cardRaised(a);
    expect(a.h.asker.pending()[0]?.options).toEqual(['Codex · installed CLI']);
    expect((await a.front.select(id, { queued: true })).ok).toBe(true);
    expect([turnText(await waiting), asked, a.front.candidate, a.settings.config().roles]).toEqual(['answered', [id], id, { '/a': { front: id } }]);
    // The card is closed with the name of what was chosen; then the user's line begins, the only one in the chat.
    expect(a.h.asker.pending()).toEqual([]);
    expect(a.h.seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : e.type === 'turn.started' ? [e.input] : []))).toEqual([at === 0 ? 'Codex · installed CLI' : 'nano', 'why is the sky blue']);
  });

  // After its clock the pick said a loading local model had not answered, and never said it again once it did.
  it('says the word of a picked model that came after its clock, on the line that said it had not answered', async () => {
    const [first, second] = ['ollama:qwen3:8b', 'ollama:llama3:8b'] as const;
    vi.spyOn(providers, 'candidates').mockReturnValue([first, second].map((id) => ({ ...offlineCandidate(), id, model: id.slice('ollama:'.length), open: () => model([]), sealed: null })));
    const late: ((said: string) => void)[] = [];
    const answers = (_c: providers.Candidate, said: (words: string) => void): Promise<Result<number, string>> => { late.push(said); return Promise.resolve(err('no answer yet in 20 s; it is still asked, and its answer is said when it comes')); };
    const { front, h } = picking(first, answers);
    const lines = (): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));
    await front.select(second);
    await vi.waitFor(() => { expect(lines()).toEqual(['llama3:8b did not answer: no answer yet in 20 s; it is still asked, and its answer is said when it comes']); }, { timeout: HANG_MS });
    late[0]?.('answered, after 41 s');
    expect(lines().at(-1)).toBe('llama3:8b answered, after 41 s');
    // A row no longer picked is said nothing of.
    await front.select(first);
    late[0]?.('answered, after 50 s');
    expect(lines().filter((l) => l.includes('50 s'))).toEqual([]);
  });

  /** A chat already settled on `id`, and the newest line its model was sent. */
  const settledOn = async (id = 'ollama:test-model', failure?: string) => {
    const requests: ChatRequest[] = [], at = await tempDir(), settings = liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { [at]: { front: id } } }, () => Promise.resolve());
    available(requests, id, failure);
    return { requests, front: () => chat(settings, at).front, last: (): string => String(requests.at(-1)?.messages.filter((m) => m.role === 'user').at(-1)?.content) };
  };

  it('tells the chat of a line you ran yourself with your next line, once', async () => {
    const { requests, front: open, last } = await settledOn(), front = open();
    await front.run('!echo one');
    await front.run('!echo two; exit 3');
    expect(requests).toEqual([]);
    await front.run('what did it say');
    expect(last()).toContain('The user ran this here, and saw:\n$ echo one\none\n$ echo two; exit 3\n');
    expect(last().endsWith('\n\nwhat did it say')).toBe(true);
    await front.run('and now');
    expect(last()).not.toContain('echo one');
    await front.run('!echo three', { from: 'a script' });
    await front.run('and then');
    expect(last()).not.toContain('three');
  });

  it('sends a command of the CLI’s own alone, and what stood in front of it with the next line', async () => {
    const id = 'ollama:test-model', { requests, front: open, last } = await settledOn(id);
    vi.spyOn(providers, 'candidates').mockImplementation(() => [{ ...offlineCandidate(), id, short: 'Your CLI', model: 'test-model', sealed: null, open: () => ({ ...model(requests), keepsHistory: true, toolMode: 'managed', commands: () => Promise.resolve([{ name: 'hello', description: 'say hello', argumentHint: '' }, { name: 'init', description: 'write the notes', argumentHint: '' }]) }) }]);
    const front = open();
    await front.run('!echo one');
    await front.wake('event: #7 landed');
    await front.run('/hello sam');
    expect(last()).toBe('/hello sam');
    await front.run('/cli init now');
    expect(last()).toBe('/init now');
    await front.run('and now');
    expect(last()).toMatch(/^state bytes[\s\S]*\$ echo one\none\n\nand now$/u);
    await front.run('/hello sam', { from: 'a script' });
    expect(last()).toBe('state bytes\n\n/hello sam');
    expect(vi.mocked(state.stateNow).mock.calls.map((c) => c[2])).toEqual([['#7 landed'], []]);
    expect(turnText(await front.run('/help all'))).toContain('/hello — say hello');
    expect(await front.cliMenu()).toEqual([{ value: '/hello', label: '/hello', description: '(test-model) say hello' }, { value: '/cli init', label: '/cli init', description: '(test-model) write the notes' }]);
  });

  it('tells it again where the turn that carried it failed', async () => {
    const { requests, front: open } = await settledOn(undefined, 'server down'), front = open();
    await front.run('!echo one');
    expect((await front.run('first')).ok).toBe(false);
    const before = requests.length;
    await front.run('second');
    expect(JSON.stringify(requests.slice(before))).toContain('$ echo one');
  });

  it.each(['openai-api:gpt-5.6-luna', 'ollama:test-model'])('keeps %s request and reply bytes as the folder’s chat, without a CLI question or role write', async (id) => {
    const requests: ChatRequest[] = [];
    available(requests, id);
    const settings = liveConfig({ ...DEFAULT_CONFIG, front: id, roles: { '/a': { front: id } } }, () => Promise.resolve());
    const { front, h } = chat(settings, '/a');
    const ask = vi.spyOn(h.asker, 'ask');
    const said = await front.run('why is the sky blue');
    expect(front.candidate).toBe(id);
    expect(turnText(said)).toBe('same bytes\n');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.prefix).toBe('');
    expect(requests[0]?.messages).toEqual([{ role: 'user', content: 'state bytes\n\nwhy is the sky blue' }]);
    expect(ask).not.toHaveBeenCalled();
    expect(settings.config().roles).toEqual({ '/a': { front: id } });
    expect(h.seen.filter((e) => e.type === 'turn.delta').map((e) => e.text).join('')).toBe('same bytes\n');
  });
});

describe('bootFront', () => {
  it('boots with nothing logged in and says what to do about it (R22 never invents a key)', async () => {
    const r = await bootFront({
      cwd: await tempDir(),
      db: ':memory:',
      preferred: null,
      auth: { ...NO_AUTH, codexLogin: false },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.front.candidate).toBe('none:no-model');
    expect(r.value.front.tools()).toEqual({ tools: tools().list().map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), turn: null });
    expect(await r.value.front.callTool({ action: 'call', turn: 't0', name: 'board', input: {} })).toEqual({ ok: false, error: 'this chat turn has ended or belongs to another folder' });
    // The turn is answered locally: no key was invented, and the answer is the way out: why there is no chat and the
    // two ways on.
    const said = await r.value.front.run('why is the sky blue');
    expect(said.ok ? said.value.text : said.error).toContain(NO_INSTALLED_CHAT);
    expect(said.ok ? said.value.text : said.error).toContain('an API key: type `/key` in Briefy');
    await r.value.stop();
  });
});

describe('local turns', () => {
  it.each([
    ['throws', (): string => {
      throw new Error('boom');
    }],
    ['rejects', (): Promise<string> => Promise.reject(new Error('boom'))],
  ])('closes the turn on the bus even when the answer %s — the client must never stay busy forever', async (_label, answer) => {
    const bus = createBus();
    const types = typesFrom(bus);
    const r = await local({ bus }, 't1', { kind: 'task', input: 'x', answer });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toBe('boom');
    expect(types).toEqual(['turn.started', 'turn.error']);
  });
});

describe('delegating into a repo with no checks contract', () => {
  /** A repo with no declaration and nothing to detect — the case every test here is about. */
  const undeclared = async (): Promise<{ bare: string; front: Awaited<ReturnType<typeof bootedAt>> }> => {
    const bare = await tempRepo();
    execFileSync('git', ['-C', bare, 'rm', '-q', '.briefy.json']);
    commitAll(bare, 'nothing declared');
    return { bare, front: await bootedAt(bare) };
  };

  /** The line every test here types, and what the front said back. */
  const typed = async (front: Awaited<ReturnType<typeof bootedAt>>): Promise<string> => {
    // The composer's line is the model's since fix 2; `+` files with no model on the path, which is this test.
    const turn = await front.front.run('add a file named hello.txt', { as: 'task' });
    return turn.ok ? turn.value.text : turn.error;
  };

  /** With nothing signed in there is no pool, so an honest start is the row marked failed — still `queued` would
   *  mean nothing was started. */
  const startedAndFailed = (front: Awaited<ReturnType<typeof bootedAt>>): Promise<void> =>
    vi.waitFor(() => {
      const rows = front.store.tasks();
      expect(rows.ok && rows.value[0]?.state).toBe('failed');
    }, { timeout: HANG_MS });

  const starts = async (bare: string): Promise<Awaited<ReturnType<typeof bootedAt>>> => {
    const front = await bootedAt(bare);
    expect(await typed(front)).not.toContain('not started');
    return front;
  };

  // Row 41 (2026-10-01): the first task here committed `{"checks": []}` onto the person's branch, under their name,
  // and that file then told every teammate who cloned the repo that nothing gates it. Nothing to run is said, not written.
  it('commits nothing where there is nothing to run: says the task is ungated, on the bus, and starts it — no card', async () => {
    const { bare, front } = await undeclared();
    const before = execFileSync('git', ['-C', bare, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    // The fact must ride the bus, not only the reply: an open client's row and room read events (R16, R29).
    const alerts: { taskId: string; kind: string; detail: string }[] = [];
    front.bus.subscribe((e) => {
      if (e.type === 'task.alert') alerts.push({ taskId: e.taskId, kind: e.kind, detail: e.detail });
    });
    expect(await typed(front)).not.toContain('not started');
    expect(front.asker.pending()).toEqual([]);
    expect(alerts.filter((a) => a.kind === 'declared')).toHaveLength(1);
    expect(alerts[0]?.taskId).not.toBe('');
    // In plain words on the task's card (the glass chat, 2026-10-14), with the one way to get checks.
    expect(alerts[0]?.detail).toBe('no checks declared in .briefy.json, so Briefy runs none of this project’s tests before work lands and checks only the commit and its summary; /checks ci has your agent declare them');
    expect(alerts.filter((a) => a.kind === 'no-start')).toHaveLength(0);
    expect(existsSync(join(bare, '.briefy.json'))).toBe(false);
    expect(execFileSync('git', ['-C', bare, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(before);
    // The row's base is the person's own commit: there is no commit of briefy's to fork from.
    const filed = front.store.tasks();
    expect(filed.ok && filed.value[0]?.base).toBe(before);
    await startedAndFailed(front);
    await front.stop();
  });

  /** Everything of the person's a first task could move: the branch and its commit, every ref, the tree, the config. */
  const theirs = (repo: string): readonly string[] => [
    ['symbolic-ref', '--short', 'HEAD'],
    ['rev-parse', 'HEAD'],
    ['for-each-ref', '--format=%(refname) %(objectname)'],
    ['status', '--porcelain', '--untracked-files=all'],
    ['config', '--local', '--list'],
  ].map((args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }));

  // The side-effect guard: a first task filed the way the front files one leaves the person's repo exactly as it
  // was — any change they did not ask for fails here, whatever made it. Two kinds of repo: nothing to run at
  // all, and calc.py with its test (pytest here or not, the answer is the same: nothing is written).
  it.each([
    ['nothing to run', { 'README.md': 'mine\n' }],
    ['a python repo with a test', { 'calc.py': 'def add(a, b):\n    return a + b\n', 'test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n' }],
  ])('a first task in a fresh repo with %s changes nothing of the person’s', async (_kind, files) => {
    const repo = await tempDir();
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Pat']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'pat@example.com']);
    await commitFiles(repo, files, 'mine');
    const front = await bootedAt(repo);
    const before = theirs(repo);
    expect(await typed(front)).not.toContain('not started');
    // After the start has run its course, not while it is under way.
    await startedAndFailed(front);
    expect(theirs(repo)).toEqual(before);
    await front.stop();
  });

  it('starts normally once a contract exists, even an explicitly empty one, and writes nothing', async () => {
    const bare = await tempRepo();
    const before = execFileSync('git', ['-C', bare, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    const front = await starts(bare);
    expect(execFileSync('git', ['-C', bare, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).toBe(before);
    await front.stop();
  });

  it('gives a declared repo without an author Briefy’s local identity before a worker needs it', async () => {
    const bare = await tempRepo();
    execFileSync('git', ['-C', bare, 'config', '--local', 'user.name', '']);
    execFileSync('git', ['-C', bare, 'config', '--local', 'user.email', '']);
    const front = await starts(bare);
    try {
      // Filing can acknowledge while setup still writes the identity. The no-auth runner ends after setup.
      await startedAndFailed(front);
      expect(execFileSync('git', ['-C', bare, 'config', '--local', '--get', 'user.name'], { encoding: 'utf8' }).trim()).toBe('briefy');
      expect(execFileSync('git', ['-C', bare, 'config', '--local', '--get', 'user.email'], { encoding: 'utf8' }).trim()).toBe('briefy@localhost');
    } finally { await front.stop(); }
  });

  /** The one repo that parks: a declaration the developer wrote and briefy cannot read. What it said back, and
   *  every `no-start` the line raised — whole, because whether one says *why* is the half in question. */
  const parkedBy = async (): Promise<{ readonly front: Awaited<ReturnType<typeof bootedAt>>; readonly said: string; readonly alerts: readonly Extract<Stamped, { type: 'task.alert' }>[] }> => {
    const front = await bootedAt(await fixtureRepo({ '.briefy.json': '{"checks": "yes"}' }, 'broken'));
    const alerts: Extract<Stamped, { type: 'task.alert' }>[] = [];
    front.bus.subscribe((e) => {
      if (e.type === 'task.alert' && e.kind === 'no-start') alerts.push(e);
    });
    return { front, said: await typed(front), alerts };
  };

  // D6: the ack that carried the reason is dropped whole by the room (it starts with the ack's own marker), and
  // the alert beside it carried no `why` — which is the one thing `ui/forms.ts` draws a `no-start` for. So a
  // parked task said nothing anywhere a person was looking, and a silent park reads as a death.
  it('carries the reason on the alert, so the room draws the park at all', async () => {
    const { front, alerts } = await parkedBy();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.why).toContain("doesn't read as a checks list");
    // …which is what the room asks of a `no-start` before it draws one at all.
    expect(alerts.map((a) => formOf(a)).filter((line) => line !== null)).toHaveLength(1);
    await front.stop();
  });

  it('parks only on a declaration it cannot read — the developer\'s own file — and says how to fix it', async () => {
    const { front, said, alerts } = await parkedBy();
    expect(said).toContain('not started');
    expect(said).toContain("doesn't read as a checks list");
    expect(said).toMatch(/\/resume \d+/u);
    expect(alerts).toHaveLength(1);
    expect(front.asker.pending()).toEqual([]);
    const rows = front.store.tasks();
    expect(rows.ok && rows.value[0]?.state).toBe('queued');
    await front.stop();
  });
});

describe('slash commands', () => {
  const auth = NO_AUTH;
  /** One front on an empty store, so each case reads only what it did itself. */
  const booted = async (): Promise<Extract<Awaited<ReturnType<typeof bootFront>>, { ok: true }>['value']> => {
    const r = await bootFront({ cwd: await tempDir(), db: ':memory:', auth });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  it('completes a command that needs an argument instead of running it on an empty string', async () => {
    const front = await booted();
    // It used to reach the handler and answer `no such adapter: ` — the empty string it was handed.
    const bare = await front.front.run('/tell');
    expect(bare.ok && bare.value.text).toContain('usage: /tell <task> <words>');
    const told = await front.front.run('/tell 1');
    expect(told.ok && told.value.text).toContain('usage: /tell <task> <words>');
    // A command whose bare form means something still runs: /pin lists pins.
    const pins = await front.front.run('/pin');
    expect(pins.ok && pins.value.text).toBe('nothing is pinned');
    await front.stop();
  });

  // **The relay still gets text for every one of them** (pass 4 §3): the cut is about which *client* draws
  // what, and a phone has no menu, no card and no pane. Every command the registry still has answers here.
  it('answers every command it still has, in words, for a client with no screens', async () => {
    const front = await booted();
    // Bare, these act on a room rather than read (rooms task rows 4 and 6): on a folder with no workers they refuse, in words.
    const actsBare = new Set(['/done', '/drive', '/room', '/turns', '/undo', '/again']);
    for (const c of COMMANDS) {
      const said = await front.front.run(c.name);
      expect(said.ok || actsBare.has(c.name), c.name).toBe(true);
      expect(said.ok ? said.value.text : said.error, c.name).not.toBe('');
      expect(said.ok ? said.value.text : said.error, c.name).not.toContain('no such command');
    }
    await front.stop();
  });

  // Task row 66: a worker's name stands for its number wherever a command takes a task — swapped once, where every
  // command is read — and a word that names nothing is left as typed.
  it('takes a worker\u2019s name wherever a command takes a task', async () => {
    const front = await bootedAt(await tempRepo());
    const filed = front.store.addTask('fix the flaky timer test', 'implement');
    if (!filed.ok) throw filed.error;
    const id = filed.value;
    const text = async (line: string): Promise<string> => {
      const said = await front.front.run(line);
      return said.ok ? said.value.text : said.error;
    };
    expect(await text(`/rename ${id}`)).toBe(`#${id} has no name · /rename ${id} fix-flaky-timer-test would name it`);
    expect(await text(`/rename ${id} timer fix`)).toBe(`#${id} is now timer-fix`);
    expect(await text('/trace TIMER-FIX')).toBe(await text(`/trace ${id}`));
    expect(await text('/rename timer-fix flaky')).toBe(`#${id} is now flaky`);
    // A name nobody goes by any more stands for no task: typed, the line is a sentence for the chat.
    expect(route('/rename timer-fix x', { workers: () => ['flaky'] }).kind).toBe('chat');
    expect(await front.front.settings.line('/rename timer-fix x')).toEqual(err('no worker here goes by timer-fix\nnot read: “x” — /rename ran without these words; say them on a line of their own'));
    await front.stop();
  });

  // Task row 64: `/drive` is the shown name, and `/room` — its old one — still reaches the same handler, words and all.
  it('opens a CLI to drive on /drive, and on /room as well', async () => {
    const front = await booted();
    for (const line of ['/drive codex', '/room codex', '/drive login codex', '/room login codex']) {
      const said = await front.front.run(line);
      expect(said.ok ? said.value.text : said.error, line).toBe('workers are off on this daemon (workers: none)');
    }
    // A conversation of yours is picked from Briefy's own list: a line sent to the daemon opens none, nor a fresh room.
    for (const line of ['/drive codex resume', '/drive codex resume c-1', '/drive resume']) expect(await front.front.settings.line(line)).toEqual(err('a conversation of yours is picked in Briefy itself: type /drive <cli> resume there'));
    await front.stop();
  });

  // …and a name this pass cut is told where it went, rather than being told nothing (pass 4 §4).
  it('says a task cannot be resumed instead of reporting that it was', async () => {
    const front = await booted();
    const missing = await front.front.run('/resume 99');
    expect(missing.ok && missing.value.text).not.toContain('resumes from its last checkpoint');
    await front.stop();
  });

  // No letter test reads a line before the model: a mashed keyboard and a "hey" are the conversation's, never a canned
  // answer taken as an action.
  it('leaves a mashed keyboard and a greeting to the conversation', () => {
    expect(['asdkjhasd', 'hey'].map((line) => [forcedKind(line, undefined), isAction(forcedKind(line, undefined), line, null)])).toEqual([['chat', false], ['chat', false]]);
  });
});

describe('asker', () => {
  it('routes a question through the bus and resumes on answer', async () => {
    const bus = createBus();
    const types = typesFrom(bus);
    const asker = createAsker(bus);
    const pending = asker.ask('merge?', ['y', 'n']);
    const card = asker.pending()[0];
    expect(card).toEqual({ questionId: card?.questionId, at: card?.at, text: 'merge?', options: ['y', 'n'] });
    expect(card?.questionId).toMatch(/^q-/u);
    // The same answer again is a redelivery, taken as said and decided once (`ask.ts answer`); another is refused.
    const answers = ['y', 'y', 'n'].map((text) => asker.answer(card?.questionId ?? '', text));
    expect(answers).toEqual([true, true, false]);
    expect(await pending).toBe('y');
    expect(types).toEqual(['question.asked', 'question.answered']);
    // Nobody left to answer is not an answer: the card comes back as 'parked', which every gate still refuses.
    const second = asker.ask('again?', []);
    expect(asker.denyAll()).toBe(1);
    expect(await second).toBe(NO_CLIENT);
  });
});

describe('a typed command that refused', () => {
  // A refusal is a turn that did not work: `/diff` of a task that is not here used to come back as an ordinary answer.
  it('refuses a typed /diff of a task that is not here, in the words the diff read gives', async () => {
    const repo = await tempRepo(), front = await bootedAt(repo);
    const read = await diffOf(front.store, repo, '99', 'shown');
    const said = await front.front.run('/diff 99');
    expect([read.ok, said]).toEqual([false, err(read.ok ? '' : read.error)]);
    await front.stop();
  });
});

/** `+`'s dialog sends `kind: 'task'`, which must not bypass the router: `/model` typed into the box would be filed as a
 *  task, and its worker read "/model" as the work — adding `"model"` to `checks` in `.briefy.json` and committing it.
 *  The forced kind keeps its purpose without a bypass. */
describe('a forced kind: task overrides everything but a slash command', () => {
  const forced = { as: 'task' as const };

  it('answers a slash command as a command, and files nothing', async () => {
    const front = await bootedAt(await tempRepo());
    const kinds = kindsOf(front);
    const asked = await front.front.run('/model', forced);
    expect(asked.ok && asked.value.text).toContain('chat:');
    const stopped = await front.front.run('/kill all', forced);
    expect(stopped.ok && stopped.value.text).not.toContain('→ ');
    expect(kinds).toEqual(['command', 'command']);
    const rows = front.store.tasks();
    expect(rows.ok && rows.value).toEqual([]);
    await front.stop();
  });

  it('still files a question as the task the box says it is', async () => {
    const front = await bootedAt(await tempRepo());
    const kinds = kindsOf(front);
    // Read on its own this is a question; typed into `+` it is the piece of work it was typed as.
    const filed = await front.front.run('why does the limiter drop packets', forced);
    expect(filed.ok && filed.value.text).toContain('→ ');
    expect(kinds).toEqual(['task']);
    const rows = front.store.tasks();
    expect(rows.ok && rows.value).toHaveLength(1);
    // Unforced, the router reads the same line as a question — which is exactly the guess the box overrides.
    expect(route('why does the limiter drop packets').kind).toBe('chat');
    await front.stop();
  });

  // No greeting list reads a line first: the `+` box files what was typed in it, and the same words typed anywhere else
  // are the conversation's, which answers them.
  it('files what the box was given, and leaves a greeting typed anywhere else to the conversation', () => {
    const greetings = ['Hey', 'hi there', 'thanks!', 'ok'];
    expect([greetings.map((line) => forcedKind(line, 'task')), greetings.map((line) => forcedKind(line, undefined))]).toEqual([['task', 'task', 'task', 'task'], ['chat', 'chat', 'chat', 'chat']]);
    expect(['hey, fix the login page', 'why does the limiter drop packets'].map((line) => forcedKind(line, 'task'))).toEqual(['task', 'task']);
  });

  it('keeps no line as a rule before the model reads it', () => {
    const question = 'Do not change anything. If I asked you to change one script here, say scripts/blocks.mts, which checks would Briefy run before it merges?';
    expect([question, "don't merge to main", 'never push to main', '# never push to main', 'rule: never push to main', 'no co-author lines'].map((line) => forcedKind(line, undefined))).toEqual(['chat', 'chat', 'chat', 'chat', 'chat', 'chat']);
  });
});

// The live walk of 2026-11-30: a line's key was the daemon's one run and the turn, and every front counts its turns
// from t1, so a new project's line met an undone line of another project and was refused as taken back.
describe('the key a line is filed under', () => {
  const keyed = async (): Promise<readonly (string | undefined)[]> => {
    const front = await bootedAt(await tempRepo());
    const keys: (string | undefined)[] = [];
    front.bus.subscribe((e) => { if (e.type === 'task.created') keys.push(e.line?.id); });
    await front.front.run('add a file named hello.txt', { as: 'task' });
    await front.stop();
    return keys;
  };

  it('is a different key in each project for the same turn', async () => {
    const [a, b] = [await keyed(), await keyed()];
    expect([a.length, b.length, a[0] !== undefined && a[0] !== b[0]]).toEqual([1, 1, true]);
  });
});
