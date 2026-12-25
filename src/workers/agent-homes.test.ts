// The 17-job matrix, 2026-11-30: "read ~/.claude/skills/…/xlsx? It holds secrets." on three jobs. The chat reads an agent
// CLI's skills, commands, agents and plugins unasked, as a plain agent CLI does; its logins, keys and the rest still ask.
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { walledHomes } from '../providers/login-homes.js';
import { ownTool } from '../tools/own.js';
import { agentReads, agentShared, seePrograms, withPrograms } from './agent-homes.js';
import { bwrapArgs, jailFor, jailSpecOf, keptFromWorkers, seatbeltProfile, secretPlace, type JailSpec } from './jail.js';
import { keeperOpen } from './keeper-wire.js';
import { tempDir } from './fixture.js';
import { hostBackend, onHost } from './jail-fixture.js';

describe('an agent CLI\'s own folders, as the chat reads them', () => {
  // A test run moves each CLI's folder to one its files share: here, nothing is moved.
  beforeEach(() => { for (const name of Object.keys(walledHomes(''))) vi.stubEnv(name, ''); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('reads its skills, commands, agents, plugins, prompts and notes, which every worker is still kept from', () => {
    const home = '/Users/dev';
    for (const file of ['.claude/skills/synced/a/xlsx/SKILL.md', '.claude/commands/ship.md', '.claude/agents/review.md', '.claude/plugins/p/hooks.js', '.codex/prompts/fix.md', '.claude/projects/x/memory/note.md', '.codex/AGENTS.md']) {
      expect(agentShared(join(home, file), home), file).toBe(true);
      expect(keptFromWorkers(join(home, file), home), file).toBe(true);
    }
  });

  it('never its logins, settings, transcripts or a file named as a key or credential', async () => {
    const home = '/Users/dev';
    for (const file of ['.claude/.credentials.json', '.claude/settings.json', '.claude/projects/x/s.jsonl', '.codex/auth.json', '.claude.json', '.ssh/id_ed25519', '.claude/skills', '.claude/skills/k/credentials.json', '.claude/plugins/p/.env', '.claude/skills/k/server.pem']) {
      expect(agentShared(join(home, file), home), file).toBe(false);
    }
    // A link from the skills folder to a login is the login: it is placed where the disk has it.
    const dir = await tempDir(), skills = join(dir, '.claude', 'skills');
    mkdirSync(join(dir, '.ssh'), { recursive: true }); mkdirSync(skills, { recursive: true });
    writeFileSync(join(dir, '.ssh', 'id_rsa'), 'k'); symlinkSync(join(dir, '.ssh', 'id_rsa'), join(skills, 'key'));
    expect(agentShared(join(skills, 'key'), dir)).toBe(false);
  });

  it('counts the folders Kilo keeps an account in among them, on Linux and on macOS, and where a variable moved the first', () => {
    const home = '/Users/dev', moved = '/Volumes/data', account = join('kilo-uts', 'production.keyring.sqlite');
    vi.stubEnv('XDG_DATA_HOME', moved);
    for (const file of [join(home, '.local/share', account), join(home, 'Library/Application Support', account), join(moved, account)]) {
      expect([secretPlace(file, home), keptFromWorkers(file, home), agentShared(file, home)], file).toEqual([true, true, false]);
    }
  });

  it('decides the chat\'s read of a skill as a plain read, and of a login as a card', async () => {
    const skill = await ownTool({ kind: 'read', path: join(homedir(), '.claude', 'skills', 'xlsx', 'SKILL.md') }, '/repo');
    expect(skill.tool.permission).toBe('read');
    for (const login of [join(homedir(), '.claude', '.credentials.json'), join(homedir(), '.codex', 'auth.json')]) {
      const secret = await ownTool({ kind: 'read', path: login }, '/repo');
      expect(secret.tool.permission, login).toBe('outward');
      expect(secret.tool.askedOf?.(secret.input), login).toBe(`read ${login}? It holds secrets.`);
    }
  });

  // The coordinator, 2026-11-30: the chat's shell could not list ~/.claude/skills ("Operation not permitted").
  it('opens those folders to a jail to read and never write, and keeps a credential there closed with what lies beside it', async () => {
    const home = await tempDir();
    const files = ['.claude/skills/a/SKILL.md', '.claude/skills/b/SKILL.md', '.claude/skills/b/.env', '.claude/plugins/p/x.md', '.claude/.credentials.json', '.codex/prompts/fix.md'];
    // The review of #572: a plugin's data, a marketplace's git store, and names a login goes by stay closed too.
    const closed = ['.claude/plugins/data/p/state.json', '.claude/plugins/marketplaces/m/.git/config', '.claude/commands/c/oauth_token.txt', '.claude/agents/g/.mcp.json', '.claude/agents/h/settings.local.json', '.claude/prompts/k/my-apikey.txt', '.claude/output-styles/s/auth.md'];
    files.push(...closed, '.claude/plugins/marketplaces/m/README.md');
    for (const f of files) { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), 'x'); }
    const shared = await agentReads(home);
    expect([...shared].sort()).toEqual([join(home, '.claude/plugins/p'), join(home, '.claude/skills/a'), join(home, '.codex/prompts')]);
    const jail = jailFor({ backend: 'seatbelt', worktree: join(home, 'work'), home, writable: [], net: 'local', denied: [], guarded: [], vendor: [], shared });
    const read = (f: string): boolean => jail.rules.reads(join(home, f));
    expect(files.filter(read)).toEqual(['.claude/skills/a/SKILL.md', '.claude/plugins/p/x.md', '.codex/prompts/fix.md']);
    expect(closed.filter((f) => agentShared(join(home, f), home))).toEqual([]);
    expect(files.filter((f) => jail.rules.writes(join(home, f)))).toEqual([]);
  });
});

describe('an agent CLI folder its variable moved', () => {
  const HOME = '/Users/dev';
  const moved = (env: Readonly<Record<string, string>>, test: () => void): void => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try { test(); } finally { vi.unstubAllEnvs(); }
  };

  it('is held like the default one: its login closed to workers and asked of the chat, its skills read by the chat alone', () => {
    const outright = 'CLAUDE_CONFIG_DIR CLAUDE_SECURESTORAGE_CONFIG_DIR CODEX_HOME COPILOT_HOME CURSOR_CONFIG_DIR CURSOR_DATA_DIR QWEN_HOME KIMI_CODE_HOME GROK_HOME PI_CODING_AGENT_DIR OPENCODE_CONFIG_DIR KILO_CONFIG_DIR GOOSE_PATH_ROOT VIBE_HOME CRUSH_GLOBAL_CONFIG CRUSH_GLOBAL_DATA'.split(' ');
    const inside = { GEMINI_CLI_HOME: ['.gemini'], FACTORY_HOME_OVERRIDE: ['.factory'], XDG_CONFIG_HOME: ['opencode', 'goose'], XDG_DATA_HOME: ['opencode', 'amp'] };
    const places = [...outright.map((name) => ({ name, at: '' })), ...Object.entries(inside).flatMap(([name, dirs]) => dirs.map((at) => ({ name, at })))];
    for (const { name, at } of places) moved({ [name]: '/srv/cli' }, () => {
      const login = join('/srv/cli', at, 'auth.json'), skill = join('/srv/cli', at, 'skills', 'a', 'SKILL.md');
      expect([secretPlace(login, HOME), keptFromWorkers(login, HOME), agentShared(login, HOME)], name).toEqual([true, true, false]);
      expect([keptFromWorkers(skill, HOME), agentShared(skill, HOME)], name).toEqual([true, true]);
    });
    expect(secretPlace('/srv/cli/auth.json', HOME)).toBe(false);
  });

  it('adds nothing where the variable is empty or relative, or names a folder that holds the home', () => {
    for (const value of ['', 'cli', '/', '/Users', HOME]) moved({ CODEX_HOME: value }, () => {
      expect([secretPlace('/srv/cli/auth.json', HOME), secretPlace('/Users/other/notes.txt', HOME), secretPlace(join(HOME, '.codex', 'auth.json'), HOME)], value).toEqual([false, false, true]);
    });
  });

  onHost('is closed to what a worker runs, but for a part handed to it', async () => {
    const home = await tempDir(), worktree = await tempDir(), cli = await tempDir(), login = join(cli, 'auth.json'), skill = join(cli, 'skills', 'a', 'SKILL.md');
    mkdirSync(join(skill, '..'), { recursive: true });
    writeFileSync(login, 'planted-login');
    writeFileSync(skill, 'a-skill');
    vi.stubEnv('CODEX_HOME', cli);
    try {
      const jail = jailFor({ backend: hostBackend(), worktree, home, writable: [], net: 'none', denied: [], guarded: [], vendor: [], shared: await agentReads(home) });
      const read = (path: string): string => { const w = jail.wrap('/bin/cat', [path]); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8' }).stdout; };
      expect([read(login), read(skill)]).toEqual(['', 'a-skill']);
      expect([jail.rules.reads(login), jail.rules.reads(skill), jail.rules.writes(skill)]).toEqual([false, true, false]);
    } finally { vi.unstubAllEnvs(); }
  });

  // Laid out as an installer lays a CLI out in its own folder: the PATH's link names `current`, itself a link.
  onHost('keeps a program installed in it running, with the files beside it, and the login closed', async () => {
    const home = await tempDir(), worktree = await tempDir(), cli = realpathSync(await tempDir()), bin = await tempDir(), pack = join(cli, 'packages', 'releases', '1');
    mkdirSync(join(pack, 'bin'), { recursive: true });
    writeFileSync(join(pack, 'words'), 'it runs');
    writeFileSync(join(pack, 'agent-package.json'), '{}');
    writeFileSync(join(pack, 'bin', 'agent'), '#!/bin/sh\n/bin/cat "${0%/*}/../words"\n', { mode: 0o755 });
    writeFileSync(join(cli, 'auth.json'), 'planted-login');
    symlinkSync(pack, join(cli, 'packages', 'current'));
    symlinkSync(join(cli, 'packages', 'current', 'bin', 'agent'), join(bin, 'agent'));
    // Straight in the folder: it runs, and the login beside it stays closed.
    writeFileSync(join(cli, 'loose'), '#!/bin/sh\necho alone\n', { mode: 0o755 });
    symlinkSync(join(cli, 'loose'), join(bin, 'loose'));
    vi.stubEnv('CODEX_HOME', cli);
    vi.stubEnv('PATH', [bin, process.env['PATH'] ?? ''].join(delimiter));
    try {
      await seePrograms(home);
      const spec: JailSpec = { backend: hostBackend(), worktree, home, writable: [], net: 'none', denied: [], guarded: [], vendor: [] }, jail = jailFor(spec);
      const run = (file: string, args: readonly string[] = []): string => { const w = jail.wrap(file, args); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8' }).stdout; };
      expect([run(join(cli, 'packages', 'current', 'bin', 'agent')), run(join(bin, 'loose')), run('/bin/cat', [join(cli, 'auth.json')])]).toEqual(['it runs', 'alone\n', '']);
      expect([jail.rules.reads(join(pack, 'words')), jail.rules.writes(join(pack, 'words')), jail.rules.reads(join(cli, 'auth.json'))]).toEqual([true, false, false]);
      const mounts = bwrapArgs({ ...withPrograms(spec), backend: 'bwrap' }).join(' '), hidden = mounts.indexOf(`--tmpfs ${cli} `);
      expect(hidden).toBeGreaterThan(-1);
      // A room's holder is another process: it is handed what was found.
      expect(keeperOpen.shape.jail.parse(jailSpecOf(jail)).programs).toEqual(withPrograms(spec).programs);
      for (const at of [pack, join(cli, 'packages', 'current')]) expect(mounts.indexOf(`--ro-bind ${pack} ${at} `), at).toBeGreaterThan(hidden);
    } finally { vi.unstubAllEnvs(); }
  });

  // A folder of the CLI's own data holds what was said in it, under names that say nothing.
  it('opens a program alone where no manifest makes its folder a package, and nothing for what is no program', async () => {
    const home = await tempDir(), cli = realpathSync(await tempDir()), bin = await tempDir(), said = join(cli, 'projects', 'a');
    mkdirSync(join(said, 'bin'), { recursive: true });
    writeFileSync(join(said, 'talk.jsonl'), 'private');
    writeFileSync(join(said, 'bin', 'tool'), '#!/bin/sh\n', { mode: 0o755 });
    symlinkSync(join(said, 'bin', 'tool'), join(bin, 'tool'));
    symlinkSync(join(said, 'talk.jsonl'), join(bin, 'talk'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', cli);
    vi.stubEnv('PATH', bin);
    try {
      await seePrograms(home);
      const jail = jailFor({ backend: 'seatbelt', worktree: await tempDir(), home, writable: [], net: 'none', denied: [], guarded: [], vendor: [] });
      expect(jailSpecOf(jail)?.programs).toEqual([{ real: join(said, 'bin', 'tool'), named: join(said, 'bin', 'tool') }]);
      expect([join(said, 'bin', 'tool'), join(said, 'talk.jsonl'), join(said, 'bin', 'other')].map(jail.rules.reads)).toEqual([true, false, false]);
    } finally { vi.unstubAllEnvs(); }
  });

  it('changes nothing where the variable names the usual folder', async () => {
    const home = realpathSync(await tempDir()), bin = await tempDir(), tool = join(home, '.claude', 'packages', '1', 'bin', 'tool');
    mkdirSync(join(tool, '..'), { recursive: true });
    writeFileSync(tool, '', { mode: 0o755 });
    symlinkSync(tool, join(bin, 'tool'));
    symlinkSync(join(home, '.claude'), join(home, 'again'));
    vi.stubEnv('PATH', bin);
    const spec: JailSpec = { backend: 'seatbelt', worktree: join(home, 'work'), home, writable: [], net: 'none', denied: [], guarded: [], vendor: [] };
    try {
      const before = seatbeltProfile(spec);
      for (const [name, value] of [['CLAUDE_CONFIG_DIR', join(home, '.claude')], ['XDG_DATA_HOME', join(home, '.local', 'share')], ['CLAUDE_CONFIG_DIR', join(home, 'again')]] as const) {
        vi.stubEnv(name, value);
        await seePrograms(home);
        expect(withPrograms(spec), value).toEqual(spec);
        if (value !== join(home, 'again')) expect(seatbeltProfile(withPrograms(spec)), value).toBe(before);
      }
    } finally { vi.unstubAllEnvs(); }
  });
});
