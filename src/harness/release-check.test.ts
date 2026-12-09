// `scripts/release-check.sh`, the release workflow's first step (2026-11-16): a tag pushed before the release key was
// committed built binaries that trust no update, and a tag that is not the manifest's version published a version npm
// never lets be replaced. Run for real on a copy of this tree's own manifest, key file and scripts, the key written
// by `scripts/release-key.sh` itself, so the check reads what that script writes and nothing it imagines. And that
// script's `--backup` (2026-11-27): a second key's public half, from its `.pub` file alone, beside the release key.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { committed, keyedTree, keyScript, keysIn, pubFile, releaseKey, unkeyedTree } from './release-fixture.js';

const TREE = join(import.meta.dirname, '..', '..');
/** The version this tree's manifest says, and so the one tag a release of it may have. */
const VERSION = (/^ {2}"version": "([^"]+)"/mu.exec(readFileSync(join(TREE, 'package.json'), 'utf8')) ?? [])[1] ?? '';

const checked = (dir: string, tag: string) => {
  const r = spawnSync('sh', [join(dir, 'scripts', 'release-check.sh'), tag], { encoding: 'utf8' });
  return { code: r.status, said: `${r.stdout}${r.stderr}` };
};

describe('a tag checked before a release is built (scripts/release-check.sh)', () => {
  // It runs the script and the key tool: a program test, so the host's (AGENTS.md, `test-policy.test.ts`).
  onHost('builds a tag that is the manifest version once the release key is committed', async () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/u);
    const r = checked(await keyedTree(await releaseKey()), `v${VERSION}`);
    expect(r).toEqual({ code: 0, said: `release v${VERSION}: package.json says ${VERSION}, and the release key is committed\n` });
  });

  onHost('stops a tree with no release key, saying how to commit one', async () => {
    const r = checked(await unkeyedTree(), `v${VERSION}`);
    expect(r.code, r.said).toBe(1);
    expect(r.said).toContain(`release v${VERSION} stopped before anything was built: src/core/release-sig.ts carries no release key`);
    expect(r.said).toContain('scripts/release-key.sh');
  });

  onHost('stops a tag that is not the manifest version, key or no key', async () => {
    const dir = await keyedTree(await releaseKey());
    for (const tag of [`v${VERSION}.1`, VERSION, 'v0.0.0-wrong']) {
      const r = checked(dir, tag);
      expect(r.code, tag).toBe(1);
      expect(r.said, tag).toContain(`release ${tag} stopped before anything was built: the tag must be v${VERSION}`);
    }
  });

  onHost('stops a tree whose install script does not carry the keys its binaries would', async () => {
    const dir = await keyedTree(await releaseKey(), await releaseKey());
    const script = join(dir, 'scripts', 'install.sh');
    writeFileSync(script, readFileSync(script, 'utf8').replace(/^BACKUP_KEY='.*'$/mu, "BACKUP_KEY=''"));
    const r = checked(dir, `v${VERSION}`);
    expect(r.code, r.said).toBe(1);
    expect(r.said).toContain(`release v${VERSION} stopped before anything was built: scripts/install.sh does not carry the keys src/core/release-sig.ts does`);
  });
});

describe('a backup key beside the release key (scripts/release-key.sh --backup)', () => {
  /** A tree that carries a release key, and a second key made elsewhere to add as its backup. */
  const withBackup = async (): Promise<{ readonly key: Awaited<ReturnType<typeof releaseKey>>; readonly backup: Awaited<ReturnType<typeof releaseKey>>; readonly dir: string }> => {
    const [key, backup] = [await releaseKey(), await releaseKey()];
    return { key, backup, dir: await keyedTree(key) };
  };

  onHost('writes its public half into both places from the .pub file alone, and the tag builds with it', async () => {
    const { key, backup, dir } = await withBackup();
    expect(keysIn(dir)).toEqual({ binary: [committed(key)], install: [committed(key)] });
    const added = await keyScript(dir, ['--backup', await pubFile(`${backup.pub}\n`)]);
    expect([added.code, added.said]).toEqual([0, `backup key ${committed(backup)} written into src/core/release-sig.ts and scripts/install.sh — commit both\n`]);
    // No key was made and none looked for: the home it ran in, where a release key would be made, is still empty.
    expect(readdirSync(added.home)).toEqual([]);
    const both = [committed(key), committed(backup)];
    expect(keysIn(dir)).toEqual({ binary: both, install: both });
    expect(checked(dir, `v${VERSION}`)).toEqual({ code: 0, said: `release v${VERSION}: package.json says ${VERSION}, and the release key is committed, with its backup\n` });
  });

  onHost('writes nothing from what is not one ssh-ed25519 public key line in a .pub file', async () => {
    const { key, backup, dir } = await withBackup();
    const before = keysIn(dir);
    const line = `${backup.pub}\n`;
    const NOT_ONE = 'is not one ssh-ed25519 public key line';
    const refused: readonly (readonly [string, string])[] = [
      // The private half: by its own name it is never opened, and under a `.pub` name it is no public key line.
      [backup.file, 'is not a .pub file'],
      [await pubFile(readFileSync(backup.file, 'utf8')), NOT_ONE],
      [await pubFile(`${line}${line}`), NOT_ONE],
      [await pubFile(line.replace('ssh-ed25519', 'ssh-rsa')), NOT_ONE],
      [await pubFile(`${committed(backup).slice(0, -4)}\n`), NOT_ONE],
      [await pubFile(''), NOT_ONE],
      [await pubFile(`${key.pub}\n`), 'is the release key itself'],
      [join(dir, 'none.pub'), 'no file at'],
    ];
    for (const [file, why] of refused) {
      const r = await keyScript(dir, ['--backup', file]);
      expect([r.code, r.said], file).toEqual([1, expect.stringContaining(why)]);
      expect(r.said, file).toContain('no backup key written');
    }
    expect((await keyScript(dir, ['--backup'])).code).toBe(2);
    expect(keysIn(dir)).toEqual(before);
  });
});
