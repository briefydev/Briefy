// The skills a Codex room leaves off (task row 36): those whose allowed commands the room cannot run — Superset's
// `superset-browser` on a machine with no `superset` — read from yours and the repo's, as Codex reads them.
import { mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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

describe('the packs a Codex worker is handed', () => {
  it('are links of Briefy’s own in its home’s skills, a pack no longer handed taken away and yours left', async () => {
    const [home, packs] = [await tempDir(), await tempDir()];
    write(join(home, 'skills'), 'mine', skill('description: yours'));
    symlinkSync(join(packs, 'old', 'skills'), join(home, 'skills', 'briefy-old'));
    await handSkills(home, [join(packs, 'video'), join(packs, 'excel')], join(packs, 'none of yours'));
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['briefy-excel', 'briefy-video', 'mine']);
    expect(readlinkSync(join(home, 'skills', 'briefy-video'))).toBe(join(packs, 'video', 'skills'));
    await handSkills(home, [], join(packs, 'none of yours'));
    expect(readdirSync(join(home, 'skills'))).toEqual(['mine']);
  });
});

describe('your own Codex skills, in a worker', () => {
  it('are read where they live: a link to your Codex home’s skills, which its jail reads, gone once you keep none', async () => {
    const [home, own] = [await tempDir(), await tempDir()];
    const yours = join(own, '.codex', 'skills');
    write(yours, 'deploy', skill('description: yours'));
    await handSkills(home, [], yours);
    expect(readlinkSync(join(home, 'skills', 'briefy-yours'))).toBe(yours);
    expect(readdirSync(join(home, 'skills', 'briefy-yours'))).toEqual(['deploy']);
    rmSync(yours, { recursive: true });
    await handSkills(home, [], yours);
    expect(readdirSync(join(home, 'skills'))).toEqual([]);
    expect(codexShares(own)).toEqual([process.env['CODEX_HOME'] === undefined ? yours : join(process.env['CODEX_HOME'], 'skills'), join(own, '.agents', 'skills')]);
  });
});
