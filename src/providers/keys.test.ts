// The key ring (task row 109): your shell's key wins, then the one Briefy keeps; off is none; every reader is told of a change.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as processes from 'node:child_process';
import { keyAuth, keyIn, keysOf, NOTHING_SIGNED_IN } from './auth.js';
import { workerFaces } from './index.js';
import { err, ok, type Result } from '../core/result.js';
import { apiLimits, cliLogin, cliLoginStatuses, handShellKeys, heardSpent, keyNow, keyRows, KEYS, keysAsked, keysChanged, keysFromSaid, keysHeld, keysHere, keyVariables, secretsHidden, secretsKnown, keySource, type KeyVendor, keyVendorOf, onKeysChanged, onPlan, parkedWorkers, planBackSaid, sharedKeyFor, specOf, heldFault, spentHold, spentSaid, takeShellKeys, useKeyRing, useSessionPlan } from './keys.js';
import { useKeptOut } from '../core/secrets.js';
import * as claudeStatus from './claude-status.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from './openai-fixture.js';
import { onPlanLimit, planSpent, planTry, USAGE_LIMIT } from './plan-limits.js';
import { API_USAGE_LIMIT } from './key-limits.js';

vi.mock('node:child_process', { spy: true });

const CLAUDE_KEY = 'sk-ant-api03-kept-in-briefy-0123456789';
const SHELL_KEY = 'sk-ant-api03-from-the-shell-0123456789';
const OPENAI_KEY = 'sk-proj-kept-in-briefy-0123456789';

/** A ring over a map: what the sealed store holds, the switches the config keeps, whether a plan is held. */
const ring = (sealed: Readonly<Record<string, string>>, off: readonly KeyVendor[] = [], plan = false): { readonly opened: string[] } => {
  const opened: string[] = [];
  useKeyRing({ sealed: (door) => (opened.push(door), sealed[door] ?? null), off: (vendor) => off.includes(vendor), plan: () => plan });
  return { opened };
};

const env = { anthropic: process.env['ANTHROPIC_API_KEY'], openai: process.env['OPENAI_API_KEY'] };
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(processes.execFile).mockReset();
  useKeyRing(null);
  process.env['ANTHROPIC_API_KEY'] = env.anthropic ?? '';
  process.env['OPENAI_API_KEY'] = env.openai ?? '';
});

describe('the installed CLI keeps its own login', () => {
  it.each([
    { billing: 'api', plan: null },
    { billing: 'plan', plan: 'max' },
    { billing: null, plan: 'max' },
  ] as const)('keeps payment plan $plan for billing $billing independently of the reported subscription', async ({ billing, plan }) => {
    const login = vi.spyOn(claudeStatus, 'cliLogin').mockResolvedValue({ signedIn: true, billing, plan: 'max' });
    const statusEnv = { HOME: '/stand-in/home' };
    expect(await cliLogin('claude-code', '/selected/executable', statusEnv)).toEqual({ signedIn: true, billing, plan });
    expect(login).toHaveBeenCalledExactlyOnceWith('claude-code', '/selected/executable', statusEnv);
    expect(processes.execFile).not.toHaveBeenCalled();
  });

  it('maps installed fronts to their own selected executables, leaving unsupported status unknown', async () => {
    const run = vi.mocked(processes.execFile).mockImplementation((bin, _args, _options, callback) => {
      callback?.(null, bin === '/installed/plan' ? '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}' : bin === '/installed/agent' ? '{"authenticated":true}' : 'Logged in using ChatGPT', '');
      return new processes.ChildProcess();
    });
    expect(await cliLoginStatuses({ cli: '/installed/codex', plan: '/installed/plan', acp: (id) => `/installed/${id === 'cursor' ? 'agent' : id}` })).toEqual({
      'codex-native-thread:cli': { signedIn: true, billing: 'plan', plan: 'ChatGPT' },
      'claude-binary:cli': { signedIn: true, billing: 'plan', plan: 'max' },
      'acp:cursor': { signedIn: true, billing: null, plan: null },
      'acp:copilot': { signedIn: null, billing: null, plan: null },
    });
    expect(run.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['/installed/codex', ['login', 'status']], ['/installed/plan', ['auth', 'status', '--json']], ['/installed/agent', ['status', '--format', 'json']],
    ]);
    expect(await cliLoginStatuses({ cli: null, plan: null, acp: () => null })).toEqual({});
    expect(run).toHaveBeenCalledTimes(3);
  });

  it.each([
    { cli: 'codex', stdout: '', stderr: 'Logged in using ChatGPT\n', signedIn: true, billing: 'plan', plan: 'ChatGPT' },
    { cli: 'codex', stdout: 'Logged in using an API key - NON_SECRET_PREVIEW', stderr: '', signedIn: true, billing: 'api', plan: null },
    { cli: 'codex', stdout: 'Not logged in\n', stderr: '', signedIn: false, billing: null, plan: null },
    { cli: 'codex', stdout: 'unsupported status', stderr: '', signedIn: null, billing: null, plan: null },
    { cli: 'cursor', stdout: '{"authenticated":true,"email":"stand-in@example.com","token":"NON_SECRET"}', stderr: '', signedIn: true, billing: null, plan: null },
    { cli: 'cursor', stdout: '{"authenticated":false}', stderr: '', signedIn: false, billing: null, plan: null },
    { cli: 'cursor', stdout: '{"authenticated":"false"}', stderr: '', signedIn: null, billing: null, plan: null },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}', stderr: '', signedIn: true, billing: 'plan', plan: 'max' },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"console","subscriptionType":"max"}', stderr: '', signedIn: true, billing: 'api', plan: null },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"api_key","subscriptionType":"max"}', stderr: '', signedIn: true, billing: 'api', plan: null },
  ])('reduces $cli status to public login/payment facts: $stdout $stderr', async ({ cli, stdout, stderr, signedIn, billing, plan }) => {
    const run = vi.mocked(processes.execFile).mockImplementation((_bin, _args, _options, callback) => {
      callback?.(null, stdout, stderr);
      return new processes.ChildProcess();
    });
    const statusEnv = { HOME: '/stand-in/home' };
    expect(await cliLogin(cli, '/selected/executable', statusEnv)).toEqual({ signedIn, billing, plan });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.slice(0, 2)).toEqual(['/selected/executable', cli === 'codex' ? ['login', 'status'] : cli === 'cursor' ? ['status', '--format', 'json'] : ['auth', 'status', '--json']]);
    expect(run.mock.calls[0]?.[2]).toMatchObject({ env: statusEnv });
  });

  it.each([
    { code: 1, stdout: 'Not logged in', signedIn: false },
    { code: 2, stdout: 'Not logged in', signedIn: null },
    { code: 1, stdout: 'Logged in using ChatGPT', signedIn: null },
    { code: 1, stdout: 'Not logged in', killed: true, signedIn: null },
    { code: 1, stdout: 'Not logged in', signal: 'SIGTERM' as const, signedIn: null },
  ])('distinguishes a confirmed sign-out from a failed status process: $code $killed $signal', async ({ stdout, signedIn, ...failure }) => {
    const run = vi.mocked(processes.execFile).mockImplementation((_bin, _args, _options, callback) => {
      callback?.(Object.assign(new Error('status failed'), { cmd: 'status', ...failure }), stdout, '');
      return new processes.ChildProcess();
    });
    expect(await cliLogin('codex', '/selected/executable', {})).toEqual({ signedIn, billing: null, plan: null });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reports unsupported and unstartable status as unknown without guessing billing', async () => {
    const run = vi.mocked(processes.execFile).mockImplementation(() => { throw new Error('cannot spawn'); });
    expect(await cliLogin('copilot', '/installed/copilot', {})).toEqual({ signedIn: null, billing: null, plan: null });
    expect(run).toHaveBeenCalledTimes(0);
    expect(await cliLogin('codex', '/missing/codex', {})).toEqual({ signedIn: null, billing: null, plan: null });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro","token":"NON_SECRET_STAND_IN"}', login: { signedIn: true, how: 'claude.ai · pro', plan: 'pro' } },
    { stdout: '{"loggedIn":true,"authMethod":"api_key","subscriptionType":null,"token":"NON_SECRET_STAND_IN"}', login: { signedIn: true, how: 'api_key', plan: null } },
  ])('keeps CLI status separate from the key ring and chosen plan: $login.how', async ({ stdout, login }) => {
    process.env['ANTHROPIC_API_KEY'] = '';
    process.env['OPENAI_API_KEY'] = '';
    const { opened } = ring({ 'api-key:openai': OPENAI_KEY }, [], true);
    useSessionPlan('max');
    const run = vi.mocked(processes.execFile).mockImplementation((_bin, _args, _opts, callback) => {
      callback?.(null, stdout, '');
      return new processes.ChildProcess();
    });
    const env = { CLAUDE_CONFIG_DIR: '/stand-in/own-home' };
    try {
      expect(await claudeStatus.claudeLogin('/selected/cli', env)).toEqual(login);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.slice(0, 3)).toEqual(['/selected/cli', ['auth', 'status', '--json'], { env, timeout: 10_000 }]);
      expect(opened).toEqual([]);
      expect(keyNow('openai')).toBe(OPENAI_KEY);
      expect(workerFaces().find((f) => f.id === 'claude-code')?.paid).toBe('Max');
    } finally { useSessionPlan(null); }
  });
});

describe('the key ring', () => {
  it('reads the key Briefy keeps, once, until something changes', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    const { opened } = ring({ 'api-key:anthropic': CLAUDE_KEY });
    expect([keyNow('anthropic'), keyNow('anthropic'), keySource('anthropic')]).toEqual([CLAUDE_KEY, CLAUDE_KEY, 'sealed']);
    expect(opened).toEqual(['api-key:anthropic']);
    keysChanged();
    expect(keyNow('anthropic')).toBe(CLAUDE_KEY);
    expect(opened).toHaveLength(2);
  });

  // A local server's placeholder in the vendor's variable is no key: only a value in the vendor's own format is held.
  it('holds a shell key only in its vendor\'s format, and a sealed one as kept', () => {
    process.env['ANTHROPIC_API_KEY'] = 'ollama';
    process.env['OPENAI_API_KEY'] = '';
    ring({ 'api-key:openai': OPENAI_KEY });
    expect([keysHeld(), keyVariables(['ANTHROPIC_API_KEY'])]).toEqual([[OPENAI_KEY], []]);
    process.env['ANTHROPIC_API_KEY'] = SHELL_KEY;
    expect([keysHeld(), keyVariables(['ANTHROPIC_API_KEY', 'HOME'])]).toEqual([[SHELL_KEY, OPENAI_KEY], ['ANTHROPIC_API_KEY']]);
  });

  // A password in the person's words has no format: a value of their environment that no worker is given is hidden by its value.
  it('hides a held key and a kept-out value of the environment in the person’s words, and leaves the words', () => {
    process.env['OPENAI_API_KEY'] = '';
    ring({ 'api-key:openai': OPENAI_KEY });
    useKeptOut([{ said: 'the value of DB_PASSWORD', value: 'correct-Horse-9-battery-staple' }]);
    expect(secretsHidden(`use ${OPENAI_KEY} and correct-Horse-9-battery-staple`)).toBe('use [secret hidden] and [secret hidden]');
    expect(secretsKnown().map((k) => k.said)).toEqual(['a key Briefy holds', 'the value of DB_PASSWORD']);
    useKeptOut([]);
  });

  it('lets your shell win, and says so', () => {
    process.env['ANTHROPIC_API_KEY'] = SHELL_KEY;
    ring({ 'api-key:anthropic': CLAUDE_KEY });
    expect([keyNow('anthropic'), keySource('anthropic')]).toEqual([SHELL_KEY, 'env']);
  });

  it('switched off is none, kept or not, and its workers and chat family are parked', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    ring({ 'api-key:anthropic': CLAUDE_KEY, 'api-key:openai': OPENAI_KEY }, ['anthropic']);
    expect([keyNow('anthropic'), keyNow('openai')]).toEqual([null, OPENAI_KEY]);
    expect(keyRows().map((r) => [r.vendor, r.state, r.source])).toEqual([['anthropic', 'off', 'sealed'], ['openai', 'on', 'sealed']]);
    expect(parkedWorkers()).toEqual(['raw-anthropic', 'claude-code-key', 'anthropic-api']);
  });

  it('with no ring reads your shell alone: a test, or doctor before it opens the store', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    expect([keyNow('anthropic'), keySource('anthropic'), keyRows()[0]?.state]).toEqual([null, '', 'none']);
  });

  it('tells every reader of a change, and a reader that throws stops none of the others', () => {
    const heard: string[] = [];
    const stopA = onKeysChanged(() => {
      throw new Error('a reader that fails');
    });
    const stopB = onKeysChanged(() => heard.push('b'));
    keysChanged();
    stopA();
    stopB();
    keysChanged();
    expect(heard).toEqual(['b']);
  });

  it('gives rooms the key only of a vendor whose key their CLI reads under the same variable', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    process.env['OPENAI_API_KEY'] = '';
    ring({ 'api-key:anthropic': CLAUDE_KEY, 'api-key:openai': OPENAI_KEY });
    expect(sharedKeyFor('ANTHROPIC_API_KEY')).toBe(CLAUDE_KEY);
    // Qwen Code reads this variable for a server of its own: never the vendor's key.
    expect(sharedKeyFor('OPENAI_API_KEY')).toBeNull();
  });

  it('takes the words a person types', () => {
    expect([keyVendorOf('claude')?.vendor, keyVendorOf('Anthropic')?.vendor, keyVendorOf('openai')?.vendor, keyVendorOf('gemini')]).toEqual(['anthropic', 'anthropic', 'openai', null]);
    expect(specOf('anthropic').shape.test(CLAUDE_KEY)).toBe(true);
    expect(specOf('anthropic').shape.test(OPENAI_KEY)).toBe(false);
  });
});

describe('the logins a key changes, live', () => {
  it('reads the ring where the status is the daemon\'s own, and only there', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    process.env['OPENAI_API_KEY'] = '';
    ring({ 'api-key:anthropic': CLAUDE_KEY }, [], true);
    expect(keysOf({ ...NOTHING_SIGNED_IN, live: true })).toEqual({ messagesKey: CLAUDE_KEY, responsesKey: null, codexLogin: true });
    expect(keysOf(NOTHING_SIGNED_IN)).toEqual(NOTHING_SIGNED_IN);
  });

  it('asks a pasted key on its own, and reads each vendor\'s key from its own field', () => {
    expect(keyIn(keyAuth('openai', OPENAI_KEY), 'openai')).toBe(OPENAI_KEY);
    expect(keyIn(keyAuth('anthropic', CLAUDE_KEY), 'anthropic')).toBe(CLAUDE_KEY);
    expect(keyAuth('anthropic', CLAUDE_KEY).responsesKey).toBeNull();
  });
});

// Task row 125: what a plan gives with a key is said where the key is offered — and only for a plan that has it.
describe('the credit a plan gives with a key', () => {
  afterEach(() => {
    useSessionPlan(null);
  });

  it('is said on the key for a plan that includes it, and nowhere else', () => {
    useSessionPlan('max');
    expect(keyRows().find((r) => r.vendor === 'anthropic')?.perk).toBe('your plan includes $100 (Max) or $200 (Ultra) of API credit a month · claim it on claude.ai');
    expect(keyRows().find((r) => r.vendor === 'openai')?.perk).toBeUndefined();
    useSessionPlan('pro');
    expect(keyRows().find((r) => r.vendor === 'anthropic')?.perk).toBeUndefined();
    useSessionPlan(null);
    expect(keyRows().find((r) => r.vendor === 'anthropic')?.perk).toBeUndefined();
  });
});

// Task row 125: each agent as the sidebar names it, with what pays for its work where Briefy knows it.
// 2026-11-27: the owner's key had been refused for two weeks — `401 invalid x-api-key` in the daemon's log at every
// refresh — and every surface said `on`.
// An outside review, 2026-12-11: a daemon keeps the shell it first started from, so a key exported later read "none" until
// `briefy restart`, while `briefy doctor` in that shell said it was found. Each `briefy` hands its shell's keys now.
describe('a shell\'s keys, handed to the daemon already running', () => {
  const NEWER = 'sk-ant-api03-from-a-newer-shell-0123456789';

  it('uses the newest one handed over the daemon\'s own start and the pasted one, and says it is the shell\'s', () => {
    process.env['ANTHROPIC_API_KEY'] = SHELL_KEY;
    ring({ 'api-key:anthropic': CLAUDE_KEY });
    let told = 0;
    const stop = onKeysChanged(() => { told += 1; });
    expect(handShellKeys({ ANTHROPIC_API_KEY: NEWER })).toEqual(['anthropic']);
    expect([keyNow('anthropic'), keySource('anthropic'), told]).toEqual([NEWER, 'env', 1]);
    // The same key again changes nothing and tells nobody.
    expect(handShellKeys({ ANTHROPIC_API_KEY: NEWER })).toEqual([]);
    expect(told).toBe(1);
    stop();
  });

  it('reaches a daemon that started with no key, and a shell with none takes nothing away', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    ring({});
    expect(keyNow('anthropic')).toBeNull();
    handShellKeys({ ANTHROPIC_API_KEY: SHELL_KEY });
    expect(keyNow('anthropic')).toBe(SHELL_KEY);
    expect(handShellKeys({})).toEqual([]);
    expect(handShellKeys({ ANTHROPIC_API_KEY: '' })).toEqual([]);
    expect(keyNow('anthropic')).toBe(SHELL_KEY);
  });

  it('asks again about a key its vendor refused, and a switched-off vendor stays off', () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    const [claude] = KEYS;
    if (claude === undefined) throw new Error('a vendor takes a key');
    ring({ [claude.door]: CLAUDE_KEY });
    keysAsked({ answered: [], failed: [`${claude.family}: 401 invalid x-api-key`] });
    expect(keyRows()[0]?.refused).toBe(true);
    handShellKeys({ ANTHROPIC_API_KEY: SHELL_KEY });
    expect(keyRows()[0]?.refused).toBeUndefined();
    ring({ [claude.door]: CLAUDE_KEY }, ['anthropic']);
    handShellKeys({ ANTHROPIC_API_KEY: SHELL_KEY });
    expect(keyNow('anthropic')).toBeNull();
  });

  it('is forgotten with the ring a daemon starts on, and takes only the key variables it reads', async () => {
    process.env['ANTHROPIC_API_KEY'] = '';
    process.env['OPENAI_API_KEY'] = '';
    ring({});
    expect(await takeShellKeys({ OPENAI_API_KEY: OPENAI_KEY, HOME: '/elsewhere' })).toEqual(ok(['openai']));
    expect(keyNow('openai')).toBe(OPENAI_KEY);
    ring({});
    expect(keyNow('openai')).toBeNull();
    expect((await takeShellKeys(['not', 'a', 'map'])).ok).toBe(false);
  });
});

describe('where a key comes from, said', () => {
  it('names each key that is on with its source for `/models`, and none that is off or missing', () => {
    expect(keysFromSaid([
      { vendor: 'anthropic', name: 'Claude API key', state: 'on', source: 'env' },
      { vendor: 'openai', name: 'OpenAI API key', state: 'on', source: 'sealed', refused: true },
    ])).toEqual(['Claude API key · from your shell', 'OpenAI API key · pasted with /key · refused by its vendor at the last ask — /key <vendor> opens a hidden box for a new one']);
    expect(keysFromSaid([{ vendor: 'anthropic', name: 'Claude API key', state: 'off', source: 'env' }, { vendor: 'openai', name: 'OpenAI API key', state: 'none', source: '' }])).toEqual([]);
  });

  it('tells `briefy doctor` which key this shell hands Briefy, over a pasted one, which you switched off, and which was refused', () => {
    const none = (): boolean => false;
    expect(keysHere(new Set(['anthropic']), none, { ANTHROPIC_API_KEY: SHELL_KEY }, [])).toEqual(['your Claude API key (from your shell: ANTHROPIC_API_KEY, used over the one pasted with /key)']);
    // Switched off says so, and not what its vendor said of it: nothing runs on it either way.
    expect(keysHere(new Set(['openai']), (v) => v === 'openai', {}, ['openai'])).toEqual(['your OpenAI API key (pasted with /key, switched off — /key on)']);
    expect(keysHere(new Set(), none, { OPENAI_API_KEY: SHELL_KEY }, ['openai'])).toEqual(['your OpenAI API key (from your shell: OPENAI_API_KEY, refused by its vendor at the last ask — /key <vendor> opens a hidden box for a new one)']);
    expect(keysHere(new Set(), none, {}, [])).toEqual([]);
  });
});

describe('a key its vendor refuses', () => {
  const [first, second] = KEYS;
  if (first === undefined || second === undefined) throw new Error('two vendors take a key');
  const refusedNow = (): readonly (boolean | undefined)[] => keyRows().map((r) => r.refused);

  it('is said on its row from the landing that was refused until one that answers, and a list not reached says nothing', () => {
    process.env[first.env] = '';
    process.env[second.env] = '';
    ring({ [first.door]: CLAUDE_KEY, [second.door]: OPENAI_KEY });
    expect(refusedNow()).toEqual([undefined, undefined]);
    // Each landing also says who is refused now, for the catalog file `briefy doctor` reads: [that, the rows].
    const landed = (asked: Parameters<typeof keysAsked>[0]): readonly unknown[] => [keysAsked(asked), refusedNow()];
    expect(landed({ answered: [second.family], failed: [`${first.family}: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`] })).toEqual([[first.vendor], [true, undefined]]);
    // Not reached: nothing is known about the key, so nothing changes.
    expect(landed({ answered: [], failed: [`${first.family}: fetch failed`, `${second.family}: fetch failed`] })).toEqual([[first.vendor], [true, undefined]]);
    expect(landed({ answered: [first.family], failed: [] })).toEqual([[], [undefined, undefined]]);
  });

  it('is said only of a key that is on: switched off, its row says off', () => {
    process.env[first.env] = '';
    ring({ [first.door]: CLAUDE_KEY }, [first.vendor]);
    keysAsked({ answered: [], failed: [`${first.family}: 403 permission denied`] });
    expect(keyRows().find((r) => r.vendor === first.vendor)).toMatchObject({ state: 'off' });
    expect(keyRows().find((r) => r.vendor === first.vendor)?.refused).toBeUndefined();
  });
});

describe('who runs, and on what', () => {
  afterEach(() => {
    useSessionPlan(null);
  });

  it('names the plan an agent runs on, Briefy’s own workers by the key they bill, and nothing it does not know', () => {
    useSessionPlan('max');
    const faces = new Map(workerFaces().map((f) => [f.id, f]));
    expect(faces.get('claude-code')).toMatchObject({ name: 'Claude Code', paid: 'Max' });
    expect(faces.get('raw-anthropic')).toMatchObject({ name: 'Briefy', paid: 'key' });
    expect(faces.get('claude-code-key')).toMatchObject({ name: 'Claude Code', paid: 'key' });
    expect(faces.get('raw-ollama')).toMatchObject({ name: 'Briefy', paid: 'this machine' });
    expect(faces.get('gemini')).toMatchObject({ name: 'Gemini', paid: '' });
    useSessionPlan(null);
    expect(new Map(workerFaces().map((f) => [f.id, f])).get('claude-code')?.paid).toBe('');
  });
});

// S206: the ChatGPT connection's sharing limit — the chat and the supervisor wait on it, and come back when it answers.
describe('a plan whose usage is spent', () => {
  afterEach(() => {
    vi.useRealTimers();
    plansBack();
  });
  const ON_PLAN = `${SPENT_SPEC.plan.family}:m1`;

  it('holds a call on that plan alone, in one sentence, until its reset', () => {
    expect(spentHold(ON_PLAN)).toBeNull();
    planOut();
    expect(spentHold(`${SPENT_SPEC.family}:m1`)).toBeNull();
    expect(spentHold(ON_PLAN)).toBe('ChatGPT plan: subscription sharing limit reached. Requests through this ChatGPT connection are paused. Your overall plan may still have usage left. Review app limits at https://chatgpt.com/settings/usage, or wait for the applicable reset.');
    const resets = Date.now() + 86_400_000;
    planOut(resets);
    expect(spentHold(ON_PLAN)).toContain('— resets ');
    expect(spentHold(ON_PLAN, resets + 1)).toBeNull();
    // The plan's wave 6: the held turn's error carries the hold as its fault — what, why and the reset — with no command.
    expect(heldFault(ON_PLAN)).toEqual({ fault: spentSaid(SPENT_SPEC, resets) });
    expect([heldFault(`${SPENT_SPEC.family}:m1`), heldFault(ON_PLAN, resets + 1)]).toEqual([{}, {}]);
  });

  it('is heard once from its own words, never re-armed by the sentence a held call was told', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    heardSpent('rate limited');
    expect(planSpent(SPENT_SPEC.plan.adapter)).toBeNull();
    heardSpent(SPENT_PLAN);
    expect(planSpent(SPENT_SPEC.plan.adapter)).toEqual({ resetsAt: null, until: 1_300_000 });
    vi.setSystemTime(1_060_000);
    heardSpent(spentHold(ON_PLAN) ?? '');
    expect(planSpent(SPENT_SPEC.plan.adapter)).toEqual({ resetsAt: null, until: 1_300_000 });
  });

  it('refuses a call while held without making it, and an answer clears the limit', async () => {
    let calls = 0;
    const call = (): Promise<ReturnType<typeof ok<string>>> => { calls += 1; return Promise.resolve(ok('yes')); };
    planOut();
    const held = await onPlan(ON_PLAN, call);
    expect([held.ok, calls]).toEqual([false, 0]);
    planOut(Date.now() - 1);
    expect(await onPlan(ON_PLAN, call)).toEqual(ok('yes'));
    expect([calls, planSpent(SPENT_SPEC.plan.adapter)]).toEqual([1, null]);
    expect(await onPlan(ON_PLAN, () => Promise.resolve(err(SPENT_PLAN)))).toEqual(err(SPENT_PLAN));
    expect(planSpent(SPENT_SPEC.plan.adapter)).not.toBeNull();
  });

  // The owner, 22:01: "its reset now", typed on the limit's card just after ChatGPT's own reset.
  it('is tried once on your word, past a reset still to come: held again on a refusal, cleared on an answer', async () => {
    let calls = 0;
    const answering = (): Promise<ReturnType<typeof ok<string>>> => { calls += 1; return Promise.resolve(ok('yes')); };
    planOut(Date.now() + 86_400_000);
    planTry(SPENT_SPEC.plan.adapter);
    expect(await onPlan(ON_PLAN, () => Promise.resolve(err(SPENT_PLAN)))).toEqual(err(SPENT_PLAN));
    expect(spentHold(ON_PLAN)).toContain('ChatGPT plan: subscription sharing limit reached');
    planTry(SPENT_SPEC.plan.adapter);
    expect(await onPlan(ON_PLAN, answering)).toEqual(ok('yes'));
    expect([calls, planSpent(SPENT_SPEC.plan.adapter)]).toEqual([1, null]);
  });

  it('says the plan is back only for its own usage limit answering again', () => {
    const word = { adapter: SPENT_SPEC.plan.adapter, status: 'allowed', window: USAGE_LIMIT };
    expect(planBackSaid(word)).toBe('ChatGPT plan answers again — Briefy’s chat and supervisor are back on it');
    expect([planBackSaid({ ...word, status: 'rejected' }), planBackSaid({ ...word, window: 'five_hour' }), planBackSaid({ ...word, adapter: 'claude-code' })]).toEqual([null, null, null]);
  });
});

it('holds supervisor API calls after a specified spend limit without changing the selected route', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
  let saved: Readonly<Record<string, number | null>> = {};
  const bind = (): void => { useKeyRing({ sealed: () => null, off: () => false, plan: () => false, limits: { saved, keep: (next) => { saved = next; } } }); };
  bind();
  // The daemon's existing quota subscriber persists what it hears, including during ring replacement.
  const off = onPlanLimit((e) => { if (e.window === API_USAGE_LIMIT) apiLimits.accept(e.adapter, e.resetsAt, e.status); });
  try {
    const spec = specOf('anthropic');
    const candidate = `${spec.family}:test`;
    let calls = 0;
    const call = (): Promise<Result<never, string>> => { calls += 1; return Promise.resolve(err('API Error: 400 You have reached your specified API usage limits. You will regain access on 2026-11-01')); };
    await onPlan(candidate, call);
    await onPlan(candidate, call);
    expect(calls).toBe(1);
    expect(spentHold(candidate)).toContain('2026-11-01');
    expect(spentHold(candidate)).toContain('Billing');
    const before = saved;
    bind();
    expect(saved).toEqual(before);
    await onPlan(candidate, call);
    expect(calls).toBe(1);
  } finally { off(); useKeyRing(null); vi.useRealTimers(); }
});
