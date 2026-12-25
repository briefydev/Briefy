// Your own CLI in a room (rooms P1b, task row 4): what it is started with, and the version it is checked for.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomCli } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { roomArgs, ROOM_VERSIONS } from './claude-room.js';
import { rawSpawn, tempDir } from './fixture.js';
import { variablesOf } from './pty.js';
import * as config from './own-config.js';
import * as terminal from './room-terminal.js';
import { unjailed } from './jail.js';
import * as bins from '../providers/cli-bins.js';
import * as status from '../providers/claude-status.js';
import * as logins from '../providers/login-homes.js';

// Your own memory folder, stood in for: nothing in this file reads or makes a folder of yours (task row 52).
vi.mock('./claude-memory.js', async (original) => ({ ...(await original<typeof import('./claude-memory.js')>()), sharedMemoryOf: (): string => '/your/memory' }));

// Your skills folder, stood in for: no test here reads yours.
const own = vi.hoisted(() => ({ skills: '' }));
vi.mock('./worker-setup.js', async (original) => ({ ...(await original<typeof import('./worker-setup.js')>()), ownSkills: (): string => own.skills }));

const path = process.env['PATH'];
afterEach(() => {
  vi.restoreAllMocks();
  process.env['PATH'] = path;
});

/** A CLI on the PATH that says this version. */
const saying = async (version: string): Promise<void> => {
  const dir = await tempDir();
  const cli = join(dir, 'claude');
  writeFileSync(cli, `#!/bin/sh\necho "${version} (Claude Code)"\n`);
  chmodSync(cli, 0o755);
  process.env['PATH'] = `${dir}:${path ?? ''}`;
};

const ready = async (): Promise<Awaited<ReturnType<NonNullable<typeof claudeCodeAdapter.room>['ready']>>> => {
  const door = claudeCodeAdapter.room;
  if (door === undefined) throw new Error('no room door');
  return door.ready();
};

describe('a room’s command line', () => {
  it('begins the session the room chose, in your own permission mode, with its own sandbox off, hooks that watch and the full-screen renderer', () => {
    const args = roomArgs({ facts: '/f', cwd: '/w', session: 's-1', resume: false, mcp: null, version: '2.1.283' });
    expect(args).toEqual(expect.arrayContaining(['--session-id', 's-1', '--setting-sources=user', '--strict-mcp-config', '--add-dir', '/w']));
    expect(args.join(' ')).not.toMatch(/--permission-mode|--dangerously|--resume|--model/u);
    const settings: unknown = JSON.parse(args[args.indexOf('--settings') + 1] ?? '');
    expect(settings).toMatchObject({ sandbox: { enabled: false }, disableAllHooks: false, disableRemoteControl: true, tui: 'fullscreen', syncClaudeAiPlugins: false, hooks: { Stop: [{ hooks: [{ type: 'command', timeout: 5 }] }] } });
  });

  it('points its memory at the folder your own CLI keeps for the repo, where the room shares it (task row 52)', () => {
    const settingsOf = (args: readonly string[]): unknown => JSON.parse(args[args.indexOf('--settings') + 1] ?? '');
    const o = { facts: '/f', cwd: '/w', session: 's-1', resume: false, mcp: null, version: '2.1.287' };
    expect(settingsOf(roomArgs({ ...o, memory: '/home/dev/.claude/projects/-repo/memory' }))).toMatchObject({ autoMemoryDirectory: '/home/dev/.claude/projects/-repo/memory', tui: 'fullscreen' });
    expect(settingsOf(roomArgs(o))).not.toHaveProperty('autoMemoryDirectory');
  });

  it('shares your memory with a CLI that reads the setting from its flags, and none with an older one', () => {
    const cli = (version: string): RoomCli => ({ file: '', version, note: '' });
    const door = claudeCodeAdapter.room;
    expect(['2.1.287', '2.1.282', '2.1.281'].map((v) => door?.memory?.('/w', cli(v)))).toEqual(['/your/memory', '/your/memory', null]);
  });

  it('takes the same session up again rather than beginning one', () => {
    const args = roomArgs({ facts: '/f', cwd: '/w', session: 's-1', resume: true, mcp: '{"mcpServers":{}}', version: '2.1.283' });
    expect(args).toEqual(expect.arrayContaining(['--resume', 's-1', '--mcp-config', '{"mcpServers":{}}']));
    expect(args).not.toContain('--session-id');
  });

  it('names your plugins to its CLI, and none where you have none (task row 87)', () => {
    const o = { facts: '/f', cwd: '/w', session: 's-1', resume: false, mcp: null, version: '2.1.292' };
    expect(roomArgs({ ...o, plugins: ['--plugin-dir', '/h/your-plugins/a_m'] })).toEqual(expect.arrayContaining(['--plugin-dir', '/h/your-plugins/a_m']));
    expect(roomArgs(o)).not.toContain('--plugin-dir');
  });

  it('begins a session on the model and effort the + form chose, and takes one up again on its own model at the effort it ran at', () => {
    const chosen = { facts: '/f', cwd: '/w', session: 's-1', mcp: null, version: '2.1.283', model: 'm-1', effort: 'high', first: 'go' };
    const args = roomArgs({ ...chosen, resume: false });
    expect(args.slice(args.indexOf('--session-id'))).toEqual(['--session-id', 's-1', '--model', 'm-1', '--effort', 'high', '--', 'go']);
    // `--resume` brings the model back and drops the effort (measured on 2.1.286): the effort is passed again, the model never.
    const resumed = roomArgs({ ...chosen, first: undefined, resume: true });
    expect(resumed.slice(resumed.indexOf('--resume'))).toEqual(['--resume', 's-1', '--effort', 'high']);
    expect(roomArgs({ ...chosen, effort: undefined, resume: true }).join(' ')).not.toMatch(/--model|--effort/u);
  });

  it('starts a CLI older than the effort flag on its own effort, and still on the model chosen', () => {
    const args = roomArgs({ facts: '/f', cwd: '/w', session: 's-1', resume: false, mcp: null, version: '2.1.250', model: 'm-1', effort: 'high' });
    expect(args.slice(args.indexOf('--session-id'))).toEqual(['--session-id', 's-1', '--model', 'm-1']);
  });
});

describe('the CLI a room opens on', () => {
  it('is given its shell settings as flag settings too', async () => {
    vi.spyOn(config, 'seedOwnConfig').mockReturnValue(null);
    const started = vi.spyOn(terminal, 'roomTerminal'), cwd = await tempDir(), home = await tempDir();
    started.mockImplementation(() => { throw new Error('nothing is started here'); });
    expect(() => claudeCodeAdapter.room?.open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home }, { session: 's-1', token: '', resume: false, cli: { file: '/stand-in/claude', version: ROOM_VERSIONS.proven, note: '' }, told: () => Promise.resolve(undefined) })).toThrow('nothing is started here');
    const { args = [], env: starts = {} } = started.mock.calls[0]?.[0] ?? {}, env = variablesOf(starts), settings: unknown = JSON.parse(args[args.indexOf('--settings') + 1] ?? '');
    expect(env['CLAUDE_CODE_SHELL_PREFIX']).toMatch(/-commands\.sh$/u);
    expect(settings).toMatchObject({ env: { CLAUDE_CODE_SHELL: env['CLAUDE_CODE_SHELL'], CLAUDE_CODE_SHELL_PREFIX: env['CLAUDE_CODE_SHELL_PREFIX'] } });
  });

  it('asks the public login interface for its selected binary and accepts only confirmed sign-in', async () => {
    vi.spyOn(bins, 'claudeExecutable').mockReturnValue({ pathToClaudeCodeExecutable: '/stand-in/claude' });
    vi.spyOn(bins, 'pickedBin').mockReturnValue(null);
    vi.spyOn(bins, 'onPath').mockReturnValue(null);
    vi.spyOn(logins, 'sharedLogin').mockReturnValue({ CLAUDE_CONFIG_DIR: '/stand-in/login' });
    const legacy = vi.spyOn(status, 'claudeLogin').mockResolvedValue(null);
    const login = vi.spyOn(status, 'cliLogin')
      .mockResolvedValueOnce({ signedIn: true, billing: 'plan', plan: 'max' })
      .mockResolvedValueOnce({ signedIn: false, billing: null, plan: null })
      .mockResolvedValueOnce({ signedIn: null, billing: null, plan: null });
    const signedIn = claudeCodeAdapter.room?.signedIn;
    if (signedIn === undefined) throw new Error('no room sign-in check');
    expect(await signedIn()).toBe(true);
    expect(await signedIn()).toBe(false);
    expect(await signedIn()).toBe(false);
    expect(login).toHaveBeenCalledTimes(3);
    for (const at of [1, 2, 3]) expect(login).toHaveBeenNthCalledWith(
      at, 'claude-code', '/stand-in/claude', expect.objectContaining({ CLAUDE_CONFIG_DIR: '/stand-in/login' }),
    );
    expect(legacy).not.toHaveBeenCalled();
  });

  it('is refused below the oldest version a room needs, and says how to update', async () => {
    await saying('2.1.100');
    const r = await ready();
    expect(r.ok ? '' : r.error).toMatch(/2\.1\.100 is older than Briefy needs to drive it \(2\.1\.234 or later\) — run `claude update`/u);
  });

  it('opens on the version it was proven on with nothing to say, and says so past it', async () => {
    await saying(ROOM_VERSIONS.proven);
    const proven = await ready();
    expect(proven.ok ? proven.value : null).toMatchObject({ version: ROOM_VERSIONS.proven, note: '' });
    await saying('2.2.0');
    const later = await ready();
    expect(later.ok ? later.value.note : '').toContain('newer than Briefy was proven on');
  });
});

describe('your skills in a room', () => {
  it('are laid out in its home where they live before it opens, all of each that its jail reads, as your own CLI runs them, and what it does not read is said', async () => {
    const door = claudeCodeAdapter.room, home = await tempDir();
    own.skills = await tempDir();
    const skill = join(own.skills, 'deploy');
    mkdirSync(join(skill, '.claude-plugin'), { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: deploy\nhooks:\n  Stop: []\n---\n');
    writeFileSync(join(skill, 'run.sh'), 'echo ran');
    writeFileSync(join(skill, 'token.json'), '{}');
    const left = await door?.prepare?.({ home, cwd: '/w', file: '/cli', jail: unjailed(), reads: (at) => at !== join(skill, 'token.json') });
    const laid = join(home, 'skills', 'deploy');
    expect([readFileSync(join(laid, 'SKILL.md'), 'utf8'), lstatSync(join(laid, 'run.sh')).isSymbolicLink(), existsSync(join(laid, '.claude-plugin')), existsSync(join(laid, 'token.json'))]).toEqual(['---\nname: deploy\nhooks:\n  Stop: []\n---\n', true, true, false]);
    expect(left).toEqual(['your skill deploy comes without token.json: the sandbox does not read them where they are kept']);
    // A jail that shuts the files beside a secret shuts its SKILL.md too: that is still written from the text read here,
    // and the rest it does not read is said in one order whatever the disk lists first.
    writeFileSync(join(skill, 'a.pem'), 'key');
    const shut = await door?.prepare?.({ home, cwd: '/w', file: '/cli', jail: unjailed(), reads: (at) => ![join(skill, 'token.json'), join(skill, 'a.pem'), join(skill, 'SKILL.md')].includes(at) });
    expect([readFileSync(join(laid, 'SKILL.md'), 'utf8'), shut]).toEqual(['---\nname: deploy\nhooks:\n  Stop: []\n---\n', ['your skill deploy comes without a.pem, token.json: the sandbox does not read them where they are kept']]);
  });

  it('come with those synced from your account, and no plugin synced so, which is named', async () => {
    const door = claudeCodeAdapter.room, home = await tempDir(), dir = await tempDir();
    own.skills = join(dir, 'skills');
    mkdirSync(join(own.skills, 'synced', 'account', 'docs'), { recursive: true });
    mkdirSync(join(dir, 'plugins', 'synced', 'account', 'kit'), { recursive: true });
    expect(await door?.prepare?.({ home, cwd: '/w', file: '/cli', jail: unjailed(), reads: () => true })).toEqual([expect.stringMatching(/^your plugins synced from claude\.ai left out: kit\. /u)]);
    expect(existsSync(join(home, 'skills', 'synced', 'account', 'docs'))).toBe(true);
  });
});
