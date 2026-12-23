// The skills a Codex room leaves off (task row 36): those whose allowed commands the room cannot run — Superset's
// `superset-browser` on a machine with no `superset` — read from yours and the repo's, as Codex reads them.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexNativeAdapterFor } from './codex-native.js';
import { codexShares, commandsOf, handSkills, skillsOff, unrunnable } from './codex-skills.js';
import { skillsSaid } from './native-skills.js';
import { roomArgs } from './codex-room.js';
import { ownCodex } from './codex-home-fixture.js';
import { tempDir } from './fixture.js';
import { attempt } from '../core/result.js';
import { jailFor } from './jail.js';
import { detectJailBackend } from './jail-backend.js';
import { onHost } from './jail-fixture.js';

const skill = (allowed: string): string => `---\nname: s\ndescription: d\n${allowed}\n---\n<!-- body -->\n`;

const write = (root: string, name: string, text: string): string => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), text);
  return join(root, name, 'SKILL.md');
};

describe('a skill’s allowed commands', () => {
  it('are the first word of each Bash rule, a path or a variable left to the shell', () => {
    expect(commandsOf(skill('allowed-tools: Bash(superset:*) Bash(curl:*)'))).toEqual(['superset', 'curl']);
    expect(commandsOf(skill('allowed-tools: Bash(superset pages publish:*) Bash(cua-driver:*)'))).toEqual(['superset', 'cua-driver']);
    expect(commandsOf(skill('allowed-tools: Bash(bash ${CLAUDE_SKILL_DIR}/scripts/audit.sh *) Bash(${X}/run)'))).toEqual(['bash']);
    expect(commandsOf(skill('allowed-tools:\n  - Bash(gh:*)\n  - Read'))).toEqual(['gh']);
    expect(commandsOf(skill('argument-hint: Bash(not:*)'))).toEqual([]);
    expect(commandsOf('no front matter Bash(x:*)')).toEqual([]);
  });
});

describe('the skills a room leaves off', () => {
  it('are yours and the repo’s whose commands are not all on the PATH', async () => {
    const [home, cwd] = [await tempDir(), await tempDir()];
    const browser = write(join(home, '.agents', 'skills'), 'superset-browser', skill('allowed-tools: Bash(superset:*) Bash(curl:*)'));
    write(join(home, '.agents', 'skills'), 'superset-contribute', skill('allowed-tools: Bash(gh:*) Bash(git:*)'));
    write(join(home, '.agents', 'skills'), 'plain', skill('description: none'));
    const repo = write(join(cwd, '.codex', 'skills'), 'driver', skill('allowed-tools: Bash(peekaboo:*)'));
    const here = new Set(['curl', 'gh', 'git']);
    expect(unrunnable(cwd, home, (c) => here.has(c))).toEqual([browser, repo]);
  });

  it('go on the room’s command line as one -c, and nothing when none is', () => {
    expect(skillsOff([])).toEqual([]);
    expect(skillsOff(['/h/a/SKILL.md', '/r/b/SKILL.md'])).toEqual(['-c', 'skills.config=[{path = "/h/a/SKILL.md", enabled = false}, {path = "/r/b/SKILL.md", enabled = false}]']);
    const args = roomArgs({ projects: {}, trust: {}, version: '0.157.1', session: '', resume: false, approval: null, off: ['/h/a/SKILL.md'] });
    expect(args).toContain('skills.config=[{path = "/h/a/SKILL.md", enabled = false}]');
  });
});

const READS = (): boolean => true;

describe('the packs a Codex worker is handed', () => {
  it('are links of Briefy’s own in its home’s skills, a pack no longer handed taken away and yours left', async () => {
    const [home, packs, { from }] = [await tempDir(), await tempDir(), await ownCodex()];
    write(join(home, 'skills'), 'mine', skill('description: yours'));
    symlinkSync(join(packs, 'old', 'skills'), join(home, 'skills', 'briefy-old'));
    await handSkills(home, [join(packs, 'video'), join(packs, 'excel')], { reads: READS, from });
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['briefy-excel', 'briefy-video', 'mine']);
    expect(readlinkSync(join(home, 'skills', 'briefy-video'))).toBe(join(packs, 'video', 'skills'));
    await handSkills(home, [], { reads: READS, from });
    expect(readdirSync(join(home, 'skills'))).toEqual(['mine']);
  });
});

describe('your own skills, in a Codex worker', () => {
  it('are laid out where they live: your Codex home’s and your installers’, gone once you keep none', async () => {
    const home = await tempDir(), { from, codex, agents } = await ownCodex();
    write(codex, 'deploy', skill('description: yours'));
    writeFileSync(join(codex, 'deploy', 'run.sh'), 'echo ran');
    write(agents, 'linear', skill('description: an installer’s'));
    await handSkills(home, [], { reads: READS, from });
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['yours-agents', 'yours-codex']);
    expect(readFileSync(join(home, 'skills', 'yours-codex', 'deploy', 'SKILL.md'), 'utf8')).toBe(skill('description: yours'));
    expect(readlinkSync(join(home, 'skills', 'yours-codex', 'deploy', 'run.sh'))).toBe(join(codex, 'deploy', 'run.sh'));
    expect(readdirSync(join(home, 'skills', 'yours-agents'))).toEqual(['linear']);
    rmSync(join(from, '.codex'), { recursive: true });
    await handSkills(home, [], { reads: READS, from });
    expect(readdirSync(join(home, 'skills'))).toEqual(['yours-agents']);
  });

  it('open to its jail each skill’s folder, and not one beside a file named as a key', async () => {
    const { from, codex, agents } = await ownCodex();
    write(codex, 'deploy', skill('description: yours'));
    write(agents, 'linear', skill('description: an installer’s'));
    writeFileSync(join(agents, 'linear', '.env'), 'LINEAR_API_KEY=k');
    expect(await codexShares(from)).toEqual([join(codex, 'deploy')]);
  });

  onHost('reach a worker on the shared server the same way: told of each its jail reads, and no other folder of yours opened', async () => {
    const { from, codex, agents } = await ownCodex(), cwd = await tempDir();
    const deploy = write(codex, 'deploy', skill('description: Use when shipping.')), linear = write(agents, 'linear', skill('description: an installer’s'));
    writeFileSync(join(agents, 'linear', '.env'), 'LINEAR_API_KEY=k');
    const apart = write(join(from, 'notes'), 'private', 'mine alone');
    const yours = await codexNativeAdapterFor(null).shares?.(from) ?? [];
    expect(yours).toEqual(await codexShares(from));
    const backend = detectJailBackend();
    if (!backend.ok) throw new Error(backend.error);
    const jail = jailFor({ backend: backend.value, worktree: cwd, writable: [], net: 'none', home: homedir(), denied: [from], shared: yours, guarded: [], vendor: [] });
    expect((await skillsSaid([], { reads: jail.rules.reads, from })).split('\n').filter((l) => l.startsWith('- '))).toEqual([`- deploy: Use when shipping. (file: ${deploy})`]);
    const opens = (file: string): boolean => { const cat = jail.wrap('/bin/cat', [file]); return attempt(() => execFileSync(cat.file, [...cat.args], { stdio: 'pipe' })).ok; };
    expect([deploy, linear, apart].map(opens)).toEqual([true, false, false]);
  });
});

describe('your Codex plugins, in a worker', () => {
  const plugin = (from: string, id: string, version: string): string => {
    const [name = '', market = ''] = id.split('@'), at = join(from, '.codex', 'plugins', 'cache', market, name, version);
    mkdirSync(join(at, '.codex-plugin'), { recursive: true });
    writeFileSync(join(at, '.codex-plugin', 'plugin.json'), JSON.stringify({ name, version, skills: './skills/' }));
    write(join(at, 'skills'), 'review', skill(`description: ${version}`));
    return at;
  };

  it('come as the skills of each one your config enables, in the version Codex loads, and say what of them stays off', async () => {
    const home = await tempDir(), { from } = await ownCodex();
    for (const version of ['1.9.0', '1.10.0-beta.1', '1.10.0']) plugin(from, 'kit@m', version);
    plugin(from, 'off@m', '1.0.0');
    const newest = plugin(from, 'mine@m', 'local');
    plugin(from, 'mine@m', '9.0.0');
    writeFileSync(join(newest, '.mcp.json'), '{}');
    writeFileSync(join(from, '.codex', 'config.toml'), '[plugins."kit@m"]\nenabled = true\n[plugins."off@m"]\nenabled = false\n[plugins."mine@m"]\nenabled = true\n[plugins."gone@m"]\nenabled = true\n[plugins."..@m"]\nenabled = true\n');
    const said = await handSkills(home, [], { reads: READS, from }), laid = join(home, 'skills', 'yours-plugins');
    expect(readdirSync(laid).sort()).toEqual(['kit@m', 'mine@m']);
    expect(['kit@m', 'mine@m'].map((id) => readFileSync(join(laid, id, 'review', 'SKILL.md'), 'utf8'))).toEqual([skill('description: 1.10.0'), skill('description: local')]);
    expect(said).toEqual([
      'your plugin gone@m left out: it is not installed',
      'your plugin ..@m left out: its name is no folder name',
      'your plugin mine@m loads its skills alone in a Codex worker; its mcpServers load nothing there',
    ]);
    expect(await codexShares(from)).toContain(join(newest, 'skills', 'review'));
    rmSync(join(from, '.codex', 'config.toml'));
    await handSkills(home, [], { reads: READS, from });
    expect(readdirSync(join(home, 'skills'))).toEqual([]);
  });

  it('reads the folders a manifest names as Codex does: a `./` path below the plugin, else its `skills`; and none a link leads out of', async () => {
    const home = await tempDir(), { from } = await ownCodex(), laid = join(home, 'skills', 'yours-plugins');
    const at = plugin(from, 'kit@m', 'local'), says = (skills: unknown): void => { writeFileSync(join(at, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'kit', skills })); };
    // Yours may be a link into your dotfiles.
    const dotfiles = await tempDir();
    writeFileSync(join(dotfiles, 'codex.toml'), '[plugins."kit@m"]\nenabled = true\n');
    symlinkSync(join(dotfiles, 'codex.toml'), join(from, '.codex', 'config.toml'));
    write(join(at, 'other'), 'extra', skill('description: other'));
    for (const skills of ['.', './', '../kit', 'other', './other/../other']) {
      says(skills);
      expect(await handSkills(home, [], { reads: READS, from })).toEqual([]);
      expect(readdirSync(join(laid, 'kit@m'))).toEqual(['review']);
    }
    says(['./other', './skills/']);
    await handSkills(home, [], { reads: READS, from });
    expect(['kit@m', 'kit@m-2'].map((dir) => readdirSync(join(laid, dir)))).toEqual([['extra'], ['review']]);
    const away = join(from, 'away');
    write(away, 'out', skill('description: out'));
    symlinkSync(join(away, 'out'), join(at, 'other', 'out'));
    expect(await handSkills(home, [], { reads: READS, from })).toEqual(['your plugin kit@m’s skill out left out: it links out of the plugin’s folder']);
    expect((await codexShares(from)).filter((path) => path.startsWith(away))).toEqual([]);
  });
});
