// What a Copilot session with no sandbox starts with, on the user's own Copilot home.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { boxesUnder, COPILOT_READS } from './copilot-own.js';
import { copilotHome } from './copilot-room.js';
import { tempDir } from './fixture.js';
import { LONGEST_S, roomWaitFor } from './hooks.js';
import { unjailed } from './jail.js';
import { onHost } from './jail-fixture.js';
import { boxedAsSaid, boxedByVersion, newSession, opensIn, OWN, settingsFolder, tabDoor, written, type BoxedCase } from './own-fixture.js';
import { NeedsSandbox } from './own-start.js';
import { objectIn, roomHome } from './room-home.js';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { callsAt } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

const doorOf = () => tabDoor('copilot');
/** The user's own Copilot home with these settings, as the environment names it. */
const theirs = async (settings: unknown): Promise<{ readonly COPILOT_HOME: string }> => ({ COPILOT_HOME: await settingsFolder(settings) });
const MASKED = { url: 'https://127.0.0.1:1', placeholder: 'gho_placeholder', ca: 'CERTIFICATE', forget: () => undefined };
const ALL = { defaultPermissionMode: 'allow-all' }, ASSISTED = { defaultPermissionMode: 'assisted' }, DENIES = { deniedUrls: ['denied.example'] };

afterEach(() => { vi.unstubAllEnvs(); });

describe('its start', () => {
  const start = async (o: { readonly env?: Readonly<Record<string, string>>; readonly key?: true; readonly trusts?: string } = {}) => {
    const env = { ...(await theirs(ASSISTED)), ...o.env }, home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    const given = copilotHome({ home, facts, cwd: await tempDir(), token: null, masked: o.key === true ? MASKED : null, own: { ...OWN, trusts: o.trusts ?? null }, environment: TerminalEnvironment.from({ ...env }) });
    return { env, home, given };
  };
  const argsOf = async (r: { readonly resume: boolean; readonly first?: string }): Promise<readonly string[]> => {
    const bin = await tempDir(), home = await tempDir(), seen = join(bin, 'args');
    writeFileSync(join(bin, 'copilot'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\n`, { mode: 0o755 });
    const { options } = opensIn(doorOf(), 0, { cwd: home, workerId: 'room-1', vendorHome: home, environment: TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '' }) });
    const worker = doorOf().open(options, { ...newSession(join(bin, 'copilot')), session: 's-1', ...r });
    try { await vi.waitFor(() => { expect(existsSync(seen) && readFileSync(seen, 'utf8').endsWith('\n')).toBe(true); }, 10_000); } finally { await worker.close(); }
    return readFileSync(seen, 'utf8').trimEnd().split('\n');
  };

  it('is on the user’s own home, which it neither names nor writes to, with what is Briefy’s in the tab’s', async () => {
    const { env, home, given } = await start({ env: { COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/theirs' } });
    const word = join(home, 'copilot-word');
    expect([given['COPILOT_HOME'], given['COPILOT_GITHUB_TOKEN'], given['COPILOT_CUSTOM_INSTRUCTIONS_DIRS']]).toEqual([undefined, undefined, `/theirs,${word}`]);
    expect(readFileSync(join(word, 'AGENTS.md'), 'utf8')).toContain(ROOM_BROWSER_NOTE);
    expect([readdirSync(env.COPILOT_HOME), objectIn(join(env.COPILOT_HOME, 'settings.json'))]).toEqual([['settings.json'], ASSISTED]);
  });

  it('has a hook on each call that waits as long as a card may', async () => {
    const { home } = await start(), { hooks } = objectIn(join(home, 'copilot-plugin', 'hooks.json'));
    expect(hooks).toMatchObject({ SessionStart: [{ hooks: [{ type: 'command' }] }], PreToolUse: [{ hooks: [{ type: 'command', timeout: LONGEST_S }] }] });
    // Copilot asks such a hook before it reads the rules by which the user allows a call.
    expect(hooks).not.toHaveProperty('PermissionRequest');
    expect(roomWaitFor('PreToolUse', { reads: COPILOT_READS })).toBeGreaterThan(PTY.askedHookS);
  });

  it('is first heard in a home of the tab’s that trusts that start’s folder alone, where no model is reached', async () => {
    const { given } = await start({ trusts: '/empty' }), home = given['COPILOT_HOME'] ?? '';
    expect(given).toMatchObject({ COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9' });
    expect((await start()).given).not.toHaveProperty('COPILOT_OFFLINE');
    expect(objectIn(join(home, 'config.json'))).toMatchObject({ trustedFolders: ['/empty'] });
    expect([doorOf().trust?.({ home, cwd: home, own: OWN, env: {} }), doorOf().hooksAwaitTrust]).toEqual(['asks', true]);
  });

  it('has a stand-in for a token given to Briefy, and opens on the user’s own sign-in without one', async () => {
    expect((await start({ key: true })).given['COPILOT_GITHUB_TOKEN']).toBe(MASKED.placeholder);
    expect(doorOf().ownLogin?.()).toBe(true);
  });

  onHost.each([['a new one', { resume: false }], ['one taken up again', { resume: true, first: 'go on' }]] as const)('gives Copilot no leave for any call on its command line: %s', async (_what, r) => {
    const args = await argsOf(r);
    expect(args.slice(0, 2)).toEqual(['--session-id', 's-1']);
    expect(args.filter((arg) => /allow|yolo|assisted|autopilot/u.test(arg))).toEqual([]);
    expect([args.some((arg) => arg.startsWith('--plugin-dir=')), args.includes('--no-auto-update'), args.at(-1) === 'go on']).toEqual([true, true, 'first' in r]);
  });
});

it.each([[{}, /^Copilot asks by your own rules here/u], [ASSISTED, /^your settings start a new Copilot conversation in its assisted mode.*\/mode full-auto$/u], [DENIES, /^your settings deny addresses, so Copilot asks its own questions here$/u]])('says on its row whose rules Copilot asks by: %j', async (settings, row) => {
  expect((await doorOf().own?.('/w', await theirs(settings)))?.said).toEqual([expect.stringMatching(row)]);
});

it.each([['Bash', {}, true], ['write_bash', { input: '' }, true], ['write_bash', { input: 'ls{enter}' }, true], ['Edit', {}, true], ['Bash', { command: 'ls' }, false], ['Grep', { pattern: 'x' }, false], ['mcp__theirs__look', {}, false]])('tells a call it cannot read from one with nothing to ask about: %s %j', (tool, input, unread) => {
  expect(COPILOT_READS.unread?.(tool, input)).toBe(unread);
});

it('goes by the addresses the user denies as they stand at each call, theirs and the project’s', async () => {
  const cwd = await tempDir(), env = await theirs({ deniedUrls: [] }), denies = () => COPILOT_READS.keepsRules?.({ cwd, env });
  expect(denies()).toBe(false);
  writeFileSync(join(env.COPILOT_HOME, 'settings.json'), JSON.stringify(DENIES));
  expect(denies()).toBe(true);
  writeFileSync(join(env.COPILOT_HOME, 'settings.json'), '{}');
  mkdirSync(join(cwd, '.github', 'copilot'), { recursive: true });
  writeFileSync(join(cwd, '.github', 'copilot', 'settings.local.json'), JSON.stringify(DENIES));
  expect(denies()).toBe(true);
});

describe('the sandbox it has', () => {
  const ALLOWS = /^your Copilot is set to allow everything/u;
  it.each<BoxedCase>([
    { what: 'the project has hooks off', project: { disableAllHooks: true }, why: /^the project’s Copilot settings turn all hooks off/u },
    { what: 'the user has', user: { disableAllHooks: true }, why: null },
    { what: 'the user runs commands in Copilot’s own sandbox', user: { sandbox: { enabled: true } }, why: /own sandbox/u },
    { what: 'they turned that off', user: { sandbox: { enabled: false } }, why: null },
    { what: 'they chose the assisted mode', user: ASSISTED, why: null },
    { what: 'they allow all', user: ALL, why: ALLOWS },
    { what: 'their terminal does', env: { COPILOT_ALLOW_ALL: ' Yes ' }, why: ALLOWS },
    { what: 'their terminal says no', env: { COPILOT_ALLOW_ALL: 'false' }, why: null },
    { what: 'their settings keep that mode out', user: { ...ALL, permissions: { disableBypassPermissionsMode: 'disable' } }, why: null },
    { what: 'they deny an address', user: DENIES, why: null },
    { what: 'nothing is set', why: null },
  ])('is Briefy’s only where Briefy is not known to ask: $what', async (row) => {
    for (const at of ['.github/copilot/settings.json', '.github/copilot/settings.local.json', '.claude/settings.json', '.claude/settings.local.json']) await boxedAsSaid(boxesUnder([]), { repo: await tempDir(), at, env: await theirs(row.user ?? {}) }, row);
  });

  it('is Briefy’s where an administrator keeps settings or hooks on the machine', async () => {
    const repo = await tempDir(), machine = await tempDir(), env = await theirs({}), boxes = boxesUnder([join(machine, 'managed-settings.json')]);
    expect(await boxes({ repo, env })).toBeNull();
    written(machine, { 'managed-settings.json': '{}' });
    expect(await boxes({ repo, env })).toMatch(/administrator/u);
  });

  it('is asked for as its home is readied where the checkout’s own settings turn hooks off', async () => {
    const cwd = await tempDir(), home = await tempDir(), environment = TerminalEnvironment.from({ ...(await theirs({})) });
    const start = (): Promise<unknown> => Promise.resolve(doorOf().prepare?.({ home, cwd, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, environment }));
    expect(await start()).toEqual([]);
    written(cwd, { '.github/copilot/settings.local.json': '{"disableAllHooks":true}' });
    await expect(start()).rejects.toThrow(NeedsSandbox);
  });

  onHost('is Briefy’s for a Copilot older than the one Briefy was checked on, and the row names it', async () => {
    expect(await boxedByVersion('copilot', ['1.0.128', '1.0.129'])).toEqual([expect.stringMatching(/^Copilot 1\.0\.128 is older than 1\.0\.129/u), undefined]);
  });
});

describe('its conversation', () => {
  it('stays in the user’s own Copilot as the tab goes on in the sandbox, and the row says so', async () => {
    const home = await tempDir(), environment = TerminalEnvironment.from({ ...(await theirs({})) });
    const starts = (session: string, own?: typeof OWN) => doorOf().prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own, environment, opening: { session, resume: session !== '', token: null } }), paid: unknown = expect.stringMatching(/your own Copilot sign-in/u);
    expect([await starts('', OWN), await starts('s-1', OWN)]).toEqual([[paid], [paid]]);
    expect([await starts('s-1'), await starts('s-2')]).toEqual([[expect.stringMatching(/stays in your own Copilot/u)], []]);
  });
});

describe('its calls', () => {
  const patch = '*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n*** Delete File: b\n*** End Patch';
  const patched = [{ kind: 'edit', path: '/w/a' }, { kind: 'shell', command: 'rm -- \'b\'', asYou: true }];
  it.each([
    ['Bash', { command: 'git push' }, [{ kind: 'shell', command: 'git push', asYou: true }]], ['Bash', null, []], ['write_bash', { input: 'cd sub{enter}git push{enter}' }, [{ kind: 'shell', command: 'cd sub\ngit push\n', asYou: true }]],
    ['Read', { path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['Write', { path: '/a', file_text: '' }, [{ kind: 'edit', path: '/a' }]], ['Edit', { path: '/a' }, [{ kind: 'edit', path: '/a' }]],
    ['Edit', patch, patched], ['Edit', { patch }, patched], ['Edit', { input: patch }, patched],
    ['Grep', { pattern: 'a', path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['Grep', { pattern: 'a', paths: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['Grep', { pattern: 'a', glob: '.env*' }, [{ kind: 'read', path: '/w', files: ['/w/.env*'] }]],
    ['Grep', { pattern: 'a' }, []], ['Glob', { pattern: '*' }, []], ['run_program', { code: 'return 1' }, []],
  ])('by %s with %j are read as what they do', (tool, input, read) => {
    expect(callsAt(COPILOT_READS, { tool, input, id: '', log: '', cwd: '/w' })).toEqual(read.map((call) => ({ from: '/w', ...call })));
  });
});
