// One spelling per place. The owner's `~/Desktop/F_0` and `~/Desktop/f_0` were two repos in the store, two rows
// in the sidebar and two role tables — one directory on APFS (2026-09-15).
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { folderKey, insidePath, pathId, probeStuck, repoKey, sameKey } from './same-path.js';

const darwin = process.platform === 'darwin';
const root = mkdtempSync(join(tmpdir(), 'briefy-same-path-'));
const real = realpathSync.native(root);
const dir = join(real, 'Project');
mkdirSync(dir);

/** The same spelling with the first letter of its last segment in the other case. */
const flipped = (path: string): string => {
  const name = basename(path);
  const first = name.slice(0, 1);
  const other = first === first.toUpperCase() ? first.toLowerCase() : first.toUpperCase();
  return join(dirname(path), other + name.slice(1));
};

describe('repoKey — the spelling a place is stored under', () => {
  it('follows a symlink to the folder it points at', () => {
    const link = join(real, 'link');
    symlinkSync(dir, link);
    expect(repoKey(link)).toBe(repoKey(dir));
  });

  it('drops a trailing slash, and keeps a path that is not on disk as it was spelled', () => {
    expect(repoKey(`${dir}/`)).toBe(repoKey(dir));
    expect(repoKey('/nowhere/at/all')).toBe('/nowhere/at/all');
  });

  it("keeps '' as '': it means no repo, and resolving it would answer the daemon's own cwd", () => {
    expect(repoKey('')).toBe('');
    expect(folderKey('', '')).toBe('');
    expect(folderKey(dir, '')).toBe(repoKey(dir));
    expect(folderKey('/elsewhere', dir)).toBe(repoKey(dir));
  });

  it.runIf(darwin)('answers the casing the disk holds, so two spellings of one folder are one key', () => {
    expect(repoKey(flipped(dir))).toBe(repoKey(dir));
    expect(repoKey('/tmp')).toBe('/tmp');
  });
});

describe('sameKey — whether two spellings name one place', () => {
  it('compares the display prefix and a trailing slash away, with or without the disk', () => {
    expect(pathId('/private/tmp/x/')).toBe(pathId('/tmp/x'));
    expect(sameKey(`${dir}/`, dir)).toBe(true);
    expect(sameKey(dir, join(real, 'Other'))).toBe(false);
  });

  it.runIf(darwin)('folds case only where the disk cannot tell the two apart, or where neither is on disk', () => {
    expect(sameKey(flipped(dir), dir)).toBe(true);
    expect(sameKey('/nowhere/F_0', '/nowhere/f_0')).toBe(true);
  });

  it.runIf(!darwin)('keeps two spellings that differ in case apart on a case-sensitive filesystem', () => {
    expect(sameKey('/nowhere/F_0', '/nowhere/f_0')).toBe(false);
  });

  it('tells a folder inside another from one beside it', () => {
    mkdirSync(join(dir, 'sub'));
    expect(insidePath(join(dir, 'sub'), dir)).toBe(true);
    expect(insidePath(join(real, 'Project-2'), dir)).toBe(false);
    expect(insidePath(dir, dir)).toBe(false);
  });
});

// A synced folder that will not materialise hangs realpath and every git under it on the daemon's one thread,
// and froze the whole boot (a repo under `~/Desktop`, 2026-09-27). The probe finds it and the key steps around it.
describe('a folder that will not answer the filesystem', () => {
  it('probes responsive paths fast and marks none — a folder that exists answers, a gone one errors, neither hangs', async () => {
    const found = await probeStuck([dir, join(real, 'not-a-real-folder')], 1000);
    expect([...found]).toEqual([]);
  });

  it('marks a folder that never answers realpath and then keys it as typed, never resolving it', async () => {
    const link = join(real, 'link-to-project');
    symlinkSync(dir, link);
    // Before it is known stuck, the key follows the symlink to its target on disk.
    expect(repoKey(link)).toBe(pathId(dir));
    // A checker that never resolves for `link` stands in for a synced folder that will not materialise: the probe
    // times out and marks it, so `repoKey` keys it as text — the guard that keeps a hung folder off the boot's thread.
    const found = await probeStuck([link], 20, (at) => (at === link ? new Promise<never>(() => undefined) : Promise.resolve()));
    expect([...found]).toEqual([link]);
    expect(repoKey(link)).toBe(pathId(link));
  });
});
