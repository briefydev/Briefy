import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { INSTALL_LINE, installedAs, otherCopy, runningCopy, runningFrom, upgradeWith } from './install.js';
import { installed } from './release-fixture.js';

/** A directory that looks like a Briefy checkout to anything that walks up from inside it. */
const checkout = async (): Promise<string> => {
  const dir = await tempDir();
  await mkdir(join(dir, 'src', 'harness'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'briefy', version: '0.1.0' }));
  return dir;
};

describe('which copy is running', () => {
  it('names the mismatch when you stand in one checkout and run another, and stays quiet otherwise', async () => {
    const other = await checkout();
    const said = otherCopy(join(other, 'src', 'harness'));
    expect(said).toContain(other);
    expect(said).toContain(runningFrom());
    expect(said).toContain('npm run link');

    // Standing in the copy that is running, or in a repo that is not Briefy at all, is not worth a word.
    expect(otherCopy(runningFrom())).toBeNull();
    expect(otherCopy(await tempDir())).toBeNull();
    // An installed copy is no checkout to switch: working on Briefy with it is the ordinary way.
    expect(otherCopy(join(other, 'src', 'harness'), { ...runningCopy(), compiled: true, from: await tempDir() })).toBeNull();
  });
});

describe('how this copy came here, and how it is upgraded', () => {
  // Security pass, 2026-09-25: the update line and the doctor said `brew upgrade briefy`, and there is no formula.
  // 2026-11-16: an npm install was told the one-line install, which lays a second copy beside npm's.
  it('tells each copy the way it came: npm its own line, the one-line install `briefy update`, a binary alone the install line, a checkout a pull', async () => {
    const layout = await installed('1.0.0');
    const onPath = await tempDir();
    const alone = { compiled: true, execPath: join(onPath, 'briefy'), from: onPath, layout };
    /** An npm install's binary as it runs: where it stands, and the folder it runs from beside it. */
    const npmAt = (binary: string) => ({ ...alone, execPath: join(onPath, 'lib', 'node_modules', '@briefydev', binary), from: join(onPath, 'lib', 'node_modules', '@briefydev', binary, '..') });
    const copies = [
      // Renamed over the launcher (`bin/install.js`), and the platform package's own where the launcher stays.
      npmAt(join('briefy', 'bin', 'briefy.js')),
      npmAt(join('linux-x64', 'bin', 'briefy')),
      { ...alone, execPath: join(layout.versions, '1.0.0', 'briefy') },
      alone,
    ];
    const npm = 'npm install -g @briefydev/briefy@latest';
    expect(copies.map((c) => [installedAs(c), upgradeWith(c)])).toEqual([['npm', npm], ['npm', npm], ['line', 'briefy update'], ['alone', INSTALL_LINE]]);
    expect(INSTALL_LINE).toBe('curl -fsSL https://briefy.sh/install.sh | sh');
    // The guide's install part and the script's own header spell the same line.
    for (const file of [join('docs', 'guide.md'), join('scripts', 'install.sh')]) expect(readFileSync(join(runningFrom(), file), 'utf8')).toContain(INSTALL_LINE);
    const dir = await checkout();
    expect(upgradeWith({ ...alone, compiled: false, from: dir })).toBe(`git pull && npm install && npm run build:extension in ${dir}`);
    expect(upgradeWith({ ...alone, from: dir })).toBe(`git pull && npm install && npm run build:binary in ${dir}`);
    expect([installedAs(), upgradeWith()]).toEqual(['checkout', `git pull && npm install && npm run build:extension in ${runningFrom()}`]);
  });
});
