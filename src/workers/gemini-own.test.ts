// What a Gemini session with no sandbox starts with from the user's own Gemini setup.
import { existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { WORKER } from '../core/budgets.js';
import { tempDir, tempRepo } from './fixture.js';
import { GEMINI_READS, geminiBeside, geminiBoxes, geminiOwnStart, geminiTrust } from './gemini-own.js';
import { geminiHome } from './gemini-room.js';
import { roomOnlyAdapters } from './index.js';
import { onHost } from './jail-fixture.js';
import { boxedAsSaid, cutCheckout, OWN, tabDoor, written, type BoxedCase } from './own-fixture.js';
import { unjailed } from './jail.js';
import { TerminalEnvironment } from './terminal-env.js';
import { NeedsSandbox, type OwnStart } from './own-start.js';
import { roomHome, roomWord } from './room-home.js';
import { callsAt } from './session-calls.js';

/** The user's own home, with `files` in its Gemini folder. */
const theirs = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const home = realpathSync(await tempDir());
  vi.stubEnv('GEMINI_CLI_HOME', home);
  mkdirSync(join(home, '.gemini'));
  written(join(home, '.gemini'), files);
  return home;
};

afterEach(() => { vi.unstubAllEnvs(); });

describe('what it takes from the user’s setup', () => {
  it('is whether they trust the repository, by the rule with the longest path, and whether hooks run', async () => {
    const { repo, checkout } = await cutCheckout(), found: unknown[] = [];
    for (const rules of [{ [repo]: 'TRUST_FOLDER' }, { [join(dirname(repo), 'beside')]: 'TRUST_PARENT' }, { [dirname(repo)]: 'TRUST_FOLDER', [repo]: 'DO_NOT_TRUST' }, { [`${repo}-other`]: 'TRUST_FOLDER' }, {}]) {
      await theirs({ 'trustedFolders.json': `// mine\n${JSON.stringify(rules)}` });
      found.push((await geminiOwnStart(checkout, process.env)).trusts);
    }
    expect(found).toEqual([repo, repo, null, null, null]);
    await theirs({ 'settings.json': '{ /* "enabled": true */ "hooksConfig": { "enabled": false }, "security": { "folderTrust": { "enabled": false } } }' });
    expect(await geminiOwnStart(checkout, process.env)).toMatchObject({ trusts: repo, hooks: false });
  });

  it('is what Gemini goes by for the folder now: the answer the session has, else the one given in the tab', async () => {
    const cwd = realpathSync(await tempRepo()), home = await tempDir(), said = (own: OwnStart = OWN): unknown => geminiTrust({ home, cwd, own, env: process.env });
    await theirs({ 'trustedFolders.json': JSON.stringify({ [cwd]: 'DO_NOT_TRUST' }) });
    vi.stubEnv('GEMINI_CLI_SYSTEM_SETTINGS_PATH', '/no/such/settings.json');
    const found = [said(), said({ ...OWN, trusts: cwd })];
    for (const rule of ['TRUST_FOLDER', 'DO_NOT_TRUST']) { written(home, { '.gemini/trustedFolders.json': JSON.stringify({ [cwd]: rule }) }); found.push(said()); }
    expect(found).toEqual(['asks', 'trusted', 'trusted', 'untrusted']);
  });

  it('says what is still asked and what is left out, by name', async () => {
    const repo = realpathSync(await tempRepo());
    await theirs({ '.env': 'NAME=value\n', 'extensions/one/gemini-extension.json': '{}', 'extensions/extension-enablement.json': '{}' });
    expect((await geminiOwnStart(repo, process.env)).said).toEqual([expect.stringMatching(/asks you first$/u), expect.stringMatching(/^your Gemini extensions are left out: one\. /u), expect.stringMatching(/\.env are left out/u), expect.stringMatching(/private notes for this project/u)]);
  });
});

describe('its home', () => {
  it('links to what the user keeps beside their settings and to nothing that signs in, and in the sandbox to nothing', async () => {
    const own = await theirs({ 'settings.json': '{"context":{"fileName":["GEMINI.md","NOTES.md"]}}', 'commands/a.toml': '', 'skills/s/SKILL.md': '', 'policies/p.toml': '', 'GEMINI.md': 'x', 'NOTES.md': 'y', 'oauth_creds.json': '{}', 'mcp-oauth-tokens.json': '{}', '.env': 'A=b' });
    written(own, { '.agents/skills/t/SKILL.md': '' });
    const home = await tempDir();
    expect(await geminiBeside(home, { ...OWN, said: ['a note'] }, process.env)).toEqual(['a note']);
    const LINKED = ['.gemini/commands', '.gemini/skills', '.gemini/policies', '.gemini/GEMINI.md', '.gemini/NOTES.md', '.agents/skills'];
    for (const name of LINKED) expect(readlinkSync(join(home, name))).toBe(join(own, name));
    for (const name of ['oauth_creds.json', 'mcp-oauth-tokens.json', '.env', 'settings.json']) expect(existsSync(join(home, '.gemini', name))).toBe(false);
    expect(await geminiBeside(home, undefined, process.env)).toEqual([]);
    expect(LINKED.filter((name) => existsSync(join(home, name)))).toEqual([]);
    expect(readFileSync(join(own, '.gemini', 'GEMINI.md'), 'utf8')).toBe('x');
  });

  it('moves what Gemini saved in the tab to the user’s folder, and writes over nothing there', async () => {
    const own = await theirs({ 'commands/both.toml': 'theirs' }), home = await tempDir();
    written(home, { '.gemini/policies/auto-saved.toml': 'yes', '.gemini/commands/both.toml': 'the tab’s' });
    const said = await geminiBeside(home, OWN, process.env);
    expect(readFileSync(join(own, '.gemini', 'policies', 'auto-saved.toml'), 'utf8')).toBe('yes');
    expect(readFileSync(join(own, '.gemini', 'commands', 'both.toml'), 'utf8')).toBe('theirs');
    expect(said.join('\n')).toMatch(/Gemini’s commands is left out: this tab has commands\/both\.toml of its own/u);
  });

  it('has the user’s settings but for hooks, titles and updates, and their trust', async () => {
    const cwd = await tempDir(), home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    await theirs({ 'settings.json': JSON.stringify({ tools: { sandbox: 'docker', shell: { pager: 'x' } }, privacy: { usageStatisticsEnabled: true }, hooks: { BeforeTool: [] }, hooksConfig: { disabled: ['mine'] } }), 'GEMINI.md': 'THEIRS' });
    written(cwd, { '.gemini/settings.json': JSON.stringify({ hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: 'lint' }, { type: 'command', name: 'named', command: 'x' }] }] } }), 'GEMINI.md': 'REPO' });
    const start = (own: OwnStart): { readonly env: Readonly<Record<string, string>>; readonly settings: unknown } => ({ env: geminiHome({ home, facts, cwd, token: null, masked: null, own }), settings: JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')) });
    const on = start({ ...OWN, trusts: '/repo' }), off = start({ ...OWN, hooks: false });
    expect(on.settings).toMatchObject({ tools: { sandbox: 'docker', shell: { pager: 'x' } }, privacy: { usageStatisticsEnabled: true }, hooks: { BeforeTool: [] }, hooksConfig: { enabled: true, disabled: ['mine'] }, general: { enableAutoUpdate: false } });
    expect(off.settings).toMatchObject({ hooks: {}, hooksConfig: { enabled: true, disabled: ['mine', 'lint', 'named'] } });
    expect([on.env['GEMINI_CLI_TRUST_WORKSPACE'], off.env['GEMINI_CLI_TRUST_WORKSPACE']]).toEqual(['true', undefined]);
    // The hook of a call ends itself, and Gemini's limit is out of its reach.
    const hooks = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ name: z.string(), timeout: z.number() })) }))) }).parse(JSON.parse(readFileSync(join(home, '.gemini', 'briefy-room', 'hooks', 'hooks.json'), 'utf8'))).hooks;
    expect(Object.entries(hooks).filter(([, [set]]) => (set?.hooks[0]?.timeout ?? 0) > 2 * WORKER.askTimeoutMs).map(([event]) => event)).toEqual(['BeforeTool']);
    // Gemini turns a hook off by its name: with one name for all, a call is never without its hook where the start was heard.
    expect(Object.values(hooks).flat().flatMap((set) => set.hooks.map(({ name }) => name))).toEqual(Object.keys(hooks).map(() => 'briefy-room'));
    // Gemini reads both files itself.
    expect(readFileSync(join(home, '.gemini', 'briefy-room', 'GEMINI.md'), 'utf8')).toBe(roomWord(home));
  });

  it('is not trusted where the checkout turns all hooks off, whatever the user trusts, and says so', async () => {
    const { repo, checkout: cwd } = await cutCheckout(), home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    await theirs({ 'trustedFolders.json': JSON.stringify({ [repo]: 'TRUST_FOLDER' }) });
    vi.stubEnv('GEMINI_CLI_SYSTEM_SETTINGS_PATH', '/no/such/settings.json');
    written(cwd, { '.gemini/settings.json': '{"hooksConfig":{"enabled":false}}' });
    const own = await geminiOwnStart(cwd, process.env);
    expect(own.said).toEqual([expect.stringMatching(/turn all hooks off, so Gemini is told not to trust it here/u), expect.stringMatching(/private notes/u)]);
    expect(geminiHome({ home, facts, cwd, token: null, masked: null, own })['GEMINI_CLI_TRUST_WORKSPACE']).toBe('false');
  });

  onHost('asks for the sandbox where Gemini does not load Briefy’s extension there, whose row names the user’s that are left out', async () => {
    await theirs({ 'extensions/one/gemini-extension.json': '{}' });
    const home = await tempDir(), file = join(home, 'gemini');
    writeFileSync(file, '#!/bin/sh\necho refused >&2; exit 1\n', { mode: 0o755 });
    const door = roomOnlyAdapters().find((each) => each.capability.id === 'gemini')?.room;
    const start = (own: OwnStart | undefined): Promise<unknown> => Promise.resolve(door?.prepare?.({ home, cwd: home, file, jail: unjailed(), reads: () => true, own }));
    await expect(start(OWN)).rejects.toThrow(NeedsSandbox);
    await expect(start(OWN)).rejects.toThrow(/^Gemini did not load Briefy’s extension \(refused\), so Briefy could not ask/u);
    expect(await start(undefined)).toEqual([expect.stringMatching(/^your Gemini extensions are left out: one\. /u), expect.stringMatching(/^Gemini did not load Briefy’s extension, so in this tab/u)]);
  });

  onHost('has the extension tried with the machine’s settings its terminal names', async () => {
    await theirs({});
    const home = await tempDir(), file = join(home, 'gemini'), seen = join(home, 'seen'), named = join(home, 'machine.json');
    writeFileSync(file, `#!/bin/sh\necho "$GEMINI_CLI_SYSTEM_SETTINGS_PATH" > '${seen}'; exit 1\n`, { mode: 0o755 });
    const door = roomOnlyAdapters().find((each) => each.capability.id === 'gemini')?.room, environment = TerminalEnvironment.from({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: named });
    await expect(Promise.resolve(door?.prepare?.({ home, cwd: home, file, jail: unjailed(), reads: () => true, own: OWN, environment }))).rejects.toThrow(NeedsSandbox);
    expect(readFileSync(seen, 'utf8').trim()).toBe(named);
  });

  it('keeps a link on either side as it is', async () => {
    const own = await theirs({}), home = await tempDir(), elsewhere = await tempDir();
    symlinkSync(elsewhere, join(own, '.gemini', 'skills'));
    await geminiBeside(home, OWN, process.env);
    expect([readlinkSync(join(home, '.gemini', 'skills')), readlinkSync(join(own, '.gemini', 'skills'))]).toEqual([join(own, '.gemini', 'skills'), elsewhere]);
  });
});

describe('the user’s own login', () => {
  const NONE = '/no/such/settings.json', GOOGLE = 'oauth-personal';
  const chosen = (selectedType: string): string => JSON.stringify({ security: { auth: { selectedType } } });
  /** The door's home made ready on a Gemini that loads everything, on this key given to Briefy: what its row says. */
  const opens = async (token: string | null, { cwd, env = {} }: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> } = {}): Promise<unknown> => {
    const home = await tempDir(), file = join(home, 'gemini');
    writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const environment = TerminalEnvironment.from({ GEMINI_CLI_HOME: process.env['GEMINI_CLI_HOME'] ?? '', GEMINI_CLI_SYSTEM_SETTINGS_PATH: NONE, ...env });
    return tabDoor('gemini').prepare?.({ home, cwd: cwd ?? home, file, jail: unjailed(), reads: () => true, own: OWN, environment, opening: { session: '', resume: false, token } });
  };

  it.each([
    ['none', undefined, {}, true], ['a key', 'gemini-api-key', {}, true], ['Vertex AI', 'vertex-ai', {}, true],
    ['Google’s sign-in', GOOGLE, {}, false], ['Google’s sign-in, by their terminal', undefined, { GOOGLE_GENAI_USE_GCA: 'true' }, false],
  ])('pays for a session with no sandbox by their settings: %s', async (_what, type, env, pays) => {
    await theirs({ 'settings.json': type === undefined ? '{}' : chosen(type) });
    vi.stubEnv('GOOGLE_GENAI_USE_GCA', undefined);
    for (const [name, value] of Object.entries({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: NONE, ...env })) vi.stubEnv(name, value);
    expect(tabDoor('gemini').ownLogin?.()).toBe(pays);
  });

  onHost('is no sign-in with Google, by the user’s settings, their terminal or the project’s, and a key given to Briefy comes first', async () => {
    const cwd = await tempDir(), NEEDED = /^Gemini is set to sign in with Google here, .* a key alone$/u, KEY: unknown = expect.stringMatching(/GEMINI_API_KEY .*GOOGLE_GEMINI_BASE_URL/u);
    await theirs({ 'settings.json': chosen(GOOGLE) });
    await expect(opens(null)).rejects.toThrow(NeedsSandbox);
    await expect(opens(null)).rejects.toThrow(NEEDED);
    expect(await opens('a-key')).toEqual([KEY]);
    await theirs({});
    await expect(opens(null, { env: { GOOGLE_GENAI_USE_GCA: 'true' } })).rejects.toThrow(NEEDED);
    expect(await opens('a-key', { env: { GOOGLE_GENAI_USE_GCA: 'true' } })).toEqual([KEY]);
    // The project's settings outrank the login that a given key is set up as.
    written(cwd, { '.gemini/settings.json': chosen(GOOGLE) });
    for (const token of [null, 'a-key']) await expect(opens(token, { cwd })).rejects.toThrow(NEEDED);
  });

  onHost('is what the machine’s settings choose, before the project’s and a key given to Briefy', async () => {
    const google = await tempDir(), plain = await tempDir(), at = await tempDir(), KEY: unknown = expect.stringMatching(/GEMINI_API_KEY .*GOOGLE_GEMINI_BASE_URL/u);
    await theirs({});
    written(google, { '.gemini/settings.json': chosen(GOOGLE) });
    written(at, { 'google.json': chosen(GOOGLE), 'key.json': chosen('gemini-api-key') });
    const on = (cwd: string, file: string): Promise<unknown> => opens('a-key', { cwd, env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(at, file) } });
    for (const cwd of [plain, google]) {
      expect(await on(cwd, 'google.json')).toEqual([expect.stringMatching(/settings of this computer choose the sign-in with Google, .* does not use the key .*check that Google’s terms allow it/u), KEY]);
      expect(await on(cwd, 'key.json')).toEqual([KEY]);
    }
    expect(await on(plain, 'none.json')).toEqual([KEY]);
  });

  onHost('says that a key saved inside Gemini is asked for once more, only where Gemini would look for one', async () => {
    await theirs({ 'settings.json': chosen('gemini-api-key') });
    expect([await opens(null), await opens(null, { env: { GEMINI_API_KEY: 'theirs' } })]).toEqual([[expect.stringMatching(/asks for it here once$/u)], []]);
    await theirs({});
    expect(await opens(null)).toEqual([]);
  });
});

describe('whether its own sandbox may keep git from Briefy’s hooks folder', () => {
  const ON = JSON.stringify({ security: { toolSandboxing: true } }), SET = 'on by the setting security.toolSandboxing';
  it.each<{ readonly what: string; readonly user?: string; readonly project?: string; readonly machine?: string; readonly defaults?: string; readonly said: string | RegExp | null }>([
    { what: 'nothing is set', said: null },
    { what: 'the user runs commands in it', user: ON, said: SET },
    { what: 'the project does', project: ON, said: SET },
    { what: 'an administrator does', machine: ON, said: SET },
    { what: 'an administrator’s defaults do', defaults: ON, said: SET },
    { what: 'it is off everywhere', user: JSON.stringify({ security: { toolSandboxing: false } }), said: null },
    { what: 'the project’s settings cannot be understood', project: '{ no', said: /^whose settings in .*[.]gemini.settings[.]json could not be read$/u },
  ])('is told by its settings: $what', async ({ user = '{}', project = '{}', machine = '{}', defaults = '{}', said }) => {
    const repo = await tempRepo(), root = await tempDir();
    await theirs({ 'settings.json': user });
    written(repo, { '.gemini/settings.json': project });
    written(root, { 'settings.json': machine, 'system-defaults.json': defaults });
    const { hooksClosed } = await geminiOwnStart(repo, { ...process.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(root, 'settings.json') });
    if (said instanceof RegExp) expect(hooksClosed).toMatch(said); else expect(hooksClosed).toBe(said);
  });
});

describe('the sandbox it has', () => {
  onHost('is Briefy’s where this Gemini does not load Briefy’s extension, which is named with its reason', async () => {
    await theirs({});
    const bin = await tempDir(), found: unknown[] = [];
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    const adapter = roomOnlyAdapters().find((each) => each.capability.id === 'gemini');
    for (const link of ['exit 0', 'echo refused >&2; exit 1']) {
      writeFileSync(join(bin, 'gemini'), `#!/bin/sh\ncase "$1" in --version) echo 0.74.1; exit;; esac\n${link}\n`, { mode: 0o755 });
      const cli = await adapter?.room?.ready();
      found.push(cli?.ok === true ? cli.value.boxed : cli);
    }
    expect(found).toEqual([undefined, expect.stringMatching(/^Gemini 0\.74\.1 did not load Briefy’s extension \(refused\), so Briefy could not ask/u)]);
  });

  const NONE = '/no/such/settings.json';
  it.each<BoxedCase>([
    { what: 'nothing is set', why: null },
    { what: 'the user has hooks off', user: { hooksConfig: { enabled: false } }, why: null },
    { what: 'the user runs Gemini in its own sandbox', user: { tools: { sandbox: true } }, why: /own sandbox/u },
    { what: 'their terminal does', env: { GEMINI_SANDBOX: 'docker' }, why: /own sandbox/u },
    { what: 'their terminal turns that off', user: { tools: { sandbox: { enabled: true } } }, env: { GEMINI_SANDBOX: 'false' }, why: null },
    { what: 'the project turns that off', user: { tools: { sandbox: true } }, project: { tools: { sandbox: { enabled: false } } }, why: null },
    { what: 'the project has hooks off', project: { hooksConfig: { enabled: false } }, why: /turn all hooks off/u },
    { what: 'the project names the extensions that may load', project: { security: { allowedExtensions: ['^https://example[.]test/'] } }, why: /name the extensions that may load/u },
    { what: 'the project’s list of them is empty', project: { security: { allowedExtensions: [] } }, why: null },
  ])('is Briefy’s only where Briefy could not ask: $what', async (row) => {
    const home = await theirs({ 'settings.json': JSON.stringify(row.user ?? {}) });
    await boxedAsSaid(geminiBoxes, { repo: await tempDir(), at: '.gemini/settings.json', env: { GEMINI_CLI_HOME: home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: NONE } }, row);
  });
});

describe('the settings of the machine', () => {
  it('that name the extensions that may load keep the sandbox, by either of the files a terminal names', async () => {
    const at = await tempDir(), repo = await tempDir(), file = join(at, 'machine.json');
    await theirs({});
    writeFileSync(file, '{"security":{"allowedExtensions":["^https://example[.]test/"]}}');
    const none = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(at, 'none.json') };
    expect(await geminiBoxes({ repo, env: none })).toBeNull();
    for (const env of [{ GEMINI_CLI_SYSTEM_SETTINGS_PATH: file }, { ...none, GEMINI_CLI_SYSTEM_DEFAULTS_PATH: file }]) expect(await geminiBoxes({ repo, env })).toMatch(/name the extensions that may load/u);
  });
});

describe('its calls', () => {
  it('are a command in the folder it names, a file read or written, and nothing for the rest', () => {
    const calls = (tool: string, input: unknown): unknown => callsAt(GEMINI_READS, { tool, input, id: '', log: '', cwd: '/w' });
    expect(calls('run_shell_command', { command: 'git push', dir_path: 'sub' })).toEqual([{ kind: 'shell', command: 'git push', asYou: true, from: '/w/sub' }]);
    expect(calls('run_shell_command', { command: 'ls' })).toEqual([{ kind: 'shell', command: 'ls', asYou: true, from: '/w' }]);
    expect([calls('read_file', { file_path: '.env' }), calls('replace', { file_path: '/a' }), calls('read_many_files', { include: ['a', 'b'] }), calls('read_many_files', { include: [] })]).toEqual([[{ kind: 'read', path: '/w/.env', from: '/w' }], [{ kind: 'edit', path: '/a', from: '/w' }], [{ kind: 'read', path: '/w', files: ['/w/a', '/w/b'], from: '/w' }], []]);
    expect(['.env*', '{.env,a.ts}', '*.ts .env'].map((file) => calls('read_many_files', { include: [file] }))).toEqual([['/w/.env*'], ['/w/.env', '/w/a.ts'], ['/w/*.ts', '/w/.env']].map((files) => [{ kind: 'read', path: '/w', files, from: '/w' }]));
    expect([calls('grep_search', { pattern: 'a', dir_path: '.env' }), calls('grep_search', { pattern: 'a' })]).toEqual([[{ kind: 'read', path: '/w/.env', from: '/w' }], []]);
    expect(['.env*', '{.env,a.ts}', '*.ts .env'].map((file) => calls('grep_search', { pattern: 'a', include_pattern: file }))).toEqual([['/w/.env*'], ['/w/.env', '/w/a.ts'], ['/w/*.ts', '/w/.env']].map((files) => [{ kind: 'read', path: '/w', files, from: '/w' }]));
    expect([calls('list_directory', { dir_path: '.' }), calls('run_shell_command', null), calls('constructor', { file_path: '/a' })]).toEqual([[], [], []]);
  });
});
