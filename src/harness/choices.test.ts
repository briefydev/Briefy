// `/role worker opus|sonnet|auto` (the worker model, 2026-10-16): one reading of the word for `/role` and the picker,
// kept apart from a model chosen for the role, and either one clearing the other.
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DEFAULT_CONFIG, rolesIn, type Config } from '../core/config.js';
import * as configFile from '../core/config.js';
import { dialledHere } from '../core/profile.js';
import { carriedFrom, chatChoice, choices, liveConfig, roleChooser, roleSaid, roleWord, type ConfigPatch } from './choices.js';
import { workerModelOf } from './worker-model.js';
import { roleRows, roleRunsSaid, type RoleInput, type RoleRow } from './roles.js';
import { ADAPTER_IDS, familyOfAdapter, identityOf, rowOfWorker, workerOfFront } from '../workers/adapter.js';
import { candidates } from '../providers/index.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { doorsMap } from '../providers/openai-fixture.js';

const kept = (): { readonly config: () => Config; readonly save: (patch: ConfigPatch) => Promise<void> } => {
  let held: Config = DEFAULT_CONFIG;
  return { config: () => held, save: (patch) => { held = { ...held, ...(typeof patch === 'function' ? patch(held) : patch) }; return Promise.resolve(); } };
};

/** An adapter that bills a key (R18: off the live list, never typed). */
const KEY = ADAPTER_IDS.find((id) => id.endsWith('-key')) ?? 'codex';

it.each([false, true])('rebases queued repo choices on durable config after a failed write: %s', async (fails) => {
  const dir = await mkdtemp(resolve('.choices-'));
  const path = join(dir, 'config.json');
  const seed = { ...DEFAULT_CONFIG, dials: { '/old': 'auto-edits' }, roles: { '/a': { worker: 'codex' } }, workerModels: { '/a': 'opus' } };
  expect((await configFile.writeConfig(path, seed)).ok).toBe(true);
  const gate = Promise.withResolvers<undefined>();
  const write = vi.fn(async (patch: Partial<Config>) => {
    if (write.mock.calls.length === 1) {
      await gate.promise;
      if (fails) throw new Error('disk full');
    }
    const result = await configFile.writeConfig(path, patch);
    if (!result.ok) throw new Error(result.error);
  });
  const shared = liveConfig(seed, write);
  const changed = vi.fn(() => shared.config());
  shared.changed(changed);
  const first = shared.save({
    dials: { ...shared.config().dials, '/a': 'full-auto', '/old': 'plan-only' },
    roles: { '/a': { ...shared.config().roles['/a'], reviewer: 'codex' } },
    workerModels: {},
  });
  const second = shared.save({
    dials: { ...shared.config().dials, '/b': 'plan-only', '/old': 'full-auto' },
    roles: { '/a': { ...shared.config().roles['/a'], front: 'codex-native-thread:cli' } },
    workerModels: { ...shared.config().workerModels, '/b': 'sonnet' },
  });
  const settled = Promise.allSettled([first, second]);
  try {
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);
    expect(shared.config()).toEqual(seed);
    expect(changed).not.toHaveBeenCalled();
    gate.resolve(undefined);
    const results = await settled;
    expect(results[0]).toEqual(fails ? { status: 'rejected', reason: new Error('disk full') } : { status: 'fulfilled', value: undefined });
    expect(results[1]).toEqual({ status: 'fulfilled', value: undefined });
    const expected = {
      ...seed,
      dials: { '/old': 'full-auto', ...(!fails && { '/a': 'full-auto' }), '/b': 'plan-only' },
      roles: { '/a': { worker: 'codex', ...(!fails && { reviewer: 'codex' }), front: 'codex-native-thread:cli' } },
      workerModels: { ...(fails && { '/a': 'opus' }), '/b': 'sonnet' },
    };
    expect(shared.config()).toEqual(expected);
    expect(await configFile.readConfig(path)).toEqual(expected);
    expect(write).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(fails ? 1 : 2);
    expect(changed).toHaveLastReturnedWith(expected);
  } finally {
    gate.resolve(undefined);
    await settled;
    await rm(dir, { recursive: true, force: true });
  }
});

// A dial set to B and back to A while the first write is still on disk: both saves read A, so the field map the
// rebase gets took the reversal for a copy and kept B on disk while the live dial read A (review finding).
it('keeps a choice set back while an earlier save of it is still writing', async () => {
  const gate = Promise.withResolvers<undefined>();
  const write = vi.fn<(patch: Partial<Config>) => Promise<void>>(async () => {
    if (write.mock.calls.length === 1) await gate.promise;
  });
  const shared = liveConfig({ ...DEFAULT_CONFIG, dials: { '/a': 'plan-only', '/b': 'auto-edits' } }, write);
  const dial = (to: string) => shared.save((now) => ({ dials: { ...now.dials, '/a': to } }));
  const first = dial('full-auto');
  const second = dial('plan-only');
  gate.resolve(undefined);
  await Promise.all([first, second]);
  expect(write.mock.calls.map(([patch]) => patch)).toEqual([
    { dials: { '/a': 'full-auto', '/b': 'auto-edits' } },
    { dials: { '/a': 'plan-only', '/b': 'auto-edits' } },
  ]);
  expect(shared.config().dials).toEqual({ '/a': 'plan-only', '/b': 'auto-edits' });
});

it.each(['keep', 'move'] as const)('publishes %s consent only after a durable write, preserving the last answer on failure', async (word) => {
  const previous = word === 'keep' ? 'move' : 'keep';
  const read = vi.spyOn(configFile, 'readConfig').mockResolvedValue({ ...DEFAULT_CONFIG, keepChat: previous });
  const disk = Promise.withResolvers<Awaited<ReturnType<typeof configFile.writeConfig>>>();
  const write = vi.spyOn(configFile, 'writeConfig').mockReturnValueOnce(disk.promise).mockResolvedValue({ ok: true, value: undefined });
  try {
    const shared = await choices({ cwd: '/stand-in', db: ':memory:' }, doorsMap());
    const choice = chatChoice(shared);
    const changed = vi.fn(() => choice.answer());
    shared.changed(changed);
    const saving = choice.save(word);
    expect(choice.answer()).toBe(previous);
    expect(changed).not.toHaveBeenCalled();
    disk.resolve({ ok: false, error: 'disk full' });
    await expect(saving).rejects.toThrow('disk full');
    expect(choice.answer()).toBe(previous);
    expect(changed).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.any(String), { keepChat: word });
    expect(read).toHaveBeenCalledTimes(1);
    await choice.save(word);
    expect(choice.answer()).toBe(word);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveReturnedWith(word);
    expect(write).toHaveBeenCalledTimes(2);
  } finally { vi.restoreAllMocks(); }
});

describe('the word a role is given', () => {
  it('clears on nothing or auto, and takes the worker model on the worker', () => {
    expect(roleWord('worker', '')).toEqual({ ok: true, value: '' });
    expect(roleWord('worker', ' AUTO ')).toEqual({ ok: true, value: '' });
    expect(roleWord('worker', 'Sonnet')).toEqual({ ok: true, value: 'sonnet' });
    expect(roleWord('worker', 'opus')).toEqual({ ok: true, value: 'opus' });
    expect(roleWord('worker', 'HAIKU')).toEqual({ ok: true, value: 'haiku' });
  });

  it('still takes an identity or an adapter, a key adapter too, and refuses a bare word nothing here can run', () => {
    expect(roleWord('worker', 'codex:x-model')).toEqual({ ok: true, value: 'codex:x-model' });
    expect(roleWord('worker', 'codex')).toEqual({ ok: true, value: 'codex' });
    expect(roleWord('worker', KEY)).toEqual({ ok: true, value: KEY });
    const refused = roleWord('worker', 'turbo');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toBe('no such worker model: turbo · auto · opus · sonnet · haiku · <adapter:model>');
  });

  it('passes a role that spawns nothing through as it was said', () => {
    expect(roleWord('supervisor', 'turbo')).toEqual({ ok: true, value: 'turbo' });
  });

  // The owner, 2026-10-29: the picker's own row of an installed CLI, picked for the worker, was saved as the row's id — an
  // adapter nothing has — and the worker fell back as "not installed".
  it('takes an installed CLI’s own row as the worker that CLI runs, on the model the role runs there, and refuses one that runs none', () => {
    const [ONE = 'codex'] = ADAPTER_IDS;
    const [row] = candidates(NOTHING_SIGNED_IN, { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.reject(new Error('not dispatched')), planChat: () => true, planBin: () => '/installed/cli' });
    const id = row?.id ?? '';
    const now: RoleRow = { role: 'worker', model: identityOf(ONE, 'm-big'), by: 'detected default', why: '' };
    const picked = roleWord('worker', id, { now });
    expect(picked).toEqual({ ok: true, value: identityOf(ONE, 'm-big') });
    const chosen = picked.ok ? picked.value : '';
    const worker = roleRows({ chosen: { worker: chosen }, taskPin: '', repoPin: '', measured: [], adapters: [{ id: ONE, models: ['m-big', 'm-small'] }], fronts: [id], front: id }).find((r) => r.role === 'worker');
    expect(worker).toMatchObject({ model: identityOf(ONE, 'm-big'), by: 'chosen for this role' });
    // Off that adapter now, the adapter alone: the worker model's line names its model, as `/role worker <adapter>` does.
    expect(roleWord('worker', id, { now: { ...now, model: 'codex:x' } })).toEqual({ ok: true, value: ONE });
    expect(roleWord('reviewer', 'acp:cursor')).toEqual({ ok: false, error: 'acp:cursor runs no worker — that CLI opens only as your own agent, in a room of its own' });
    // A model server's row was saved as a worker nothing can run; the chat still takes it.
    const server = 'openai-compat:box:some-model';
    expect((['worker', 'reviewer'] as const).map((role) => roleWord(role, server))).toEqual(Array(2).fill({ ok: false, error: `${server} is a model server of yours: it answers the chat, and no task runs on one — choose an installed CLI, a model on your key or a local model here` }));
    expect(roleWord('front', server)).toEqual({ ok: true, value: server });
  });
});

// The review and the live walk of 2026-11-29: a project made for a line opened at the dial's default, with no chat chosen.
describe('the settings a project made for a line keeps', () => {
  it('are each choice the folder it was typed in keeps, and none of its ties outside', async () => {
    const shared = kept();
    await shared.save({ dialsHere: { '/home': 'full-auto' }, dials: { '/home': 'full-auto', '/other': 'plan' }, fullAuto: ['/home'], efforts: { '/home': 'high' }, workerModels: { '/home': 'opus' }, roles: { '/home': { front: 'codex:x-model' } }, pins: { '/home': 'codex' }, sizes: { '/home': { sidebar: 30 } }, linearTeams: { '/home': 'ENG' } });
    await shared.save(carriedFrom('/home', '/made', { own: true, atMachine: true }));
    await shared.save(carriedFrom('/home', '/asked', { own: false, atMachine: true }));
    const c = shared.config();
    // That the dial was set at this machine goes only with the user's own line.
    expect(['/made', '/asked'].map((at) => [c.dials[at], dialledHere(c, at, 'full-auto')])).toEqual([['full-auto', true], ['full-auto', false]]);
    expect([c.dials['/made'], c.fullAuto, c.efforts['/made'], c.workerModels['/made'], c.roles['/made'], c.pins['/made'], c.sizes['/made']]).toEqual(['full-auto', ['/home', '/made', '/asked'], 'high', 'opus', { front: 'codex:x-model' }, 'codex', { sidebar: 30 }]);
    expect([c.linearTeams, c.dials['/other'], c.dials['/home']]).toEqual([{ '/home': 'ENG' }, 'plan', 'full-auto']);
    // A folder that kept nothing gives nothing: what a folder gone from that path once kept is not the new project's.
    await shared.save(carriedFrom('/quiet', '/made', { own: true, atMachine: true }));
    expect([shared.config().dials['/made'], shared.config().fullAuto, shared.config().roles['/made']]).toEqual([undefined, ['/home', '/asked'], undefined]);
    expect(dialledHere(shared.config(), '/made', 'full-auto')).toBe(true);
    // Nor does a folder whose line was not typed at this machine.
    await shared.save({ dials: { '/made': 'full-auto' }, fullAuto: ['/home', '/made'], pins: { '/made': 'codex' } });
    await shared.save(carriedFrom('/home', '/made', { own: false, atMachine: false }));
    expect([shared.config().dials, shared.config().fullAuto, shared.config().pins]).toEqual([{}, ['/home'], {}]);
    expect(dialledHere(shared.config(), '/made', 'full-auto')).toBe(false);
  });
});

describe('the worker model, remembered', () => {
  it('keeps a worker model apart from a chosen identity, the last word winning, and auto clearing both', async () => {
    const shared = kept();
    const choose = roleChooser(shared, '/r');
    await choose('worker', 'codex:x-model');
    expect(shared.config().roles['/r']).toEqual({ worker: 'codex:x-model' });
    await choose('worker', 'sonnet');
    expect(shared.config().roles['/r']).toEqual({});
    expect(workerModelOf(shared.config(), '/r')).toBe('sonnet');
    await choose('worker', 'codex:x-model');
    expect(workerModelOf(shared.config(), '/r')).toBe('auto');
    await choose('worker', 'opus');
    await choose('worker', '');
    expect(shared.config().roles['/r']).toEqual({});
    expect(shared.config().workerModels).toEqual({});
  });

  // `/role worker <key adapter>` then `/role worker haiku`: the adapter names no model, so the two say different things.
  it('keeps an adapter chosen without a model beside the worker model, whichever came last', async () => {
    const shared = kept();
    const choose = roleChooser(shared, '/r');
    await choose('worker', KEY);
    await choose('worker', 'haiku');
    expect(shared.config().roles['/r']).toEqual({ worker: KEY });
    expect(workerModelOf(shared.config(), '/r')).toBe('haiku');
    await choose('worker', KEY);
    expect(workerModelOf(shared.config(), '/r')).toBe('haiku');
    await choose('worker', identityOf(KEY, 'x-model'));
    expect(workerModelOf(shared.config(), '/r')).toBe('auto');
    await choose('worker', 'opus');
    expect(shared.config().roles['/r']).toEqual({});
  });

  // A worker chosen first in a new folder took away the chat it had just been told was ready, and the first line asked which CLI chats.
  it.each([['worker', 'codex:x-model'], ['worker', 'opus'], ['reviewer', 'codex:x-model'], ['worker', '']] as const)('keeps the chat a new folder took from the others when its %s is set to "%s"', async (role, model) => {
    const shared = kept();
    await roleChooser(shared, '/other')('front', 'cli:x');
    expect(rolesIn(shared.config(), '/r')['front']).toBe('cli:x');
    await roleChooser(shared, '/r')(role, model);
    expect(rolesIn(shared.config(), '/r')['front']).toBe('cli:x');
    // A chat cleared on purpose stays cleared.
    await roleChooser(shared, '/r')('front', '');
    expect(rolesIn(shared.config(), '/r')['front']).toBeUndefined();
  });

  it('leaves another folder\'s worker model, and another role\'s choice, alone', async () => {
    const shared = kept();
    await roleChooser(shared, '/other')('worker', 'opus');
    await roleChooser(shared, '/r')('worker', 'sonnet');
    await roleChooser(shared, '/r')('reviewer', 'codex:x-model');
    expect(shared.config().workerModels).toEqual({ '/other': 'opus', '/r': 'sonnet' });
    expect(shared.config().roles['/r']).toEqual({ reviewer: 'codex:x-model' });
  });

  it('says what the worker model resolved to, or that headroom decides', () => {
    expect(roleSaid({ role: 'worker', model: 'codex:x-sonnet-5', by: 'follows the model you chose', why: 'sonnet: your worker model', line: 'sonnet' }, 'worker', 'sonnet')).toBe('worker model is sonnet: codex:x-sonnet-5 · sonnet: your worker model');
    expect(roleSaid(undefined, 'worker', 'opus')).toBe('worker model is opus: headroom decides the adapter');
  });

  // Made-up models whose lines end in the setting's two words (R18), read back off the table itself.
  it('says when the row\'s adapter cannot run the line, and names what answers instead', () => {
    const [ONE = 'codex'] = ADAPTER_IDS;
    const front = `${familyOfAdapter(ONE) ?? ONE}:x-sonnet-5`;
    const on = (adapters: RoleInput['adapters']): RoleRow | undefined => roleRows({ chosen: {}, taskPin: '', repoPin: '', measured: [], adapters, fronts: [front], front, workerModel: 'opus' }).find((r) => r.role === 'worker');
    const keyed = on([{ id: ONE, models: ['x-opus-5-5', 'x-sonnet-5'], billed: true }]);
    expect(roleSaid(keyed, 'worker', 'opus')).toBe(`worker model is opus — but ${ONE} runs no opus on your plan's login, so ${identityOf(ONE, 'x-sonnet-5')} answers: ${keyed?.why ?? ''}`);
    const lineless = on([{ id: ONE, models: ['x-sonnet-5'] }]);
    expect(roleSaid(lineless, 'worker', 'opus')).toContain(`— but ${ONE} runs no opus on your plan's login, so ${identityOf(ONE, 'x-sonnet-5')} answers`);
    const plan = on([{ id: ONE, models: ['x-opus-5-5', 'x-sonnet-5'] }]);
    expect(roleSaid(plan, 'worker', 'opus')).toBe(`worker model is opus: ${identityOf(ONE, 'x-opus-5-5')} · ${plan?.why ?? ''}`);
  });

  // The precedence already lands the key on the line's model: the name matches, but the line never reached it.
  it('says a key-billed adapter is off the line even when its own model is of that line', () => {
    const [ONE = 'codex'] = ADAPTER_IDS;
    const front = `${familyOfAdapter(ONE) ?? ONE}:x-opus-5-5`;
    const keyed = roleRows({ chosen: {}, taskPin: '', repoPin: '', measured: [], adapters: [{ id: ONE, models: ['x-opus-5-5', 'x-sonnet-5'], billed: true }], fronts: [front], front, workerModel: 'opus' }).find((r) => r.role === 'worker');
    expect(keyed?.model).toBe(identityOf(ONE, 'x-opus-5-5'));
    expect(keyed?.line).toBeUndefined();
    expect(roleSaid(keyed, 'worker', 'opus')).toBe(`worker model is opus — but ${ONE} runs no opus on your plan's login, so ${identityOf(ONE, 'x-opus-5-5')} answers: ${keyed?.why ?? ''}`);
  });
});

// `/role worker <key>` names the adapter only; what `/role` and `/model` say is read off the table, line and why.
describe('a key chosen for a role, routed by the worker model', () => {
  const MODELS = ['x-opus-5-5', 'x-sonnet-5-5', 'x-haiku-5-5'];
  const front = `${familyOfAdapter(KEY) ?? KEY}:x-opus-5-5`;
  const on = (chosen: RoleInput['chosen'], workerModel: RoleInput['workerModel'] = 'auto'): readonly RoleRow[] =>
    roleRows({ chosen, taskPin: '', repoPin: '', measured: [], adapters: [{ id: KEY, models: MODELS, billed: true }], fronts: [front], front, workerModel });

  it('says the adapter was taken and which line it runs', () => {
    const worker = on({ worker: KEY }, 'sonnet').find((r) => r.role === 'worker');
    expect(roleSaid(worker, 'worker', KEY)).toBe(`worker is ${KEY}, on the sonnet line: ${identityOf(KEY, 'x-sonnet-5-5')} · you chose it for worker · sonnet: your worker model`);
    const named = on({ worker: identityOf(KEY, 'x-opus-5-5') }, 'sonnet').find((r) => r.role === 'worker');
    expect(roleSaid(named, 'worker', identityOf(KEY, 'x-opus-5-5'))).toBe(`worker is ${identityOf(KEY, 'x-opus-5-5')}`);
  });

  it('says in /model which line the worker and the reviewer run, and why', () => {
    const routesSaid = (rows: readonly RoleRow[]): readonly string[] => rows.filter((r) => r.role === 'worker' || r.role === 'reviewer').map((r) => roleRunsSaid(r, rows));
    expect(routesSaid(on({ worker: KEY, reviewer: KEY }))).toEqual([
      // In a newcomer's words (walk 2, 2026-11-28): the model by its short name, and the one reason.
      'worker: x-opus-5-5 — you chose it',
      'reviewer: x-sonnet-5-5 — you chose it',
    ]);
    expect(routesSaid(on({ worker: KEY, reviewer: identityOf(KEY, 'x-haiku-5-5') }))[1]).toBe('reviewer: x-haiku-5-5 — you chose it');
  });
});


it('keeps installed Codex chat distinct from native worker and reviewer selections across reload', async () => {
  const dir = await mkdtemp(resolve('.native-choices-'));
  const path = join(dir, 'config.json');
  try {
    const seed = { ...DEFAULT_CONFIG, nativeCodex: { ...DEFAULT_CONFIG.nativeCodex, enabled: true }, roles: { '/repo': { front: 'codex-native-thread:cli' } } };
    expect((await configFile.writeConfig(path, seed)).ok).toBe(true);
    const shared = liveConfig(seed, async (patch) => {
      const saved = await configFile.writeConfig(path, patch);
      if (!saved.ok) throw new Error(saved.error);
    });
    for (const [role, model] of [['worker', 'gpt-6.1-sol'], ['reviewer', 'gpt-6-astra']] as const) {
      const chat = roleWord(role, 'codex-native-thread:cli');
      expect(chat).toEqual({ ok: false, error: 'Installed Codex is a chat connection, and its own login runs no task. `/chatgpt sign in` lets Codex run tasks on your ChatGPT plan; or choose a named native Codex model for workers and reviewers, whose login is separate.' });
      expect(workerOfFront('codex-native-thread:cli')).toBeNull();
      expect(rowOfWorker([{ id: 'codex-native-thread:cli' }], `codex-native:${model}`)).toBe('');
      const picked = roleWord(role, `codex-native-thread:${model}`);
      expect(picked).toEqual({ ok: true, value: `codex-native:${model}` });
      if (!picked.ok) throw new Error(picked.error);
      await roleChooser(shared, '/repo')(role, picked.value);
    }
    const reloaded = await configFile.readConfig(path);
    expect(reloaded.roles['/repo']).toEqual({ front: 'codex-native-thread:cli', worker: 'codex-native:gpt-6.1-sol', reviewer: 'codex-native:gpt-6-astra' });
    expect(reloaded.nativeCodex).toEqual(seed.nativeCodex);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
