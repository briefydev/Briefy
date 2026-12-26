// What a Grok session with no sandbox starts with, on the user's own Grok home.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { tempDir } from './fixture.js';
import { boxesUnder, GROK_READS } from './grok-own.js';
import { grokHome } from './grok-room.js';
import { LONGEST_S, roomHookCommand } from './hooks.js';
import { unjailed } from './jail.js';
import { onHost } from './jail-fixture.js';
import { boxedByVersion, newSession, opensIn, OWN, readied, tabDoor, written } from './own-fixture.js';
import { NeedsSandbox } from './own-start.js';
import { objectIn, roomHome } from './room-home.js';
import { asksOnCard, callsAt, readsAt } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

const doorOf = () => tabDoor('grok');
/** The user's own Grok home with these files, as the environment names it. */
const theirs = async (files: Readonly<Record<string, string>> = {}): Promise<{ readonly GROK_HOME: string }> => {
  const home = await tempDir();
  written(home, files);
  return { GROK_HOME: home };
};
const MANAGED = 'allow_managed_hooks_only = true\n';

afterEach(() => { vi.unstubAllEnvs(); });

describe('its start', () => {
  const start = async (trusts: string | null = null) => {
    const home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    return { home, facts, given: grokHome({ home, facts, masked: null, own: { ...OWN, trusts } }) };
  };

  it('is on the user’s own home, which it neither names nor writes to, with what is Briefy’s in the tab’s', async () => {
    const env = await theirs({ 'config.toml': '[ui]\npermission_mode = "auto"\n' });
    vi.stubEnv('GROK_HOME', env.GROK_HOME);
    const { home, given } = await start();
    expect(given).toEqual({ GROK_DISABLE_AUTOUPDATER: '1' });
    expect([readdirSync(env.GROK_HOME), readdirSync(home).includes('grok-plugin')]).toEqual([['config.toml'], true]);
  });

  it('has a hook on each call that waits as long as a card may, and without whose answer no call runs', async () => {
    const { home, facts } = await start(), { hooks } = objectIn(join(home, 'grok-plugin', 'hooks', 'hooks.json'));
    expect(hooks).toMatchObject({ SessionStart: [{ hooks: [{ type: 'command' }] }], PreToolUse: [{ hooks: [{ type: 'command', timeout: LONGEST_S, failClosed: true }] }] });
    expect(JSON.stringify(hooks)).toContain(JSON.stringify(roomHookCommand(facts, 'PreToolUse', { reads: {} })));
  });

  it('is first heard in a home of the tab’s that trusts that start’s folder alone, where no model is reached', async () => {
    const at = (await start('/empty')).given['GROK_HOME'] ?? '';
    expect(readFileSync(join(at, 'trusted_folders.toml'), 'utf8')).toBe('[folders."/empty"]\ntrusted = true\n');
    expect(readFileSync(join(at, 'config.toml'), 'utf8')).toContain('base_url = "http://127.0.0.1:9/v1"');
  });

  onHost.each([['a new one', { resume: false, first: 'go' }, ['--session-id', 's-1', '--', 'go']], ['one taken up again', { resume: true }, ['--resume', 's-1']]] as const)('names Briefy’s plugin and note on its command line, and no permission mode: %s', async (_what, r, ends) => {
    const bin = await tempDir(), home = await tempDir(), seen = join(bin, 'args');
    writeFileSync(join(bin, 'grok'), `#!/bin/sh\nprintf '%s\\0' "$@" > '${seen}.part' && mv '${seen}.part' '${seen}'\n`, { mode: 0o755 });
    await doorOf().prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, environment: TerminalEnvironment.from({ ...(await theirs()) }), opening: { session: 's-1', resume: false, token: null } });
    const { options } = opensIn(doorOf(), 0, { cwd: home, workerId: 'room-1', vendorHome: home, environment: TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '' }) });
    const worker = doorOf().open(options, { ...newSession(join(bin, 'grok')), session: 's-1', ...r });
    try { await vi.waitFor(() => { expect(existsSync(seen)).toBe(true); }, 10_000); } finally { await worker.close(); }
    const args = readFileSync(seen, 'utf8').split('\0').slice(0, -1), rules = args.indexOf('--rules');
    expect([args.slice(0, 2), args[rules + 1]?.includes(ROOM_BROWSER_NOTE)]).toEqual([['--no-leader', '--plugin-dir'], true]);
    expect(args.slice(rules + 2)).toEqual(ends);
  });
});

const SIGNED_IN = { 'auth.json': '{}' };
it.each([
  ['nothing', {}, {}, 'asks'], ['a yes', { 'trusted_folders.toml': '[folders."/w"]\ntrusted = true\n' }, {}, 'trusted'], ['a no', { 'trusted_folders.toml': '[folders."/w"]\ntrusted = false\n' }, {}, 'asks'],
  ['a yes for another folder', { 'trusted_folders.toml': '[folders."/other"]\ntrusted = true\n' }, {}, 'asks'],
  ['the question turned off in the settings', { 'config.toml': '[folder_trust]\nenabled = false\n' }, {}, 'trusted'], ['the question turned off in the terminal', {}, { GROK_FOLDER_TRUST: '0' }, 'trusted'],
  ['the question kept on by an organization', { 'requirements.toml': '[folder_trust]\nenabled = true\n' }, { GROK_FOLDER_TRUST: '0' }, 'asks'],
] as const)('reads what the user’s Grok keeps of their trust: %s', async (_what, files, env, said) => {
  expect(doorOf().trust?.({ home: '/tab', cwd: '/w', own: OWN, env: { ...(await theirs({ ...files })), ...env } })).toBe(said);
});

type SignIn = { readonly what: string; readonly files?: Readonly<Record<string, string>>; readonly env?: Readonly<Record<string, string>>; readonly keyed?: true; readonly said: boolean };
it.each<SignIn>([
  { what: 'nothing', said: true }, { what: 'a sign-in', files: SIGNED_IN, said: false }, { what: 'a key in the terminal', env: { XAI_API_KEY: 'k' }, said: false }, { what: 'a key given to Briefy', keyed: true, said: false },
  { what: 'a model of their own', files: { 'config.toml': '[model.mine]\nmodel = "m"\n' }, said: false },
])('knows whether Grok shows its sign-in first: $what', async ({ files, env = {}, keyed, said }) => {
  expect(await doorOf().signedOut?.({ env: { ...(await theirs(files)), ...env }, keyed: keyed === true })).toBe(said);
});

describe('the sandbox it has', () => {
  type Case = { readonly what: string; readonly user?: Readonly<Record<string, string>>; readonly system?: Readonly<Record<string, string>>; readonly project?: Readonly<Record<string, string>>; readonly env?: Readonly<Record<string, string>>; readonly why: RegExp | null };
  const PROFILE = '[sandbox]\nprofile = "workspace"\n';
  it.each<Case>([
    { what: 'nothing is set', why: null },
    { what: 'the user’s organization has its own hooks alone run', user: { 'managed_config.toml': MANAGED }, why: /^your organization has Grok run only the organization’s hooks/u },
    { what: 'an administrator has', system: { 'requirements.toml': MANAGED }, why: /^your organization/u },
    { what: 'an organization turned that off', user: { 'managed_config.toml': 'allow_managed_hooks_only = false\n' }, why: null },
    { what: 'the user turned Briefy’s hook off', user: { 'disabled-hooks': 'plugin/briefy-session/PreToolUse:0:0\n' }, why: /^Briefy’s hook is switched off in your Grok/u },
    { what: 'they turned another off', user: { 'disabled-hooks': 'global/theirs:PreToolUse:0:0\n' }, why: null },
    { what: 'they run Grok in its own sandbox', user: { 'config.toml': PROFILE }, why: /own sandbox \(workspace\)/u },
    { what: 'the project does', project: { '.grok/config.toml': PROFILE }, why: /own sandbox/u },
    { what: 'an administrator pins it, whatever the terminal says', system: { 'requirements.toml': PROFILE }, env: { GROK_SANDBOX: 'off' }, why: /own sandbox/u },
    { what: 'their organization sets it where they do not', user: { 'managed_config.toml': PROFILE }, why: /own sandbox/u },
    { what: 'their terminal turns that off', user: { 'config.toml': PROFILE }, env: { GROK_SANDBOX: 'off' }, why: null },
    { what: 'they have Grok ask about nothing', user: { 'config.toml': '[ui]\npermission_mode = "always-approve"\n' }, why: null },
  ])('is Briefy’s only where Briefy is not known to ask: $what', async ({ user, system = {}, project = {}, env = {}, why }) => {
    const machine = await tempDir(), repo = await tempDir();
    written(machine, system); written(repo, project);
    expect(await boxesUnder(machine)({ repo, env: { ...(await theirs(user)), ...env } })).toEqual(why === null ? null : expect.stringMatching(why));
  });

  it('is asked for as its home is readied where the checkout’s own settings call for it', async () => {
    const cwd = await tempDir(), env = await theirs();
    expect(await readied('grok', cwd, { ...env })).toEqual([]);
    written(cwd, { '.grok/config.toml': PROFILE });
    await expect(readied('grok', cwd, { ...env })).rejects.toThrow(NeedsSandbox);
  });

  onHost('is Briefy’s for a Grok that Briefy was not checked on, and the row names it', async () => {
    expect(await boxedByVersion('grok', ['1.0.112', '1.0.113', '1.0.116', '2.0.25'])).toEqual([expect.stringMatching(/^Grok 1\.0\.112 is too old for .*: Briefy needs 1\.0\.113 or a later Grok 1$/u), undefined, undefined, expect.stringMatching(/^Grok 2\.0\.25 is newer than Briefy was checked on/u)]);
  });
});

it('keeps a conversation in the user’s own Grok as the tab goes on in the sandbox, and the row says so', async () => {
  const home = await tempDir(), environment = TerminalEnvironment.from({ ...(await theirs()) });
  const starts = (session: string, own?: typeof OWN) => doorOf().prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own, environment, opening: { session, resume: session !== '', token: null } });
  await starts('', OWN);
  expect(await starts('s-1', OWN)).toEqual(['runs on your own Grok sign-in, as in your terminal']);
  expect([await starts('s-1'), await starts('s-2')]).toEqual([[expect.stringMatching(/stays in your own Grok/u)], []]);
});

it.each([
  ['run_terminal_command', { command: 'git push' }, [{ kind: 'shell', command: 'git push', asYou: true }]], ['Shell', { command: 'ls', working_directory: '/w/sub' }, [{ kind: 'shell', command: 'ls', asYou: true, from: '/w/sub' }]], ['monitor', { command: 'ls' }, [{ kind: 'shell', command: 'ls', asYou: true }]],
  ['read_file', { target_file: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['Read', { path: '.env' }, [{ kind: 'read', path: '/w/.env' }]],
  ['search_replace', { file_path: 'a' }, [{ kind: 'edit', path: '/w/a' }]], ['write', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['StrReplace', { path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['EditNotebook', { target_notebook: '/a' }, [{ kind: 'edit', path: '/a' }]],
  ['Delete', { path: 'a b' }, [{ kind: 'shell', command: 'rm -- \'a b\'', asYou: true }]],
  ['grep', { pattern: 'a', path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['grep', { pattern: 'a' }, []],
  ['run_terminal_command', {}, [{ kind: 'other', name: 'run_terminal_command', input: {}, unread: true }]],
  ['github__search', { q: 'a' }, []], ['workflow', { name: 'a' }, []], ['spawn_subagent', { prompt: 'a' }, []],
])('reads a call by %s with %j as what it does', (tool, input, read) => {
  expect(callsAt(GROK_READS, { tool, input, id: '', log: '', cwd: '/w' })).toEqual(read.map((call) => (call.kind === 'other' ? call : { from: '/w', ...call })));
});

it('has Briefy’s card where a settings file that Grok goes by names the mode that refuses what it would ask about, or cannot be read', async () => {
  const root = await tempDir(), cwd = join(root, 'repo', 'sub'), onCard = async (files: Readonly<Record<string, string>>): Promise<boolean> => {
    rmSync(root, { recursive: true, force: true });
    written(root, { 'repo/sub/a': '', ...files });
    return asksOnCard(await readsAt(GROK_READS, { cwd, env: {} }));
  };
  const mode = (named: string): string => JSON.stringify({ permissions: { defaultMode: named, allow: ['Bash(git push)'] } });
  expect([await onCard({}), await onCard({ 'repo/.claude/settings.json': mode('default') }), await onCard({ 'repo/sub/.claude/settings.json': '{}' })]).toEqual([false, false, false]);
  for (const file of ['repo/sub/.claude/settings.json', 'repo/.claude/settings.local.json']) for (const text of [mode('dontAsk'), JSON.stringify({ defaultMode: 'dontAsk' }), '{']) expect(await onCard({ [file]: text }), `${file} ${text}`).toBe(true);
});

it('says on the row for as long as the user has Briefy’s hook switched off in Grok, and of no other hook', async () => {
  const env = await theirs(), says = (): Promise<string | null> | undefined => doorOf().hookOff?.({ env, home: '', heard: new Set(), session: () => '' }), off = (line: string): void => { written(env.GROK_HOME, { 'disabled-hooks': `${line}\n` }); };
  expect(await says()).toBeNull();
  off('plugin/briefy-session/hooks:pre_tool_use[0].hooks[0]');
  expect(await says()).toMatch(/its Hooks list turns it on$/u);
  off('plugin/theirs/hooks:pre_tool_use[0].hooks[0]');
  expect(await says()).toBeNull();
});
