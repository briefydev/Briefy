// The skills a Codex room leaves off (task row 36): those whose allowed commands the room cannot run — Superset's
// `superset-browser` on a machine with no `superset` — read from yours and the repo's, as Codex reads them.
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { codexShares, commandsOf, handSkills, skillsOff, unrunnable } from './codex-skills.js';
import { roomArgs } from './codex-room.js';
import { tempDir } from './fixture.js';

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
/** A home of yours, your Codex home in it whatever this machine's `CODEX_HOME` says. */
const own = async (): Promise<{ readonly from: string; readonly codex: string; readonly agents: string }> => {
  const from = realpathSync(await tempDir());
  vi.stubEnv('CODEX_HOME', join(from, '.codex'));
  onTestFinished(() => { vi.unstubAllEnvs(); });
  return { from, codex: join(from, '.codex', 'skills'), agents: join(from, '.agents', 'skills') };
};

describe('the packs a Codex worker is handed', () => {
  it('are links of Briefy’s own in its home’s skills, a pack no longer handed taken away and yours left', async () => {
    const [home, packs, { from }] = [await tempDir(), await tempDir(), await own()];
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
    const home = await tempDir(), { from, codex, agents } = await own();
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
    const { from, codex, agents } = await own();
    write(codex, 'deploy', skill('description: yours'));
    write(agents, 'linear', skill('description: an installer’s'));
    writeFileSync(join(agents, 'linear', '.env'), 'LINEAR_API_KEY=k');
    expect(await codexShares(from)).toEqual([join(codex, 'deploy')]);
  });
});
