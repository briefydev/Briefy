// The own-login user policy: advisory default, one remembered heads-up, explicit stops, honest ledger activity.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { access, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { ONE_WEEK } from '../core/meter.js';
import { localMinute } from '../core/time.js';
import { openStore, type Store } from '../memory/store.js';
import type { AppServer, Notice } from '../providers/codex-app.js';
import { briefyCodexProfile } from '../providers/login-homes.js';
import { nativeSignIn, nativeStatus } from '../providers/native-chat.js';
import * as sessions from '../providers/native-session.js';
import * as bins from '../providers/cli-bins.js';
import * as processes from 'node:child_process';
import { quoted } from '../core/shell.js';
import { tempDir } from '../workers/fixture.js';
import { execFileReply } from '../providers/openai-fixture.js';
import { createAsker } from './ask.js';
import { nativeLogin } from './native-login.js';
import { nativeLoginCommand } from './native-settings.js';

const person = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os')>();
  return { ...actual, homedir: () => person.home === '' ? actual.homedir() : person.home };
});
vi.mock('node:child_process', { spy: true });

let used: number | null = 86;
let ordinary: boolean | null = true;
let account = 'chatgpt';
let reset = 0;
let usageDown: string | null = null;
let observer: ((notice: Notice) => void) | null = null;
const methods: { method: string; params: unknown }[] = [];
const server: AppServer = {
  alive: () => true, listen: () => () => undefined, asks: () => () => undefined, watch: (on) => { observer = on; return () => undefined; },
  call: (method, params) => {
    methods.push({ method, params });
    if (method === 'account/rateLimits/read' && usageDown !== null) return Promise.resolve(err(usageDown));
    return Promise.resolve(ok(method === 'account/read' ? { account: { type: account } } : { ordinaryUsageAllowed: ordinary, rateLimits: { limitId: 'codex', primary: used === null ? null : { usedPercent: used, windowDurationMins: ONE_WEEK, resetsAt: reset }, secondary: null } }));
  },
};
let stops = 0;
vi.mock('../providers/native-owner.js', () => ({ stopNativeOwner: () => { stops += 1; return Promise.resolve(ok(undefined)); } }));
vi.mock('../providers/native-session.js', () => ({ nativeSession: () => Promise.resolve(ok({ server, bin: '/not-run', profile: '/synthetic-profile' })) }));
const tick = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
const cleanup: { readonly asker: ReturnType<typeof createAsker>; readonly store: Store }[] = [];
const up = (patch: Partial<Config['nativeCodex']> = {}) => {
  let config: Config = { ...DEFAULT_CONFIG, nativeCodex: { ...DEFAULT_CONFIG.nativeCodex, enabled: true, ...patch } };
  const opened = openStore(':memory:');
  if (!opened.ok) throw opened.error;
  const store = opened.value, bus = createBus(), asker = createAsker(bus);
  cleanup.push({ asker, store });
  const asked: string[] = [];
  bus.subscribe((e) => { if (e.type === 'question.asked') asked.push(e.text); });
  const deps = { config: () => config, save: (p: Partial<Config>) => { config = { ...config, ...p }; return Promise.resolve(); }, store, asker };
  return { deps, store, asker, asked, config: () => config, control: nativeLogin(deps) };
};
beforeEach(() => { usageDown = null; used = 86; ordinary = true; account = 'chatgpt'; reset = Math.floor(Date.now() / 1000) + ONE_WEEK * 60; methods.length = 0; observer = null; stops = 0; });

afterEach(async () => { for (const f of cleanup.splice(0)) { f.asker.denyAll(); await tick(); f.store.close(); } });

const admitted = async () => { used = 1; const f = up(); expect((await f.control.admit()).ok).toBe(true); return f; };

describe('the native sign-in command for this Briefy home', () => {
  // A person's home is a real path: the profile refuses a linked parent, and a jail's /tmp root is one on macOS.
  beforeEach(async () => { person.home = realpathSync(await tempDir()); });
  afterEach(() => { person.home = ''; vi.unstubAllEnvs(); });
  // The run's temp root behind a link, as a jail's /tmp is on macOS: these must pass there too, not only on a real root.
  let tmp: string | undefined;
  beforeAll(async () => { const link = join(await tempDir(), 'tmp'); await symlink(await tempDir(), link); tmp = process.env['TMPDIR']; process.env['TMPDIR'] = link; });
  afterAll(() => { if (tmp === undefined) delete process.env['TMPDIR']; else process.env['TMPDIR'] = tmp; });

  it.each([
    ['Logged in using ChatGPT', 0, true, 'signed in to ChatGPT'],
    ['Not logged in', 1, false, 'signed out'],
    ['Logged in using an API key - never-report-this', 0, false, 'API key login; ChatGPT sign-in required'],
    ['Logged in using a new method', 0, false, 'status unavailable'],
    ['never-report-this', 0, false, 'status unavailable'],
    ['Logged in using ChatGPT', 1, false, 'status unavailable'],
  ] as const)('reports native authentication from vendor status: %s', async (response, code, ready, detail) => {
    const profile = await briefyCodexProfile();
    if (!profile.ok) throw new Error(profile.error);
    const session = vi.spyOn(sessions, 'nativeSession');
    const bin = vi.spyOn(bins, 'onPath').mockReturnValue('/not-run');
    const probe = vi.spyOn(processes, 'execFile').mockImplementation(execFileReply(() => ({ code, stderr: response })));
    try {
      const state = await nativeStatus();
      if (!state.ok) throw new Error(state.error);
      expect({ ready: state.value.ready, detail: state.value.detail }).toEqual({ ready, detail });
      expect(state.value.profile).toContain('.local/share/briefy-native-profiles/codex/');
      expect(JSON.stringify(state.value)).not.toContain('never-report-this');
      expect(probe).toHaveBeenCalledExactlyOnceWith('/not-run', ['login', 'status', '-c', 'cli_auth_credentials_store="file"'], {
        cwd: profile.value, env: { HOME: profile.value, CODEX_HOME: profile.value, PATH: process.env['PATH'], LANG: 'en_US.UTF-8' },
        encoding: 'utf8', timeout: 10000, maxBuffer: 65536,
      }, expect.any(Function));
      expect(session).not.toHaveBeenCalled();
      expect(await readdir(profile.value)).toEqual([]);
      bin.mockReturnValue(null);
      expect(await nativeStatus()).toEqual(ok({ ...state.value, ready: false, detail: 'status unavailable' }));
      expect(probe).toHaveBeenCalledOnce();
    } finally { probe.mockRestore(); bin.mockRestore(); session.mockRestore(); }
  });

  it('moves aside a config that could end the sign-in before vendor status can load it', async () => {
    const profile = await briefyCodexProfile();
    if (!profile.ok) throw new Error(profile.error);
    const file = join(profile.value, 'config.toml'), text = 'forced_login_method = "api"\n';
    await writeFile(file, text);
    const bin = vi.spyOn(bins, 'onPath').mockReturnValue('/not-run'), held: boolean[] = [];
    const probe = vi.spyOn(processes, 'execFile').mockImplementation(execFileReply(() => { held.push(existsSync(file)); return { code: 0, stderr: 'Logged in using ChatGPT' }; }));
    try {
      expect(await nativeStatus()).toMatchObject({ ok: true, value: { ready: true } });
      expect(held).toEqual([false]);
      expect(await readFile(`${file}.set-aside`, 'utf8')).toBe(text);
    } finally { probe.mockRestore(); bin.mockRestore(); }
  });

  it('shows and configures the same separate profile used by this home’s sessions', async () => {
    const home = await tempDir();
    vi.stubEnv('BRIEFY_HOME', home);
    const profile = await briefyCodexProfile();
    if (!profile.ok) throw new Error(profile.error);
    const args = [`CODEX_HOME=${profile.value}`, 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'];
    expect(await nativeSignIn()).toEqual(ok({ command: '/usr/bin/env', args }));
    const command = ['/usr/bin/env', ...args].map(quoted).join(' ');
    expect(await nativeLoginCommand()).toBe(command);
    const f = up();
    expect(await f.control.configure([])).toEqual(ok(expect.stringContaining(command)));
    expect(await f.control.configure(['native'])).toEqual(ok(expect.stringContaining(command)));
    vi.stubEnv('BRIEFY_HOME', await tempDir());
    expect(await nativeLoginCommand()).not.toBe(command);
    vi.stubEnv('BRIEFY_HOME', home);
    expect(await nativeLoginCommand()).toBe(command);
  });

  // A folder is made where the user turns the login on, never where a screen only shows the command.
  it('makes the profile folder when the login is turned on, not when its command is shown', async () => {
    vi.stubEnv('BRIEFY_HOME', await tempDir());
    const profile = await briefyCodexProfile({ create: false });
    if (!profile.ok) throw new Error(profile.error);
    const there = (): Promise<boolean> => access(profile.value).then(() => true, () => false);
    // Unmade, the folder still gives the same command and no error, so no answer gains a line for it.
    expect(await nativeSignIn({ create: false })).toEqual(ok({ command: '/usr/bin/env', args: [`CODEX_HOME=${profile.value}`, 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'] }));
    await nativeLoginCommand();
    const shown = await there();
    expect([shown, (await up().control.configure(['native'])).ok, await there()]).toEqual([false, true, true]);
  });

  it('shows the unchanged person’s folder for the default Briefy home', async () => {
    vi.stubEnv('BRIEFY_HOME', join(homedir(), '.briefy'));
    expect(await nativeSignIn()).toEqual(ok({
      command: '/usr/bin/env',
      args: [`CODEX_HOME=${join(homedir(), '.local/share/briefy-native-profiles/codex/briefy')}`, 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'],
    }));
  });

  it('shows a resolution error and refuses to enable an unusable home without changing preferences', async () => {
    vi.stubEnv('BRIEFY_HOME', 'relative');
    const failure = await nativeSignIn();
    if (failure.ok) throw new Error('an unusable home produced a sign-in command');
    expect(failure.error).toContain('BRIEFY_HOME');
    expect(await nativeLoginCommand()).toBe(failure.error);
    const f = up();
    await f.deps.save({ nativeCodex: { ...f.config().nativeCodex, enabled: false } });
    const before = f.config();
    expect(await f.control.configure([])).toEqual(ok(expect.stringContaining(failure.error)));
    expect(await f.control.configure(['native'])).toEqual(failure);
    expect(f.config()).toEqual(before);
  });
});

describe('the native Codex usage choice', () => {
  it('holds every new native turn after an unconfirmed interruption and stops its private owner once', async () => {
    const f = await admitted();
    const before = methods.length;
    expect((await f.control.halt('Restart Briefy after the unconfirmed interruption.')).ok).toBe(true);
    expect((await f.control.halt('Restart Briefy after the unconfirmed interruption.')).ok).toBe(true);
    expect((await f.control.admit()).ok).toBe(false);
    expect(methods).toHaveLength(before);
    expect(stops).toBe(1);
    expect(f.asker.pending()).toHaveLength(1);
  });

  it('shows the heads-up on an account update before another turn is requested', async () => {
    const f = await admitted();
    const send = (rateLimits: unknown): void => { observer?.({ method: 'account/rateLimits/updated', params: { rateLimits } }); };
    send({ limitId: 'codex', primary: { usedPercent: 85, windowDurationMins: ONE_WEEK, resetsAt: reset } });
    await tick();
    expect(f.asker.pending()).toHaveLength(1);
    const card = f.asker.pending()[0];
    expect(card && f.asker.answer(card.questionId, 'Keep going', 'owner')).toBe(true);
    await tick();
    expect(f.config().nativeCodex.noticeChoice).toBe('keep-going');
  });

  it.each(['Keep going', 'Stop here'] as const)('holds %s through successive reset drift, restart and a new week', async (answer) => {
    const now = Date.UTC(2026, 10, 7, 12);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const weekSeconds = ONE_WEEK * 60;
    const end = now / 1000 + weekSeconds;
    const choice = answer === 'Stop here' ? 'stop' : 'keep-going';
    const send = (reading: number): void => {
      observer?.({ method: 'account/rateLimits/updated', params: { rateLimits: {
        limitId: 'codex', secondary: { usedPercent: 89, windowDurationMins: ONE_WEEK, resetsAt: reading },
      } } });
    };
    try {
      for (const legacy of [false, true]) {
        reset = end; used = 86;
        const f = up(legacy ? { noticeReset: end * 1000, noticeChoice: choice } : {});
        let control = f.control;
        const answerCard = async (identity: number): Promise<void> => {
          const card = f.asker.pending().find((q) => q.questionId === `native-week-${String(identity * 1000)}`);
          expect(card?.options).toEqual(['Keep going', 'Stop here']);
          expect(card && f.asker.answer(card.questionId, answer, 'owner')).toBe(true);
          await tick();
        };
        expect((await control.admit()).ok).toBe(!legacy || choice === 'keep-going');
        await tick();
        if (!legacy) {
          send(end + 1);
          await tick();
          expect(f.asker.pending().map((q) => q.questionId)).toEqual([`native-week-${String(end * 1000)}`]);
          await answerCard(end);
        }
        const asked = f.asked.filter((text) => text.includes('Keep going or stop')).length;
        const held = async (identity: number): Promise<void> => {
          expect((await control.admit()).ok).toBe(choice === 'keep-going');
          await tick();
          expect(f.config().nativeCodex).toMatchObject({ noticeReset: identity * 1000, noticeChoice: choice });
          expect(await control.view()).toMatchObject({ weekReset: reset * 1000, accountUsed: 86, stopped: choice === 'stop' });
        };
        for (const drift of [2, 3, 30, 61, 1800, -1800, 7200]) {
          reset = end + drift;
          send(reset);
          await tick();
          await held(end);
          // A fresh controller has no previous in-memory windows; only the persisted choice survives.
          control = nativeLogin(f.deps);
          await held(end);
          expect(f.asked.filter((text) => text.includes('Keep going or stop'))).toHaveLength(asked);
        }
        // A late correction can keep the same week open past the original reset.
        clock.mockReturnValue(end * 1000 + 1000);
        reset = end + 7201;
        await held(end);
        control = nativeLogin(f.deps);
        await held(end);
        // A real cycle advances by a provider week, even with negative drift and high usage at restart.
        reset = end + weekSeconds - 1;
        control = nativeLogin(f.deps);
        expect((await control.admit()).ok).toBe(true);
        await tick();
        await answerCard(reset);
        const next = reset;
        for (const drift of [1, 2, 62, -62]) {
          reset = next + drift;
          control = nativeLogin(f.deps);
          await held(next);
        }
        expect(f.asked.filter((text) => text.includes('Keep going or stop'))).toHaveLength(asked + 1);
        f.asker.denyAll();
        await tick();
        clock.mockReturnValue(now);
      }
    } finally {
      clock.mockRestore();
    }
  });

  it('preserves a live vendor stop through sparse admission reads and restart', async () => {
    const f = await admitted();
    observer?.({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', spendControlReached: true } } });
    await tick();
    expect((await f.control.admit()).ok).toBe(false);
    expect((await nativeLogin(f.deps).admit()).ok).toBe(false);
  });

  it('keeps going by default and remembers the one heads-up across restart, while counting only recorded Codex work', async () => {
    const f = up();
    expect(DEFAULT_CONFIG.nativeCodex.stopAt).toBeNull();
    for (const [workerId, path, input] of [['codex-native-1', 'worker', 10], ['front', 'codex-native-thread:m', 20], ['front', 'codex-thread:m', 30], ['other-worker-1', 'worker', 1000]] as const) f.store.addUsage({ taskId: null, workerId, path, role: '', input, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    expect(await f.control.admit()).toEqual(ok(undefined));
    await tick();
    expect(f.asker.pending()).toHaveLength(1);
    expect(f.asker.pending()[0]?.options).toEqual(['Keep going', 'Stop here']);
    expect(await f.control.view()).toMatchObject({ input: 60, output: 3, accountUsed: 86, stopped: false });
    const q = f.asker.pending()[0];
    expect(q && f.asker.answer(q.questionId, 'Keep going', 'owner')).toBe(true);
    await tick();
    expect(await nativeLogin(f.deps).admit()).toEqual(ok(undefined));
    expect(f.asked).toHaveLength(1);
    expect(methods.filter((m) => m.method === 'account/read').every((m) => JSON.stringify(m.params) === '{"refreshToken":false}')).toBe(true);
  });

  it('holds only new turns when the optional stop is reached and gives one fix card', async () => {
    const f = up({ stopAt: 85 });
    expect((await f.control.admit()).ok).toBe(false);
    expect((await f.control.admit()).ok).toBe(false);
    expect(f.asker.pending()).toHaveLength(1);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0]).toContain('optional Codex stop');
    expect((await f.control.configure(['stop', 'off'])).ok).toBe(true);
    expect((await f.control.admit()).ok).toBe(true);
  });

  it('remembers Stop here, permits an explicit Keep going, and expires the choice with the reported week', async () => {
    const f = up();
    expect((await f.control.admit()).ok).toBe(true); await tick();
    const q = f.asker.pending()[0];
    expect(q && f.asker.answer(q.questionId, 'Stop here', 'owner')).toBe(true); await tick();
    expect((await nativeLogin(f.deps).admit()).ok).toBe(false);
    expect((await f.control.configure(['keep-going'])).ok).toBe(true);
    expect((await f.control.admit()).ok).toBe(true);
    await f.deps.save({ nativeCodex: { ...f.config().nativeCodex, noticeChoice: 'stop' } });
    reset += ONE_WEEK * 60; used = 1;
    expect((await nativeLogin(f.deps).admit()).ok).toBe(true);
  });

  // 2026-10-30 15:48: at 100% the week card asked "Keep going?", and Codex's refusal then offered [I’ll fix it] with nothing to fix.
  it('says a shut window is shut until its reset, with no Keep going and no fix offer', async () => {
    used = 100;
    const f = up();
    const shutCard = (): void => {
      expect(f.asker.pending().map((q) => q.options)).toEqual([['OK']]);
      expect(f.asked.at(-1)).toContain(`shut until ${localMinute(reset * 1000)}`);
    };
    expect((await f.control.admit()).ok).toBe(true); await tick();
    shutCard();
    ordinary = false;
    expect((await f.control.admit()).ok).toBe(false); await tick();
    shutCard();
    expect(f.asked.join('\n')).not.toMatch(/Keep going|Fix this/);
    account = 'apiKey';
    expect((await f.control.admit()).ok).toBe(false);
    expect(f.asker.pending().map((q) => q.options)).toEqual([['I’ll fix it']]);
  });

  it('does not infer vendor recovery from a low percentage, missing metadata, or restart', async () => {
    const f = up();
    ordinary = false; used = 1;
    expect((await f.control.admit()).ok).toBe(false);
    ordinary = null; used = 0;
    expect((await nativeLogin(f.deps).admit()).ok).toBe(false);
    ordinary = true;
    expect((await f.control.admit()).ok).toBe(true);
    account = 'apiKey'; methods.length = 0;
    expect((await f.control.admit()).ok).toBe(false);
    expect(methods.map((m) => m.method)).toEqual(['account/read']);
  });

  // 2026-10-31 03:03: one unreachable usage read failed every waiting task and planner turn at once (#3587 #3588 #3604).
  it('admits past a failed usage read, and names its true reason only when an opted-in stop needs the reading', async () => {
    const f = await admitted();
    usageDown = 'failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)';
    expect(await f.control.admit()).toEqual(ok(undefined));
    expect(f.asker.pending()).toHaveLength(0);
    const fresh = up();
    expect(await fresh.control.admit()).toEqual(ok(undefined));
    await fresh.control.configure(['stop', '80']);
    const held = await fresh.control.admit();
    expect(held.ok ? '' : held.error).toContain(usageDown);
    usageDown = null;
    expect((await fresh.control.admit()).ok).toBe(true);
  });

  it('shows unknown weekly allowance honestly, and requires a reading only for an opted-in stop', async () => {
    used = null;
    const f = up();
    expect((await f.control.admit()).ok).toBe(true);
    expect(await f.control.view()).toMatchObject({ accountUsed: null, weekReset: null, stopAt: null });
    await f.control.configure(['stop', '80']);
    expect((await f.control.admit()).ok).toBe(false);
    expect((await f.control.configure(['stop', '101'])).ok).toBe(false);
  });
});
