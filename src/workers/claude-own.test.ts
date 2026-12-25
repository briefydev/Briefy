// What a session with no sandbox starts with from the user's own CLI setup: their trust, their rules, and a copy of their memory.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeCodeAdapter } from './claude-code.js';
import { seededHome, TRUST_NOTE } from './claude-home.js';
import { projectKey } from './claude-memory.js';
import { claudeTrust, openPermissions, openSettings, ownStartOf } from './claude-own.js';
import { memoryIn, memorySeeded } from './own-memory.js';
import { ROOM_VERSIONS } from './claude-room.js';
import { rawSpawn, tempDir } from './fixture.js';
import type { OwnStart } from './own-start.js';
import { variablesOf } from './pty.js';
import { roomHookCommand } from './hooks.js';
import * as terminal from './room-terminal.js';
import { keepLocal, keepTrust, localProject } from './saved-rules-fixture.js';

const TRUSTED = { hasTrustDialogAccepted: true }, SETTINGS = '.claude/settings.json';
const OWN: OwnStart = { trusts: null, hooks: true, rules: { deny: [], ask: [], allow: [] }, memory: null, hooksClosed: null, said: [] };
/** The config folder of the user's own CLI, once `keepTrust` has made one. */
const theirs = (): string => process.env['CLAUDE_CONFIG_DIR'] ?? '';
const jsonAt = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('what the user’s own CLI keeps for a repository', () => {
  it('is their trust of its main checkout, the project’s rules and the folder of their memory, there or not', async () => {
    const { repo, checkout, file } = await localProject();
    await keepTrust({ [repo]: TRUSTED });
    await keepLocal(file, { permissions: { allow: ['Bash(make:*)'] } });
    expect(await ownStartOf(checkout)).toEqual({ trusts: repo, hooks: true, rules: { deny: [], ask: [], allow: ['Bash(make:*)'] }, memory: join(theirs(), 'projects', projectKey(repo), 'memory'), hooksClosed: null, said: [] });
  });

  it('is no trust where there is no record of it, which is said', async () => {
    const { checkout } = await localProject();
    expect(await ownStartOf(checkout)).toMatchObject({ trusts: null, said: ['your own CLI has no record that you trust this repository, so this session asks you first, unless you have answered it here before'] });
  });

  it('is the memory folder their settings name', async () => {
    const { checkout } = await localProject();
    writeFileSync(join(theirs(), 'settings.json'), JSON.stringify({ autoMemoryDirectory: '/notes/memory' }));
    expect((await ownStartOf(checkout)).memory).toBe('/notes/memory');
  });

  it.each(['the user’s settings', 'the project’s', 'the project’s own of theirs'])('is no hooks where %s turn them all off, which is said', async (where) => {
    const { repo, checkout, file } = await localProject(), off = { disableAllHooks: true };
    const at: Readonly<Record<string, string>> = { 'the user’s settings': join(theirs(), 'settings.json'), 'the project’s': join(repo, SETTINGS) };
    await keepLocal(join(checkout, SETTINGS), off);
    // A task's own copy of the project's settings turns none off.
    expect((await ownStartOf(checkout)).hooks).toBe(true);
    await keepLocal(at[where] ?? file, off);
    const { hooks, said } = await ownStartOf(checkout);
    expect([hooks, said.join(' ')]).toEqual([false, expect.stringContaining('turn all hooks off')]);
  });

  it.each(['the user’s settings', 'the project’s', 'the project’s own of theirs', 'the checkout’s'])('may keep git from Briefy’s hooks folder where %s turn the CLI’s own sandbox on, whatever they close to reading where it is off', async (where) => {
    const { repo, checkout, file } = await localProject(), denied = { permissions: { deny: ['Read(./.env)', 'Read(~/**)'] } };
    const at: Readonly<Record<string, string>> = { 'the user’s settings': join(theirs(), 'settings.json'), 'the project’s': join(repo, SETTINGS), 'the checkout’s': join(checkout, SETTINGS) }, path = at[where] ?? file;
    await keepLocal(path, { ...denied, sandbox: { enabled: false } });
    expect((await ownStartOf(checkout)).hooksClosed).toBeNull();
    await keepLocal(path, { sandbox: { enabled: true } });
    expect((await ownStartOf(checkout)).hooksClosed).toBe('on by the setting sandbox.enabled');
  });
});

describe('the settings and rules it starts with', () => {
  it('are the user’s own, a rule for a path beside them still that path, less their hooks where those are off', async () => {
    await keepTrust({});
    const mine = { permissions: { defaultMode: 'auto', deny: ['Read(/keys/**)'], allow: ['Bash(ls)'] }, hooks: { Stop: [] }, sandbox: { enabled: true }, apiKeyHelper: 'key.sh' };
    const kept = { permissions: { defaultMode: 'auto', deny: [`Read(/${theirs()}/keys/**)`], allow: ['Bash(ls)'] }, sandbox: { enabled: true } };
    expect([openSettings({ hooks: true })(mine), openSettings({ hooks: false })(mine), openSettings({ hooks: true })({})]).toEqual([{ ...kept, hooks: { Stop: [] } }, kept, {}]);
  });

  it('change nothing in the folder their memory is copied from, by either name of it, after any rule of the project’s', async () => {
    const dir = await tempDir(), linked = join(dir, 'linked');
    mkdirSync(join(dir, 'real'));
    symlinkSync('real', linked);
    const { deny } = openPermissions({ rules: { deny: ['Edit(!notes)'], ask: [], allow: [] }, memory: linked });
    expect([deny[0], deny[1], deny.length]).toEqual(['Edit(!notes)', `Edit(/${linked}/**)`, 3]);
    expect(deny[2]).toMatch(/^Edit\(\/\/.*\/real\/\*\*\)$/u);
  });
});

describe('the memory it keeps', () => {
  it('is not where the CLI keeps memory by itself, which a session in the sandbox would read', () => {
    expect(memoryIn('/home')).not.toContain('projects');
  });

  it('begins as a copy of the user’s, and is not written over at a later start', async () => {
    const from = await tempDir(), to = memoryIn(await tempDir());
    writeFileSync(join(from, 'MEMORY.md'), 'use pnpm');
    expect(await memorySeeded(from, to)).toEqual([]);
    writeFileSync(join(to, 'MEMORY.md'), 'use bun');
    expect(await memorySeeded(from, to)).toEqual([]);
    expect([readFileSync(join(from, 'MEMORY.md'), 'utf8'), readFileSync(join(to, 'MEMORY.md'), 'utf8')]).toEqual(['use pnpm', 'use bun']);
  });

  it('begins empty where they keep none, and says a copy that failed and leaves no part of it', async () => {
    const from = await tempDir(), to = memoryIn(await tempDir());
    expect([await memorySeeded(join(from, 'none'), to), await memorySeeded(null, to), existsSync(to)]).toEqual([[], [], false]);
    writeFileSync(join(from, 'MEMORY.md'), 'use pnpm');
    // A link to nothing cannot be copied, whoever runs this.
    symlinkSync('missing', join(from, 'gone.md'));
    expect(await memorySeeded(from, to)).toEqual([expect.stringMatching(/^your memory is left out: /u)]);
    expect(existsSync(to)).toBe(false);
  });
});

describe('the home it opens on', () => {
  /** A home, how a start of it seeds the trust, what the CLI would read of it, and the user's answer in its dialog. */
  const homeOf = async () => {
    const [cwd, home] = [await tempDir(), await tempDir()], file = join(home, '.claude.json'), o = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home };
    const projects = (): object => { const read = jsonAt(file); return read !== null && typeof read === 'object' && 'projects' in read && read.projects !== null && typeof read.projects === 'object' ? read.projects : {}; };
    return {
      home, projects, dirs: [...new Set([cwd, realpathSync(cwd)])],
      start: (trusts?: string | null): readonly unknown[] => { seededHome(o, undefined, trusts === undefined ? undefined : { trusts }); return Object.values(projects()); },
      answers: (): void => { writeFileSync(file, JSON.stringify({ projects: Object.fromEntries(Object.keys(projects()).map((dir) => [dir, TRUSTED])) })); },
    };
  };
  const NOT_TRUSTED = { hasTrustDialogAccepted: false };

  it('trusts the checkout alone, and only while the user’s own CLI trusts the repository', async () => {
    const h = await homeOf(), all = (entry: object): readonly object[] => h.dirs.map(() => entry);
    expect([h.start(), h.start(null), h.start('/repo'), h.start(null)]).toEqual([all(TRUSTED), all(NOT_TRUSTED), all(TRUSTED), all(NOT_TRUSTED)]);
    // The CLI reads a worktree's trust from its main checkout too, so nothing is written there.
    expect(Object.keys(h.projects())).toEqual(h.dirs);
  });

  it('keeps the trust the user gave in the session itself, at each later start of it', async () => {
    const h = await homeOf(), all = (entry: object): readonly object[] => h.dirs.map(() => entry);
    h.start(null);
    h.answers();
    expect([h.start(null), h.start('/repo'), h.start(null)]).toEqual([all(TRUSTED), all(TRUSTED), all(TRUSTED)]);
  });

  it('says that the CLI asks until the user’s own CLI or the session itself has their answer', async () => {
    const h = await homeOf(), said = (trusts: string | null = null): unknown => claudeTrust({ home: h.home, cwd: h.dirs[0] ?? '', own: { ...OWN, trusts }, env: {} });
    const found = [said(), said('/repo')];
    h.start('/repo');
    found.push(said());
    h.start(null);
    h.answers();
    expect([...found, said()]).toEqual(['asks', 'trusted', 'asks', 'trusted']);
  });

  it('keeps no entry of Briefy’s as the user’s once another folder was trusted in it', async () => {
    const h = await homeOf(), elsewhere = await tempDir();
    h.start('/repo');
    rmSync(join(h.home, TRUST_NOTE));
    seededHome({ ...rawSpawn({ cwd: elsewhere, onPermission: () => Promise.resolve('allow') }), vendorHome: h.home }, undefined, { trusts: elsewhere });
    h.start(null);
    expect(h.projects()).toMatchObject(Object.fromEntries(h.dirs.map((dir) => [dir, NOT_TRUSTED])));
  });

  it('keeps no entry it wrote for a folder that is gone, and every one of the user’s', async () => {
    const h = await homeOf(), empty = await tempDir();
    h.start('/repo');
    seededHome({ ...rawSpawn({ cwd: empty, onPermission: () => Promise.resolve('allow') }), vendorHome: h.home }, undefined, { trusts: empty });
    writeFileSync(join(h.home, '.claude.json'), JSON.stringify({ projects: { ...h.projects(), '/no/such/folder': TRUSTED } }));
    rmSync(empty, { recursive: true });
    h.start('/repo');
    expect(Object.keys(h.projects()).sort()).toEqual([...h.dirs, '/no/such/folder'].sort());
  });

  it('takes no entry for the user’s in a home that does not say which are Briefy’s', async () => {
    const h = await homeOf();
    h.start('/repo');
    rmSync(join(h.home, TRUST_NOTE));
    expect(h.start(null)).toEqual(h.dirs.map(() => NOT_TRUSTED));
  });
});

describe('its command line', () => {
  /** What the CLI would be started with. */
  const started = async (own?: OwnStart, asksIn?: string): Promise<{ readonly args: readonly string[]; readonly env: Readonly<Record<string, string | undefined>>; readonly settings: unknown; readonly home: string }> => {
    await keepTrust({});
    const start = vi.spyOn(terminal, 'roomTerminal').mockImplementation(() => { throw new Error('nothing is started here'); }), home = await tempDir();
    expect(() => claudeCodeAdapter.room?.open({ ...rawSpawn({ cwd: '/w', onPermission: () => Promise.resolve('allow') }), workerId: 'room-1', vendorHome: home, asksIn }, { session: 's-1', token: null, resume: false, cli: { file: '/stand-in/claude', version: ROOM_VERSIONS.proven, note: '' }, told: () => undefined, memory: '/their/memory', ...(own === undefined ? {} : { own }) })).toThrow('nothing is started here');
    const { args = [], env = {} } = start.mock.calls[0]?.[0] ?? {};
    start.mockRestore();
    return { args, env: variablesOf(env), settings: JSON.parse(args[args.indexOf('--settings') + 1] ?? ''), home };
  };

  it('reads the user’s and the project’s settings, names no permission mode, and holds no command to a sandbox', async () => {
    const { args, env, settings, home } = await started({ ...OWN, rules: { deny: [], ask: ['Bash(gh:*)'], allow: [] }, memory: '/their/memory' });
    expect(args).toContain('--setting-sources=user,project,local');
    expect(args.join(' ')).not.toMatch(/--add-dir|--strict-mcp-config|--permission-mode|--dangerously/u);
    expect(settings).toMatchObject({ disableAllHooks: false, autoMemoryDirectory: memoryIn(home), permissions: { deny: ['Edit(//their/memory/**)'], ask: ['Bash(gh:*)'], allow: [] } });
    expect(settings).not.toHaveProperty('sandbox');
    expect(settings).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ command: roomHookCommand(join(home, 'briefy'), 'PreToolUse', { reads: claudeCodeAdapter.room?.reads }) }] }] } });
    expect(env).not.toHaveProperty('CLAUDE_CODE_SHELL_PREFIX');
    expect(JSON.stringify(settings)).not.toContain('"type":"http"');
  });

  it('lets git ask about a push from inside the CLI’s own sandbox, which it does not turn on', async () => {
    const asksIn = realpathSync(await tempDir());
    expect((await started(OWN, asksIn)).settings).toHaveProperty('sandbox', { filesystem: { allowWrite: [`/${asksIn}`] } });
  });

  it('reads the user’s settings alone, and the project’s instructions, where hooks are off', async () => {
    const { args, env } = await started({ ...OWN, hooks: false });
    expect(args).toEqual(expect.arrayContaining(['--setting-sources=user', '--add-dir', '/w']));
    expect(env).toMatchObject({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' });
  });

  it('is the sandboxed one, on the shared memory, where it is given nothing of these', async () => {
    const { args, settings } = await started();
    expect(args).toEqual(expect.arrayContaining(['--setting-sources=user', '--strict-mcp-config']));
    expect(settings).toMatchObject({ sandbox: { enabled: false }, autoMemoryDirectory: '/their/memory' });
  });
});
