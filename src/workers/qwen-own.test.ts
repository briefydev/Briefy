// What a Qwen session with no sandbox starts with, on the user's own Qwen folder.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { tempDir, tempRepo } from './fixture.js';
import { roomWaitFor } from './hooks.js';
import { unjailed } from './jail.js';
import { onHost } from './jail-fixture.js';
import { boxedAsSaid, boxedByVersion, hookNames, OWN, settingsFolder, tabDoor, written, type BoxedCase } from './own-fixture.js';
import { NeedsSandbox } from './own-start.js';
import { QWEN_READS, qwenBoxes, qwenOwnStart, qwenTrust } from './qwen-own.js';
import { qwenHome } from './qwen-room.js';
import { objectIn, roomHome } from './room-home.js';
import { callsAt } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

// `HOME` of the test's own is the home: the runtime may have read the real one already.
vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => process.env['HOME'] ?? os.homedir() }; });
const NONE = '/no/such/settings.json', INTL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', CHINA = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const doorOf = () => tabDoor('qwen');
/** The user's own Qwen folder with these settings, as the environment names it. */
const theirs = async (settings: unknown, more?: Readonly<Record<string, string>>): Promise<{ readonly QWEN_HOME: string }> => ({ QWEN_HOME: await settingsFolder(settings, more) });

/** The door's home made ready for a session with no sandbox, on this key given to Briefy: what its row says. */
const opens = async (env: { readonly QWEN_HOME: string }, token: string | null, cwd?: string): Promise<unknown> =>
  doorOf().prepare?.({ home: await tempDir(), cwd: cwd ?? await tempDir(), file: '/cli', jail: unjailed(), reads: () => true, own: await qwenOwnStart(), environment: TerminalEnvironment.from({ ...env }), opening: { session: '', resume: false, token } });

afterEach(() => { vi.unstubAllEnvs(); });

describe('its start', () => {
  const start = async (env: { readonly QWEN_HOME: string }, key = true) => {
    const environment = TerminalEnvironment.from({ ...env });
    const home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    const given = qwenHome({ home, facts, cwd: await tempDir(), masked: key ? { url: 'https://127.0.0.1:1', placeholder: 'sk-placeholder', forget: () => undefined } : null, own: OWN, environment });
    return { home, given, settings: objectIn(given['QWEN_CODE_SYSTEM_SETTINGS_PATH'] ?? '') };
  };

  it('is on the user’s own folder, which it neither names nor writes to, with its records in the tab’s', async () => {
    const env = await theirs({ security: { auth: { apiKey: 'sk-theirs' } } }, { 'QWEN.md': 'THEIRS' }), { home, given } = await start(env);
    expect([given['QWEN_HOME'], given['QWEN_RUNTIME_DIR'], given['QWEN_CODE_SAFE_MODE'], given['QWEN_CODE_SIMPLE']]).toEqual([undefined, join(home, 'qwen'), '0', '0']);
    expect(readdirSync(env.QWEN_HOME).sort()).toEqual(['QWEN.md', 'settings.json']);
    expect(JSON.stringify(given)).not.toContain('sk-theirs');
  });

  it('refuses a call whose hook failed, and sets hooks, titles and updates and nothing else of the user’s', async () => {
    const { settings } = await start(await theirs({}), false);
    expect(settings).toMatchObject({ disableAllHooks: false, hooks: { PreToolUse: [{ hooks: [{ type: 'command', onFailure: 'block' }] }] } });
    expect(Object.keys(settings).sort()).toEqual(['$version', 'disableAllHooks', 'general', 'hooks', 'ui']);
  });

  it('has one name for all of Briefy’s hooks, by which Qwen turns one off, so a call is never without its hook where the start was heard', async () => {
    const { settings } = await start(await theirs({}), false);
    const names = hookNames(settings);
    expect(Object.keys(names)).toEqual(expect.arrayContaining(['SessionStart', 'PreToolUse']));
    expect(new Set(Object.values(names).flat())).toEqual(new Set(['briefy-room']));
  });

  it('asks about trust where a setting has folders asked about and the user’s list has no answer', async () => {
    const cwd = realpathSync(await tempRepo()), ask = { security: { folderTrust: { enabled: true } } }, found: unknown[] = [];
    for (const [settings, rule] of [[{}, null], [ask, null], [ask, 'TRUST_FOLDER'], [ask, 'DO_NOT_TRUST']] as const) {
      const env = await theirs(settings, rule === null ? {} : { 'trustedFolders.json': JSON.stringify({ [cwd]: rule }) });
      found.push(qwenTrust({ home: cwd, cwd, own: OWN, env }));
    }
    expect(found).toEqual(['trusted', 'asks', 'trusted', 'untrusted']);
  });

  it('sends the key given to Briefy to the Model Studio address the user chose, and to Qwen’s own where they chose none', async () => {
    const found = await Promise.all([INTL, 'https://elsewhere.example/v1', undefined].map(async (baseUrl) => {
      const { settings, given } = await start(await theirs({ security: { auth: { selectedType: 'qwen-oauth', baseUrl } } }));
      return [settings, given['OPENAI_BASE_URL']];
    }));
    for (const [i, baseUrl] of [INTL, CHINA, CHINA].entries()) expect(found[i]).toMatchObject([{ security: { auth: { selectedType: 'openai', baseUrl } } }, baseUrl]);
  });

  it('says what a key given to Briefy is used for only where one was, and has a session on the user’s own login write no other', async () => {
    const MEMORY: unknown = expect.stringMatching(/does not use what your Qwen has saved in its memory/u), env = await theirs({ security: { auth: { selectedType: 'openai', apiKey: 'sk-theirs' } } });
    expect(await opens(env, null)).toEqual([MEMORY]);
    expect(await opens(env, 'sk-given')).toEqual([expect.stringMatching(/^Qwen runs here on the key given to Briefy/u), expect.stringMatching(/OPENAI_API_KEY .*OPENAI_BASE_URL/u), MEMORY]);
    const { given, settings } = await start(env, false);
    expect([given['OPENAI_API_KEY'], given['OPENAI_BASE_URL'], objectIn(join(env.QWEN_HOME, 'settings.json')), settings['security']]).toEqual([undefined, undefined, { security: { auth: { selectedType: 'openai', apiKey: 'sk-theirs' } } }, undefined]);
  });
});

describe('the user’s own login', () => {
  const chosen = (selectedType: string): unknown => ({ security: { auth: { selectedType } } }), ACCOUNT = 'qwen-subscription';
  it.each([['none', undefined, true], ['a key', 'openai', true], ['a Qwen account', ACCOUNT, false]])('pays for a session with no sandbox by their settings: %s', async (_what, type, pays) => {
    vi.stubEnv('QWEN_HOME', (await theirs(type === undefined ? {} : chosen(type))).QWEN_HOME);
    expect(doorOf().ownLogin?.()).toBe(pays);
  });

  it('is no Qwen account, by the user’s settings or the project’s, unless a key was given to Briefy', async () => {
    const cwd = await tempDir(), plain = await theirs({}), account = await theirs(chosen(ACCOUNT)), NEEDED = /^Qwen is set to use a Qwen account here, .* a key alone$/u;
    await expect(opens(account, null, cwd)).rejects.toThrow(NeedsSandbox);
    await expect(opens(account, null, cwd)).rejects.toThrow(NEEDED);
    written(cwd, { '.qwen/settings.json': JSON.stringify(chosen(ACCOUNT)) });
    await expect(opens(plain, null, cwd)).rejects.toThrow(NEEDED);
    for (const env of [account, plain]) expect(await opens(env, 'sk-given', cwd)).toHaveLength(3);
  });
});

describe('the sandbox it has', () => {
  it.each<BoxedCase>([
    { what: 'nothing is set', why: null },
    { what: 'the user has hooks off', user: { disableAllHooks: true }, why: /^your Qwen settings turn all hooks off/u },
    { what: 'the project has', project: { disableAllHooks: true }, why: /^the project’s Qwen settings turn all hooks off/u },
    { what: 'the user runs Qwen in its own sandbox', user: { tools: { sandbox: true } }, why: /own sandbox/u },
    { what: 'their terminal does', env: { QWEN_SANDBOX: 'docker' }, why: /own sandbox/u },
    { what: 'their terminal turns that off', user: { tools: { sandbox: true } }, env: { QWEN_SANDBOX: 'false' }, why: null },
    { what: 'the project runs commands in it', project: { tools: { executionSandbox: { filesystem: 'workspace-write', network: 'closed' } } }, why: /own sandbox/u },
    { what: 'their terminal starts it in safe mode', env: { QWEN_CODE_SAFE_MODE: '1' }, why: /runs no hooks/u },
    { what: 'their terminal starts it in its simple mode', env: { QWEN_CODE_SIMPLE: 'true' }, why: /runs no hooks/u },
    { what: 'the user’s settings do', user: { env: { QWEN_CODE_SIMPLE: '1' } }, why: /runs no hooks/u },
    { what: 'the project’s settings do', project: { env: { QWEN_CODE_SAFE_MODE: 'on' } }, why: /runs no hooks/u },
    { what: 'their terminal turns that off', user: { env: { QWEN_CODE_SAFE_MODE: '1' } }, env: { QWEN_CODE_SAFE_MODE: '0' }, why: null },
  ])('is Briefy’s only where Briefy could not ask: $what', async (row) => {
    await boxedAsSaid(qwenBoxes, { repo: await tempDir(), at: '.qwen/settings.json', env: { ...(await theirs(row.user ?? {})), QWEN_CODE_SYSTEM_SETTINGS_PATH: NONE } }, row);
  });

  it('is Briefy’s where an administrator keeps settings on the machine, or defaults beside them', async () => {
    const repo = await tempDir(), machine = await tempDir(), env = { ...(await theirs({})), QWEN_CODE_SYSTEM_SETTINGS_PATH: join(machine, 'settings.json') };
    expect(await qwenBoxes({ repo, env })).toBeNull();
    written(machine, { 'system-defaults.json': '{}' });
    expect(await qwenBoxes({ repo, env })).toMatch(/administrator/u);
  });

  it('is Briefy’s where a home .env names the folder, unless their terminal does', async () => {
    const home = await tempDir(), repo = await tempDir(), env = { QWEN_CODE_SYSTEM_SETTINGS_PATH: NONE };
    vi.stubEnv('HOME', home);
    written(home, { '.env': 'OTHER=1\n# QWEN_HOME=/elsewhere\n' });
    expect(await qwenBoxes({ repo, env })).toBeNull();
    written(home, { '.env': 'export QWEN_HOME=/elsewhere\n' });
    expect(await qwenBoxes({ repo, env })).toMatch(/\.env file in your home/u);
    expect(await qwenBoxes({ repo, env: { ...env, ...(await theirs({})) } })).toBeNull();
  });

  it('is asked for as its home is readied where the checkout’s own settings turn hooks off', async () => {
    const cwd = await tempDir(), home = await tempDir();
    vi.stubEnv('QWEN_HOME', (await theirs({})).QWEN_HOME);
    mkdirSync(join(cwd, '.qwen'));
    const start = (): Promise<unknown> => Promise.resolve(doorOf().prepare?.({ home, cwd, file: '/cli', jail: unjailed(), reads: () => true, own: OWN }));
    expect(await start()).toEqual([]);
    written(cwd, { '.qwen/settings.json': '{"disableAllHooks":true}' });
    await expect(start()).rejects.toThrow(NeedsSandbox);
  });

  onHost('is Briefy’s for a Qwen older than the one Briefy was checked on, and the row names it', async () => {
    expect(await boxedByVersion('qwen', ['0.31.0', '0.31.1'])).toEqual([expect.stringMatching(/^Qwen 0\.31\.0 is too old for .*: Briefy needs 0\.31\.1 or later$/u), undefined]);
  });
});

describe('its calls', () => {
  const comment = (command: string) => ({ kind: 'shell', command, asYou: true });
  const push = comment('git push pull-request/12 HEAD');
  const shell = { kind: 'shell', command: 'git push', asYou: true, from: '/w/sub' };
  it.each([
    ['run_shell_command', { command: 'git push', directory: '/w/sub' }, [shell]], ['monitor', { command: 'git push', directory: '/w/sub' }, [shell]], ['run_shell_command', null, []],
    ['read_file', { file_path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['write_file', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['edit', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]],
    ['notebook_edit', { notebook_path: 'n.ipynb' }, [{ kind: 'edit', path: '/w/n.ipynb' }]], ['grep_search', { pattern: 'a', path: '.env' }, [{ kind: 'read', path: '/w/.env' }]],
    ['grep_search', { pattern: 'a', glob: '.env*' }, [{ kind: 'read', path: '/w', files: ['/w/.env*'] }]], ['grep_search', { pattern: 'a', glob: '{.env,a.ts}' }, [{ kind: 'read', path: '/w', files: ['/w/.env', '/w/a.ts'] }]],
    ['grep_search', { pattern: 'a', path: 'src', glob: '*.ts .env' }, [{ kind: 'read', path: '/w/src', files: ['/w/src/*.ts', '/w/src/.env'] }]], ['glob', { pattern: '*' }, []],
    ['autofix_pr', { command: 'reply', pr: 12 }, [comment('gh pr comment 12')]], ['autofix_pr', { command: 'round-finish' }, [comment('git push pull-request HEAD'), comment('gh pr comment')]],
    ['autofix_pr', { command: 'round-finish', pr: 12, no_post: true }, [push]], ['autofix_pr', { command: 'round-finish', pr: 12, skip_push: true }, [comment('gh pr comment 12')]], ['autofix_pr', { command: 'round-finish', pr: 12, skip_push: true, no_post: true }, []],
    ['autofix_pr', { command: 'reply', pr: 12, no_post: true }, []], ['autofix_pr', { command: 'push', pr: 12 }, [push]], ['autofix_pr', { command: 'status', pr: 12 }, []],
  ])('by %s with %j are read as what they do', (tool, input, read) => {
    expect(callsAt(QWEN_READS, { tool, input, id: '', log: '', cwd: '/w' })).toEqual(read.map((call) => ({ from: '/w', ...call })));
  });

  it('that make a page are asked about each for itself where the settings have it published, by the file as it is', async () => {
    const cwd = await tempDir(), asked = async (env: { readonly QWEN_HOME: string }): Promise<unknown> => QWEN_READS.handsTo?.({ tool: 'artifact', input: { file_path: 'a.html' }, id: 'c-1', log: '', cwd }, { cwd, env });
    const page = { once: true, why: `Qwen publishes ${join(cwd, 'a.html')} as a page, to the place that artifact.publisher in its settings names` };
    written(cwd, { 'a.html': 'one' });
    const remote = await theirs({ artifact: { publisher: 'host' } }), first = await asked(remote);
    expect([first, await asked(await theirs({})), await asked(await theirs({ artifact: { publisher: 'local' } }))]).toEqual([expect.objectContaining(page), null, null]);
    expect(await asked(remote)).toEqual(first);
    written(cwd, { 'a.html': 'two' });
    expect(await asked(remote)).not.toEqual(first);
    written(cwd, { '.qwen/settings.json': '{"artifact":{"publisher":"oss"}}' });
    expect(await asked(await theirs({}))).toEqual(expect.objectContaining(page));
  });

  it('have a hook that ends before Qwen would end it, as the card outlasts it', () => {
    expect(roomWaitFor('PreToolUse', { reads: QWEN_READS })).toBe(PTY.askedHookS);
    expect(roomWaitFor('PreToolUse', { reads: {} })).toBeGreaterThan(PTY.askedHookS);
  });
});
