import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownCodex } from './codex-home-fixture.js';
import { tempDir, until } from './fixture.js';
import { packsOf, repoPacks } from './packs.js';
import { handSkills } from './codex-skills.js';
import { skillsSaid } from './native-skills.js';

/** A shipped-packs folder holding one pack, `video`, with one skill, and one folder that is no pack: it has no
 *  `pack.json`. `to` is where packs are laid out. */
const shipped = async () => {
  const [from, to] = [await tempDir(), await tempDir()];
  await mkdir(join(from, 'video', 'skills', 'make-film'), { recursive: true });
  await writeFile(join(from, 'video', 'pack.json'), JSON.stringify({ version: '1.2.3', description: 'Films.' }));
  await writeFile(join(from, 'video', 'skills', 'make-film', 'SKILL.md'), '---\nname: make-film\n---\n');
  await mkdir(join(from, 'notes'));
  return { from, to };
};

describe('a repo names the packs its work needs', () => {
  it('lays a shipped pack out as its CLI reads a plugin, and says the names that are not one', async () => {
    const places = await shipped();
    expect(await packsOf(['video', 'sheet', 'video', 'notes'], places)).toEqual({ dirs: [join(places.to, 'video')], unknown: ['sheet', 'notes'] });
    expect(await readFile(join(places.to, 'video', 'skills', 'make-film', 'SKILL.md'), 'utf8')).toBe('---\nname: make-film\n---\n');
    expect(JSON.parse(await readFile(join(places.to, 'video', '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({ name: 'briefy-video', version: '1.2.3', description: 'Films.', author: { name: 'Briefy' } });
    expect(await packsOf([], places)).toEqual({ dirs: [], unknown: [] });
  });

  it('never lets a declared name leave the packs folder', async () => {
    const places = await shipped();
    await mkdir(join(places.from, '..', 'elsewhere'), { recursive: true });
    await writeFile(join(places.from, '..', 'elsewhere', 'pack.json'), JSON.stringify({ version: '1', description: 'x' }));
    expect(await packsOf(['../elsewhere', '/etc', 'Video', 'vid eo'], places)).toEqual({ dirs: [], unknown: ['../elsewhere', '/etc', 'Video', 'vid eo'] });
  });

  // The owner, 2026-11-29: "always think as a new user". A person making a Reel in a folder of clips writes no
  // `.briefy.json`, and their workers were handed no video know-how.
  it('hands every pack Briefy ships to a repo that names none, and none to one that names an empty list', async () => {
    const places = await shipped();
    await mkdir(join(places.from, 'sheet', 'skills', 'build-workbook'), { recursive: true });
    await writeFile(join(places.from, 'sheet', 'pack.json'), JSON.stringify({ version: '1', description: 'Workbooks.' }));
    await mkdir(join(places.from, 'notes'), { recursive: true });
    const unnamed = await repoPacks('/repo', () => Promise.resolve(undefined), places);
    // Every folder with a pack.json, in name order; the folder with none is no pack.
    expect(unnamed()).toEqual([join(places.to, 'sheet'), join(places.to, 'video')]);
    const off = await repoPacks('/repo', () => Promise.resolve([]), places);
    expect(off()).toEqual([]);
  });

  it('hands a spawn what the last read found, and starts the next read with it', async () => {
    const places = await shipped();
    let declared: readonly string[] = [];
    const dirs = await repoPacks('/repo', () => Promise.resolve(declared), places);
    expect(dirs()).toEqual([]);
    declared = ['video'];
    // This spawn still has the old read; it started the one the next spawn is handed.
    expect(dirs()).toEqual([]);
    expect(await until(() => dirs().length === 1, 2000)).toBe(true);
    expect(dirs()).toEqual([join(places.to, 'video')]);
  });
});

describe('the packs Briefy ships', () => {
  it.each([
    ['video', ['start-film', 'make-film', 'cut-footage', 'record-demo', 'make-reel']],
    ['excel', ['build-workbook']],
    ['presentations', ['build-deck']],
  ])('ships `%s`, each of its skills saying when to use it and when not to', async (pack, skills) => {
    const to = await tempDir();
    expect(await packsOf([pack], { to })).toEqual({ dirs: [join(to, pack)], unknown: [] });
    expect(JSON.parse(await readFile(join(to, pack, '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({ name: `briefy-${pack}` });
    for (const name of skills) {
      const skill = await readFile(join(to, pack, 'skills', name, 'SKILL.md'), 'utf8');
      expect(skill.startsWith(`---\nname: ${name}\ndescription: Use when `), name).toBe(true);
      expect(skill, name).toContain('## When not to use this');
    }
  });

  // Codex takes no plugin folder: each pack's skills are linked into its worker's home, where it reads yours.
  it('reaches a Codex worker’s home too, every shipped skill under its pack’s link', async () => {
    const [to, home] = [await tempDir(), await tempDir()];
    const every = await repoPacks('/repo', () => Promise.resolve(undefined), { to });
    vi.stubEnv('CODEX_HOME', join(home, '.codex'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    await handSkills(home, every(), { reads: () => true, from: home });
    const linked = await readdir(join(home, 'skills'));
    expect(linked.sort()).toEqual(['briefy-excel', 'briefy-presentations', 'briefy-video']);
    for (const link of linked) expect((await readdir(join(home, 'skills', link))).sort()).toEqual((await readdir(join(to, link.slice('briefy-'.length), 'skills'))).sort());
  });

  it('tells a worker on the shared Codex server of every shipped skill: its name, when to use it, and its file', async () => {
    const to = await tempDir(), { from } = await ownCodex(), every = await repoPacks('/repo', () => Promise.resolve(undefined), { to });
    const lines = (await skillsSaid(every(), { reads: () => true, from })).split('\n').filter((line) => line.startsWith('- '));
    expect(lines).toHaveLength(7);
    expect(lines.every((line) => /^- [a-z-]+: Use when .+ \(file: .+\/SKILL\.md\)$/u.test(line)), lines.join('\n')).toBe(true);
    expect(lines).toContainEqual(expect.stringContaining(`(file: ${join(to, 'excel', 'skills', 'build-workbook', 'SKILL.md')})`));
    expect(await skillsSaid([], { reads: () => true, from })).toBe('');
  });

  // The demo skill pins the browser driver to the version Briefy itself carries: a project then needs no other build.
  it('pins the demo recorder and the deck build to Briefy’s own browser driver', async () => {
    const own = z.object({ dependencies: z.record(z.string(), z.string()) }).parse(JSON.parse(await readFile(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')));
    for (const at of ['video/skills/record-demo', 'presentations/skills/build-deck']) {
      const skill = await readFile(fileURLToPath(new URL(`../../packs/${at}/SKILL.md`, import.meta.url)), 'utf8');
      expect(skill, at).toContain(`"playwright": "${own.dependencies['playwright-core'] ?? ''}"`);
    }
  });
});
