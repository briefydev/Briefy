// A skill's folder can change while a home is laid out from it: what lands at a name the CLI opens is decided in the
// home, which Briefy alone writes, never by a reading of the folder that can be out of date a moment later.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { laySkills } from './skill-links.js';
import { tempDir } from './fixture.js';

/** Paths whose entry is being rewritten: the disk lists it, and finds nothing there a moment later. */
const rewriting = new Set<string>();

vi.mock('node:fs/promises', async (real) => {
  const { lstat, ...rest } = await real<typeof import('node:fs/promises')>();
  return {
    ...rest,
    lstat: (path: string) => (rewriting.has(path) ? Promise.reject(Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })) : lstat(path)),
  };
});

describe('a skill laid out in a home while its folder changes', () => {
  it('links nothing at a name the CLI switches on, though the folder could not say what that entry was', async () => {
    const root = realpathSync(await tempDir()), to = join(await tempDir(), 'skills'), skill = join(root, 'tools');
    mkdirSync(join(skill, '.claude-plugin'), { recursive: true });
    writeFileSync(join(skill, '.claude-plugin', 'plugin.json'), '{"name":"tools"}');
    writeFileSync(join(skill, 'SKILL.md'), '# tools');
    writeFileSync(join(skill, 'run.sh'), 'echo ran');
    rewriting.add(join(skill, '.claude-plugin'));
    try {
      expect(await laySkills(root, to, { reads: () => true, unlinked: ['.claude-plugin'] })).toEqual([]);
    } finally { rewriting.clear(); }
    expect([existsSync(join(to, 'tools', '.claude-plugin')), lstatSync(join(to, 'tools', 'SKILL.md')).isFile(), readFileSync(join(to, 'tools', 'SKILL.md'), 'utf8'), lstatSync(join(to, 'tools', 'run.sh')).isSymbolicLink()])
      .toEqual([false, true, '# tools', true]);
  });
});
