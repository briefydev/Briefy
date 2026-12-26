// Workers on your API key, live (task row 109): a key given while the daemon runs is a worker for the next task, one switched
// off takes none, and the worker offers every model the key lists, strongest first — it ran Haiku 4.5 alone. Claude Code's
// whole harness runs on your Claude key too, beside Briefy's own light worker (task row 126).
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onHost } from './jail-fixture.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { MOVED_CALL } from '../core/words.js';
import { quietWorker } from '../evals/kit.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import { callsThenReport } from '../harness/request-fixture.js';
import { openPool } from '../harness/rooms-fixture.js';
import { NOTHING_SIGNED_IN, type AuthStatus } from '../providers/auth.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { useKeyRing, type KeyVendor } from '../providers/keys.js';
import type { AdapterId, PermissionRequest, SpawnOptions, WorkerAdapter } from './adapter.js';
import { codexServerFor, codexServers, otherCall, patchCall, shellCall, toolCall, type CodexCall } from './codex-server-fixture.js';
import { binaryRun, installedClaude, standInFor, type BinaryRun } from './plan-cli-fixture.js';
import { forbidHook } from './claude-stream.js';
import { heldRefusal } from './codex-hooks.js';
import { describePermission } from './describe.js';
import { rawSpawn, tempDir, tempRepo } from './fixture.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { adaptersFor, signedOutWorkers } from './index.js';
import { useOpenaiToken } from './openai-plan.js';
import type { Leased, Pool } from './pool.js';
import { executorFor, nativeCalled, nativeCommand, nativeEdit, nativeOwner, nativeTool } from './native-runtime-fixture.js';
import { collectedWorkerEvents } from './native-fixture.js';
import { model, noModel } from './raw-model-fixture.js';
import { jailFor, seatbeltProfile } from './jail.js';
import { plainSpec } from './jail-fixture.js';
import { heldOf } from './pool-room.js';
import { callRawTool } from './raw-tools.js';
import { opensOn } from './sandbox-for.js';
import { terminalWith } from './terminal-env-fixture.js';
import { openGate } from '../tools/open-run-fixture.js';
import { openLaunch } from '../tools/session-launch.js';
import * as setups from './worker-setup.js';

const CLAUDE_KEY = 'sk-ant-api03-kept-in-briefy-0123456789';
const LIVE: AuthStatus = { ...NOTHING_SIGNED_IN, live: true };
const sealed = new Map<string, string>();
let off: readonly KeyVendor[] = [];
useKeyRing(null);
const ringOn = (): void => {
  useKeyRing({ sealed: (door) => sealed.get(door) ?? null, off: (vendor) => off.includes(vendor), plan: () => false });
};
const ids = (auth: AuthStatus): readonly string[] => adaptersFor(auth).map((a) => a.capability.id);
/** Every worker adapter there is, each signed in. */
const everyWorker = (): readonly WorkerAdapter[] => adaptersFor({ ...NOTHING_SIGNED_IN, messagesKey: CLAUDE_KEY, responsesKey: 'sk-kept-in-briefy', codexLogin: true, ollama: true, ollamaModels: ['local'], nativeCodex: ok({ command: '/installed/codex', args: [] }) }, { planInstalled: true });

/** The pool the last boot made: as the daemon wires it, on a machine that confines, with a git that asks at a push. */
const daemon: { pool: Pool | null } = { pool: null };
const way = vi.fn(() => Promise.resolve(ok('config' as const)));
vi.mock('./pool.js', async (real) => {
  const actual = await real<typeof import('./pool.js')>(), claimed = { check: () => ok(undefined), owns: () => ok(undefined), closing: () => undefined, retired: () => undefined, failed: () => undefined };
  return { ...actual, createPool: (o: Parameters<typeof actual.createPool>[0]) => {
    daemon.pool = actual.createPool({ ...o, jail: 'seatbelt', open: { ...openLaunch, way, others: () => Promise.resolve([]) }, nativeOwner: () => ok(claimed), sessionAuthority: () => ok(1) });
    return daemon.pool;
  } };
});
/** A daemon whose user opens their own work and has dialled nothing here, on each adapter that may open, its workers standing
 *  in: `started`, what each was started with; `file`, a new task of the user's, typed in a terminal of its own; `start`, a
 *  worker on one. */
type Daemon = { readonly b: Awaited<ReturnType<typeof mustBoot>>; readonly adapters: readonly WorkerAdapter[]; readonly started: readonly SpawnOptions[]; readonly file: () => string; readonly start: (adapter: AdapterId, taskId?: string) => Promise<Leased> };
const onDaemon = async (body: (d: Daemon) => Promise<void>): Promise<void> => {
  vi.stubEnv('BRIEFY_JAIL', '');
  const started: SpawnOptions[] = [], quiet = quietWorker();
  const adapters = everyWorker().flatMap(({ capability }): readonly WorkerAdapter[] => (capability.mayOpen === undefined ? [] : [{ capability, spawn: (s) => { started.push(s); return { ...quiet.spawn(s), capability }; } }]));
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, adapters, dial: 'full-auto' });
  const file = (): string => {
    const filed = b.store.addTaskFrom({ kind: 'typed', ref: 't1', facts: { ranAsPerson: true }, terminal: terminalWith({ JAVA_HOME: '/opt/jdk' }) }, 'tidy the parser', 'implement');
    if (!filed.ok) throw filed.error;
    return filed.value;
  };
  const start: Daemon['start'] = async (adapter, taskId = file()) => {
    const got = await daemon.pool?.acquire({ adapter, taskId, mode: 'implement', branch: `feat/own-${taskId}-${String(started.length)}` });
    if (got?.ok !== true) throw new Error(got?.error ?? 'the boot made no pool');
    return got.value;
  };
  try {
    holdSettings({ [b.repo]: { ownWork: 'open' } });
    await body({ b, adapters, started, file, start });
  } finally { await b.stop(); holdSettings({}); vi.unstubAllEnvs(); }
};

/** The options of a worker a pool started open and then moved to the sandbox: what each call it still makes is held to. */
const onMoved = async (body: (o: SpawnOptions) => Promise<void>): Promise<void> => {
  const p = await openPool();
  try {
    await p.start('1');
    p.own.clear();
    p.move();
    expect(p.spawned).toHaveLength(1);
    for (const o of p.spawned) await body(o);
  } finally { await p.pool.close(); holdSettings({}); }
};

const NO_SUCH_CALL = 'its CLI has no such call';
/** What a session of the adapter's own, on these options, is told of one call. */
type Told = (adapter: WorkerAdapter, o: SpawnOptions) => Promise<string>;
/** What a command of its worker answers. */
type Ran = (adapter: WorkerAdapter, o: SpawnOptions, command: string) => Promise<string>;
type EveryCall = Readonly<Record<'shell' | 'fileEdit' | 'fetch' | 'mcpTool' | 'subAgent' | 'question' | 'briefyTool' | 'outsideCommand', Told | typeof NO_SUCH_CALL>>;
/** An adapter that declares `mayOpen` shows here that each kind of call its CLI makes is refused after a move:
 *  its tools and commands, its permission prompts and its questions. */
const LS = { command: 'ls' };
vi.mock('../providers/anthropic.js', async (real) => (await import('./raw-model-fixture.js')).standingIn(real));
vi.mock('../providers/openai.js', async (real) => (await import('./raw-model-fixture.js')).standingIn(real));
/** What the raw worker's own model is answered for one call. */
const rawTold = (name: string, input: unknown): Told => async (adapter, o) => {
  const answers: string[] = [];
  model.now = callsThenReport([{ name, input }], answers);
  const worker = adapter.spawn(o);
  try { for await (const e of worker.send('go on')) if (e.type === 'error') throw new Error(e.message); } finally { await worker.close(); }
  return answers.join('\n');
};
/** Its calls are `raw-tools.ts RAW_TOOLS`: none fetches, asks, reaches a server, starts an agent or leaves the sandbox. */
const RAW: EveryCall = {
  shell: rawTold('bash', LS), fileEdit: rawTold('write_file', { path: 'a.txt', content: 'x' }), briefyTool: rawTold('browser_do', { goal: 'open the page' }),
  fetch: NO_SUCH_CALL, mcpTool: NO_SUCH_CALL, subAgent: NO_SUCH_CALL, question: NO_SUCH_CALL, outsideCommand: NO_SUCH_CALL,
};
type Spawned = Parameters<typeof import('node:child_process').spawn>;
/** What a key's CLI is started with in the key's place; no forwarder listens there. */
const KEY_ENV = { ANTHROPIC_API_KEY: 'briefy-masked', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' };
vi.mock('./claude-key.js', async (real) => ({ ...await real<typeof import('./claude-key.js')>(), claudeOnKey: () => ({ env: KEY_ENV, forget: () => undefined }) }));
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>();
  return { ...actual, spawn: (...call: Spawned) => standInFor(call[1], call[2]) ?? codexServerFor(call[1], call[2]) ?? executorFor(call[1], call[2]) ?? actual.spawn(...call) };
});
vi.mock('../providers/native-session.js', async (real) => ({ ...await real<typeof import('../providers/native-session.js')>(), nativeSession: () => Promise.resolve(ok({ bin: '/pinned/codex', profile: '/private/profile', server: nativeOwner.server })) }));
vi.mock('../providers/native-control.js', async (real) => ({ ...await real<typeof import('../providers/native-control.js')>(), nativeAdmission: () => Promise.resolve(ok(undefined)), nativeProblem: () => undefined, nativeUsage: () => Promise.resolve(null) }));
/** `read` of the CLI the adapter's worker started, after a turn of it. */
const onCli = async (adapter: WorkerAdapter, o: SpawnOptions, read: (run: BinaryRun) => Promise<string>): Promise<string> => {
  installedClaude();
  // Nothing of the user's own setup is read here.
  vi.spyOn(setups, 'carrySetup').mockResolvedValue({ plugins: [], said: [], hooks: {}, servers: {} });
  const worker = adapter.spawn(o);
  try {
    for await (const e of worker.send('go on')) if (e.type === 'error') throw new Error(e.message);
    return await read(await binaryRun());
  } finally { await worker.close(); }
};
/** What the installed CLI is told of one call: by the hook it runs before every call, and where it asks leave for one. */
const cliTold = (tool: string, input: unknown): Told => (adapter, o) => onCli(adapter, o, async (run) => {
  const said = [await run.hooked({ tool, input }, 'worker-0-0'), await run.answers({ subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: 'u1' })].map((told) => JSON.stringify(told));
  return said.find((told) => !told.includes(MOVED_CALL)) ?? said.join('\n');
});
/** What a command answers that the CLI starts as it does each: by the prefix it was given, in its own environment, which
 *  has the CLI's `login`. */
const cliRuns = (login: Readonly<Record<string, string>>): Ran => (adapter, o, command) => onCli(adapter, o, ({ options: { env } }) => {
  expect(env).toMatchObject(login);
  return Promise.resolve(execFileSync(env?.['CLAUDE_CODE_SHELL_PREFIX'] ?? '', [command], { env, encoding: 'utf8' }));
});
const CLAUDE: EveryCall = {
  shell: cliTold('Bash', LS), fileEdit: cliTold('Write', { file_path: 'a.txt', content: 'x' }), fetch: cliTold('WebFetch', { url: 'https://example.com', prompt: 'read it' }),
  mcpTool: cliTold('mcp__docs__search', { query: 'x' }), subAgent: cliTold('Agent', { description: 'look', prompt: 'look' }), briefyTool: cliTold('mcp__briefy__browser_do', { goal: 'open the page' }),
  question: cliTold('AskUserQuestion', { questions: [{ question: 'Which name?', header: 'Name', multiSelect: false, options: [{ label: 'old', description: '' }, { label: 'new', description: '' }] }] }),
  outsideCommand: cliTold('mcp__briefy__outside', LS),
};
const nativeTold = (call: (o: SpawnOptions) => Parameters<typeof nativeCalled>[2]): Told => (adapter, o) => nativeCalled(adapter, o, call(o));
/** Its owner's policy turns sub-agents off, its web search runs at the vendor, and nobody is asked a question of its. What it
 *  is given of Briefy's own is held by `native-browser.ts`, on the same rules. */
const NATIVE: EveryCall = {
  shell: nativeTold(() => nativeCommand('ls')), fileEdit: nativeTold(({ cwd }) => nativeEdit(join(cwd, 'a.txt'))), mcpTool: nativeTold(() => nativeTool('docs', 'search')),
  fetch: NO_SUCH_CALL, subAgent: NO_SUCH_CALL, question: NO_SUCH_CALL, briefyTool: NO_SUCH_CALL, outsideCommand: NO_SUCH_CALL,
};
const codexTold = (call: CodexCall): Told => async (adapter, o) => {
  const servers = codexServers({ calls: [call] }), worker = adapter.spawn({ ...o, vendorHome: await tempDir() });
  try { expect(await collectedWorkerEvents(worker.send('go on'))).not.toContainEqual(expect.objectContaining({ type: 'error' })); } finally { await worker.close(); }
  return servers.flatMap((server) => server.said).join('\n');
};
/** Its question to the person is off, and what Briefy gives it runs through its commands. */
const CODEX: EveryCall = {
  shell: codexTold(shellCall('ls', {})), fileEdit: codexTold(patchCall('a.txt')), mcpTool: codexTold(toolCall('docs', 'search')),
  fetch: codexTold(otherCall('webrun', { search_query: [{ q: 'x' }] }, 'webSearch')), subAgent: codexTold(otherCall('collaborationspawn_agent', { message: 'look' }, 'collabAgentToolCall')),
  question: NO_SUCH_CALL, briefyTool: NO_SUCH_CALL, outsideCommand: NO_SUCH_CALL,
};
const AFTER_MOVE: Partial<Readonly<Record<AdapterId, EveryCall>>> = { 'claude-code': CLAUDE, 'claude-code-key': CLAUDE, codex: CODEX, 'codex-native': NATIVE, 'raw-openai': RAW, 'raw-anthropic': RAW, 'raw-ollama': RAW };
/** What the gate makes of a command of the administrator's from an open worker of `adapter`: the cards on auto-edits, and what
 *  full-auto parks. `now`: the CLI's own mode decides the call. No CLI's own settings are read for it. */
const adminAsked = async ({ capability }: WorkerAdapter, now: Pick<PermissionRequest, 'cliDecidesNow'>): Promise<readonly (readonly number[])[]> => {
  const work = await tempRepo(), command = 'sudo ls', start = { adapter: { capability }, taskId: '1', mode: 'implement' } as const;
  holdSettings({ [work]: { ownWork: 'open' } });
  const starts = opensOn({ jail: 'seatbelt', repo: work, bus: createBus(), traced: () => true, open: { ...openLaunch, way: () => Promise.resolve(ok('config')), others: () => Promise.resolve([]) } });
  await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each: [] }) ?? ok('config') } }));
  const { run, launch } = starts.runsOf(start), told: (readonly number[])[] = [];
  for (const dial of ['auto-edits', 'full-auto'] as const) {
    const { cards, parked, gate, close } = openGate(work, { dial, reply: 'deny', ...run }), { onPermission } = launch(work, gate);
    try {
      await onPermission?.({ ...describePermission('Bash', { command }, work), ...now });
      told.push([cards.length, parked.length]);
    } finally { close(); }
  }
  return told;
};
const RAW_RUNS: Ran = (adapter, o, command) => rawTold('bash', { command })(adapter, o);
/** An adapter that declares `mayOpen` shows here how a command of its worker runs. */
const RUNS: Partial<Readonly<Record<AdapterId, Ran>>> = { 'claude-code': cliRuns({}), 'claude-code-key': cliRuns(KEY_ENV), codex: (adapter, o, command) => codexTold(shellCall(command))(adapter, o), 'codex-native': (adapter, o, command) => nativeCalled(adapter, o, nativeCommand(command)), 'raw-openai': RAW_RUNS, 'raw-anthropic': RAW_RUNS, 'raw-ollama': RAW_RUNS };

afterEach(() => {
  vi.restoreAllMocks();
  noModel();
  holdSettings({});
  sealed.clear();
  off = [];
  useKeyRing(null);
  setCatalog(EMPTY_CATALOG);
});

describe('the worker on your API key', () => {
  it('offers the installed plan CLI where it is installed, without consulting an SDK login, beside the key’s choices', () => {
    const routes = ({ sessionLogin, planInstalled }: { readonly sessionLogin: boolean; readonly planInstalled: boolean }): readonly string[] =>
      adaptersFor({ ...NOTHING_SIGNED_IN, sessionLogin, messagesKey: CLAUDE_KEY }, { planInstalled }).map((a) => a.capability.id);
    expect(routes({ sessionLogin: false, planInstalled: true })).toEqual(['claude-code', 'claude-code-key', 'raw-anthropic']);
    expect(routes({ sessionLogin: true, planInstalled: false })).toEqual(['claude-code-key', 'raw-anthropic']);
  });
  it('says what pays for Codex as it stands now, on one worker kept throughout: the plan before the key, a lapsed plan still the plan', () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const found = adaptersFor({ ...NOTHING_SIGNED_IN, codexLogin: true }).find((a) => a.capability.id === 'codex');
    const plan = (o: { readonly held: boolean; readonly lapsed?: boolean }): void => { useOpenaiToken({ token: () => Promise.resolve(null), held: () => o.held, lapsed: () => o.lapsed === true }); };
    const paid = (): string | undefined => found?.capability.quota;
    try {
      plan({ held: true });
      expect(paid(), 'plan only').toBe('plan');
      sealed.set('api-key:openai', 'sk-kept-in-briefy-0123456789');
      ringOn();
      expect(paid(), 'both').toBe('plan');
      plan({ held: true, lapsed: true });
      expect(paid(), 'a lapsed plan with a key').toBe('plan');
      plan({ held: false });
      expect(paid(), 'key only').toBe('api');
      // The installed Codex runs on a login of its own, whatever Briefy holds.
      expect(codexNativeAdapterFor(null).capability.quota).toBe('plan');
    } finally { useOpenaiToken(null); vi.unstubAllEnvs(); }
  });
  // The role table says why a chosen Codex worker is absent: it waits on Briefy's own ChatGPT sign-in.
  it('names Codex as waiting on a sign-in exactly while it is not among the workers', () => {
    const said = (o: { readonly codexLogin: boolean }) => [ids({ ...NOTHING_SIGNED_IN, ...o }).includes('codex'), signedOutWorkers({ ...NOTHING_SIGNED_IN, ...o }).map((w) => w.id)];
    expect([said({ codexLogin: false }), said({ codexLogin: true })]).toEqual([[false, ['codex']], [true, []]]);
  });
  it('lets both vendors’ own CLIs, Codex on Briefy’s own sign-in and the workers whose model calls the daemon makes start open, and no other yet', () => {
    const all = everyWorker();
    expect(all.map((a) => a.capability.id)).toEqual(expect.arrayContaining(['claude-code', 'claude-code-key', 'codex', 'codex-native', 'raw-ollama', 'raw-openai', 'raw-anthropic']));
    expect(all.filter((a) => a.capability.mayOpen !== undefined).map((a) => a.capability.id)).toEqual(['claude-code', 'claude-code-key', 'codex', 'raw-openai', 'raw-anthropic', 'raw-ollama', 'codex-native']);
  });
  it('lets only a worker open whose every call after the move to the sandbox is refused', () => onMoved(async (o) => {
    for (const adapter of everyWorker().filter((a) => a.capability.mayOpen !== undefined)) {
      const made = Object.entries(AFTER_MOVE[adapter.capability.id] ?? {}).flatMap(([kind, told]) => (told === NO_SUCH_CALL ? [] : [{ kind, told }]));
      expect([adapter.capability.id, made.length > 0]).toEqual([adapter.capability.id, true]);
      for (const { kind, told } of made) expect([kind, await told(adapter, o)]).toEqual([kind, expect.stringContaining(MOVED_CALL)]);
    }
  }));
  onHost('lets only a worker open whose commands have the variables of the user’s terminal, and no login Briefy set', async () => {
    const cwd = await tempDir(), terminal = terminalWith({ JAVA_HOME: '/opt/jdk' }), allowed = (): Promise<'allow'> => Promise.resolve('allow');
    const command = `echo "seen:$JAVA_HOME ${['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'BRIEFY_OPENAI_TOKEN', 'CODEX_HOME'].map((name) => `\${${name}-none}`).join(' ')}"`;
    for (const adapter of everyWorker().filter((a) => a.capability.mayOpen !== undefined)) {
      const o = { ...rawSpawn({ cwd, onPermission: allowed }), vendorHome: await tempDir(), terminal, ...openLaunch.launch(cwd, allowed) };
      expect([adapter.capability.id, await RUNS[adapter.capability.id]?.(adapter, o, command)]).toEqual([adapter.capability.id, expect.stringContaining('seen:/opt/jdk none none none none none')]);
    }
  });
  it('lets only a worker open that is on manual where the dial was set elsewhere, with the user’s own rules and servers alone, in the terminal its task was typed in', () => onDaemon(async ({ b, adapters, started, start }) => {
    // Another client's move ends what stands here, back to the same position included.
    for (const position of ['auto-edits', 'full-auto'] as const) b.tasks.setProfile(position);
    for (const [text, own] of [['deploy on fridays', { owner: true }], ['deploy by hand', {}]] as const) b.store.insertMemory({ text, kind: 'rule', source: 'turn:t1', repo: b.repo, ...own });
    for (const [name, how] of [['mine', { here: true }], ['other', { sender: 'program', from: 'a program' }]] as const) expect((await b.front.run(`/context add ${name} index-server`, how)).ok).toBe(true);
    for (const { capability: { id, rulesFile } } of adapters) {
      const { open } = await start(id), o = started.at(-1);
      if (o === undefined) throw new Error('no worker was started');
      const rules = await readFile(join(o.cwd, rulesFile), 'utf8');
      expect([id, open, o.asYou !== undefined, o.profile, o.terminal?.variables()['JAVA_HOME'], o.context?.map((s) => s.name), ['deploy on fridays', 'deploy by hand'].map((text) => rules.includes(text))]).toEqual([id, true, true, 'manual', '/opt/jdk', ['mine'], [true, false]]);
    }
  }));
  it('leaves the administrator’s commands to a CLI’s own mode only while that mode decides, and asks at them on every worker where it does not', async () => {
    // Where no mode of a CLI decides: a card on auto-edits, and parked on full-auto. Where one does, on full-auto: neither, or parked all the same.
    const asked = [[1, 0], [0, 1]], left = { asked, decided: [0, 0] }, never = { asked, decided: [0, 1] }, told: (readonly [string, unknown])[] = [];
    for (const adapter of everyWorker().filter((a) => a.capability.mayOpen !== undefined)) told.push([adapter.capability.id, { asked: await adminAsked(adapter, {}), decided: (await adminAsked(adapter, { cliDecidesNow: true }))[1] }]);
    expect(Object.fromEntries(told)).toEqual({ 'claude-code': left, 'claude-code-key': left, codex: left, 'codex-native': never, 'raw-openai': never, 'raw-anthropic': never, 'raw-ollama': never });
  });
  // The native route takes no task over from another one.
  it('keeps work open through a move to a worker whose commands run in another shell, where git asks in both', () => onDaemon(async ({ adapters, started, start }) => {
    const all = adapters.map((a) => a.capability), moves = all.flatMap((from) => all.flatMap((to) => (from.mayOpen === to.mayOpen || [from.id, to.id].includes('codex-native') ? [] : [[from.id, to.id] as const])));
    expect(moves.length).toBeGreaterThan(0);
    for (const [from, to] of moves) {
      const moved = await daemon.pool?.rotate(await start(from), to);
      expect([from, to, moved?.ok === true && moved.value.open, started.at(-1)?.asYou !== undefined]).toEqual([from, to, true, true]);
    }
  }));
  it('lets no worker open on work a worker did in the sandbox', () => onDaemon(async ({ b, adapters, started, file, start }) => {
    for (const { capability: { id } } of adapters) {
      const taskId = file();
      holdSettings({ '': { ownWork: 'sandbox' } });
      await daemon.pool?.release(await start(id, taskId));
      holdSettings({ [b.repo]: { ownWork: 'open' } });
      const { open } = await start(id, taskId);
      expect([id, open, started.at(-1)?.asYou, (await start(id)).open]).toEqual([id, undefined, undefined, true]);
    }
  }));
  it('lets a worker open where git gave no answer the first time it was asked, and none where it gave none twice', () => onDaemon(async ({ adapters, start }) => {
    // Asked in one shell alone, so each lost answer is the same question's.
    const one = adapters.find((a) => a.capability.mayOpen === '/bin/sh'), lost = new Error('it did not answer in time');
    if (one === undefined) throw new Error('no adapter runs its commands in the shell of the checks');
    way.mockRejectedValueOnce(lost);
    const { open } = await start(one.capability.id);
    way.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
    expect([open, (await start(one.capability.id)).open]).toEqual([true, undefined]);
  }));
  it.each<readonly [string, (o: SpawnOptions) => Promise<unknown>]>([
    ['Claude Code’s hook', (o) => forbidHook(o)({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: LS, tool_use_id: 'c1', session_id: 's', transcript_path: '', cwd: o.cwd }, 'c1', { signal: new AbortController().signal })],
    ['Codex’s hook and approvals', (o) => Promise.resolve(heldRefusal(o, [['Bash', LS]]))],
    ['Briefy’s own tools', (o) => callRawTool(o, 'bash', LS)],
    ['the permission prompt', (o) => o.onPermission({ tool: 'Bash', input: LS, what: 'run: ls', blastRadius: 'the worktree', reversible: true })],
    ['a question', (o) => o.onAsk('which name?', ['old', 'new'])],
  ])('refuses a call made after the move to the sandbox at %s', (_gate, call) => onMoved(async (o) => {
    expect(JSON.stringify(await call(o))).toContain(MOVED_CALL);
  }));
  it('comes with a key kept while the daemon runs, and goes when it is switched off', () => {
    ringOn();
    expect(ids(LIVE)).toEqual([]);
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(ids(LIVE)).toEqual(['claude-code-key', 'raw-anthropic']);
    off = ['anthropic'];
    ringOn();
    expect(ids(LIVE)).toEqual([]);
  });

  it('is not the ring\'s on a boot that names its logins: an eval, a test, the dry run', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(ids(NOTHING_SIGNED_IN)).toEqual([]);
    expect(ids({ ...NOTHING_SIGNED_IN, messagesKey: CLAUDE_KEY })).toEqual(['claude-code-key', 'raw-anthropic']);
  });

  it('offers every model its key lists, strongest first, and starts on the strongest — Claude Code on it too, billed to it', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    setCatalog({ at: '2026-10-09T00:00:00.000Z', families: { 'anthropic-api': ['claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5'] } });
    for (const id of ['raw-anthropic', 'claude-code-key']) {
      const worker = adaptersFor(LIVE).find((a) => a.capability.id === id);
      expect([worker?.capability.models, worker?.capability.quota]).toEqual([['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'], 'api']);
    }
    // Your own CLI's room is on your plan's sign-in alone.
    expect(adaptersFor(LIVE).find((a) => a.capability.id === 'claude-code-key')?.room).toBeUndefined();
  });

  it('names the dated slots before its key has listed anything', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(adaptersFor(LIVE)[0]?.capability.models[0]).toBe('claude-opus-5-5');
  });
});

describe('a worker whose sandbox runs the user’s tool servers with their credentials', () => {
  it('has a sandbox that gives no task port, while every other worker’s and its own checks’ give one', async () => {
    const home = await tempDir(), w = { path: `${home}/wt`, branch: 'test/port', repo: home, base: '' };
    const without = everyWorker().filter((worker) => !seatbeltProfile(plainSpec(home, heldOf(undefined, home, w, worker))).includes('task-port'));
    expect(without.map((worker) => worker.capability.id)).toEqual(['codex-native']);
    const checks = jailFor(plainSpec(home, { noTaskPort: true })).forChecks().wrap('/usr/bin/true', []);
    expect(checks.args.join(' ')).toContain('(allow mach-priv-task-port (target same-sandbox))');
  });
});
