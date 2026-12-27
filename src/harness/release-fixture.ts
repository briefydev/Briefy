// A release on disk, signed as a maintainer signs one (`scripts/publish-latest.sh`): a key of the test's own made with
// `ssh-keygen`, a `latest.json` in that script's shape — one platform to a line — and this machine's binary beside
// it under a relative url. What `self-update.test.ts` and E106 (`scripts/install.sh`) read through `BRIEFY_RELEASE`.
// And an install the one-line install laid out, which such a release updates. And a copy of this tree's release
// scripts and of the two files that carry the keys, for `scripts/release-key.sh` to write a test's keys into.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_NAMESPACE } from '../core/release-sig.js';
import { layoutOf, type Layout } from '../core/versions.js';
import { gzipSync } from 'node:zlib';
import { tempDir } from '../workers/fixture.js';
import { platformName } from '../clients/self-update.js';

export type ReleaseKey = { readonly file: string; readonly pub: string };

/** An install laid out as `scripts/install.sh` lays one out, in a home of its own: `version` in its folder, the
 *  link on it. */
export const installed = async (version: string): Promise<Layout> => {
  const home = await tempDir();
  const layout = layoutOf({ BRIEFY_DATA_DIR: join(home, 'data'), BRIEFY_BIN_DIR: join(home, 'bin') });
  mkdirSync(join(layout.versions, version), { recursive: true });
  writeFileSync(join(layout.versions, version, 'briefy'), '', { mode: 0o755 });
  mkdirSync(join(layout.link, '..'), { recursive: true });
  symlinkSync(join(layout.versions, version, 'briefy'), layout.link);
  return layout;
};

/** A release key of the test's own: no passphrase, in a folder of its own. */
export const releaseKey = async (): Promise<ReleaseKey> => {
  const file = join(await tempDir(), 'release');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', RELEASE_NAMESPACE, '-f', file]);
  return { file, pub: readFileSync(`${file}.pub`, 'utf8').trim() };
};

/** The words of a `.pub` line that are the key: its type, and the key itself. A comment follows them. */
const KEY_WORDS = 2;
/** A key's public half as `scripts/release-key.sh` writes it into both files: its type and the key, no comment. */
export const committed = (key: ReleaseKey): string => key.pub.split(' ').slice(0, KEY_WORDS).join(' ');

const TREE = join(import.meta.dirname, '..', '..');
/** The two files that carry the keys: the binary's, and the install script. */
const KEY_FILE = join('src', 'core', 'release-sig.ts');
const INSTALL = join('scripts', 'install.sh');

/** A copy of what the release scripts read and write — the manifest, the scripts, the two files that carry the
 *  keys — with no key in either file, as the tree is before a maintainer makes one. */
export const unkeyedTree = async (): Promise<string> => {
  const tree = await tempDir();
  for (const sub of ['scripts', join('src', 'core')]) mkdirSync(join(tree, sub), { recursive: true });
  for (const file of ['package.json', join('scripts', 'release-check.sh'), join('scripts', 'release-key.sh')]) copyFileSync(join(TREE, file), join(tree, file));
  writeFileSync(join(tree, KEY_FILE), readFileSync(join(TREE, KEY_FILE), 'utf8').replace(/^(export const (?:RELEASE|BACKUP)_KEY) = '.*';$/gmu, "$1 = '';"));
  writeFileSync(join(tree, INSTALL), readFileSync(join(TREE, INSTALL), 'utf8').replace(/^((?:BACKUP_)?KEY)='.*'$/gmu, "$1=''"));
  return tree;
};

/** A file named as a key's public half is, holding `text`: what a test hands `scripts/release-key.sh --backup`. */
export const pubFile = async (text: string): Promise<string> => {
  const file = join(await tempDir(), 'backup.pub');
  writeFileSync(file, text);
  return file;
};

/** `scripts/release-key.sh` run in `tree` with `args`, in a home of the run's own — returned, so a test sees what the
 *  run left there. The key it reads, or makes where there is none, is `signing`'s, or one in that home. */
export const keyScript = async (tree: string, args: readonly string[], signing?: ReleaseKey): Promise<{ readonly code: number | null; readonly said: string; readonly home: string }> => {
  const home = await tempDir();
  const ran = spawnSync('sh', [join(tree, 'scripts', 'release-key.sh'), ...args], { env: { ...process.env, HOME: home, BRIEFY_SIGNING_KEY: signing?.file ?? join(home, 'release') }, encoding: 'utf8' });
  return { home, code: ran.status, said: ran.stdout + ran.stderr };
};

/** That copy with `key` written into it by `scripts/release-key.sh`, as a maintainer makes the release key — and, given
 *  one, `backup` beside it by `--backup`: its `.pub` file alone, as it comes from another machine. */
export const keyedTree = async (key: ReleaseKey, backup?: ReleaseKey): Promise<string> => {
  const tree = await unkeyedTree();
  const runs = [await keyScript(tree, [], key), ...(backup === undefined ? [] : [await keyScript(tree, ['--backup', await pubFile(`${backup.pub}\n`)])])];
  const failed = runs.find((r) => r.code !== 0);
  if (failed !== undefined) throw new Error(`scripts/release-key.sh: ${failed.said}`);
  return tree;
};

/** The keys the two files of `tree` carry, the binary's first: each file's release key, then its backup if any. */
export const keysIn = (tree: string): { readonly binary: readonly string[]; readonly install: readonly string[] } => {
  const held = (file: string, line: RegExp): readonly string[] => [...readFileSync(join(tree, file), 'utf8').matchAll(line)].map((m) => m[1] ?? '');
  return { binary: held(KEY_FILE, /^export const (?:RELEASE|BACKUP)_KEY = '(.+)';$/gmu), install: held(INSTALL, /^(?:BACKUP_)?KEY='(.+)'$/gmu) };
};

/** `file` signed with `key`, as `publish-latest.sh` signs `latest.json`: `<file>.sig` beside it. */
export const signFile = (key: ReleaseKey, file: string): void => {
  rmSync(`${file}.sig`, { force: true });
  execFileSync('ssh-keygen', ['-Y', 'sign', '-q', '-f', key.file, '-n', RELEASE_NAMESPACE, file]);
};

export const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A folder holding `latest.json` (signed by `key`) for `version`, and `binary` as this platform's file; `sha256`
 *  is the one the release says, the binary's own unless a test says otherwise. `gzipped`: the same binary gzipped beside
 *  it, and said so, as a release says it since 2026-12-16. `first`: a folder the files are said to be in, with the release's own as the backup. Its `file://` url is the release. */
export const releaseOf = async (o: { readonly version: string; readonly binary: string; readonly key: ReleaseKey; readonly sha256?: string; readonly gzipped?: true; readonly first?: string }): Promise<{ readonly dir: string; readonly url: string }> => {
  const dir = await tempDir();
  const name = `briefy-${platformName()}`;
  copyFileSync(o.binary, join(dir, name));
  if (o.gzipped) writeFileSync(join(dir, `${name}.gz`), gzipSync(readFileSync(o.binary)));
  const gz = o.gzipped ? `, "gz": "${o.first === undefined ? '' : `${o.first}/`}${name}.gz", "gzSha256": "${sha256Of(join(dir, `${name}.gz`))}"` : '';
  const at = o.first === undefined ? name : `${o.first}/${name}`;
  const backup = o.first === undefined ? '' : `, "backup": "file://${dir}/${name}"`;
  const line = `    "${platformName()}": { "url": "${at}", "sha256": "${o.sha256 ?? sha256Of(o.binary)}"${gz}${backup} }`;
  writeFileSync(join(dir, 'latest.json'), `{\n  "version": "${o.version}",\n  "files": {\n${line}\n  }\n}\n`);
  signFile(o.key, join(dir, 'latest.json'));
  return { dir, url: `file://${dir}` };
};

/** A stand-in binary that says `version` to `--version`, as a release's own does. */
export const sayingVersion = async (version: string): Promise<string> => {
  const file = join(await tempDir(), 'briefy');
  writeFileSync(file, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return file;
};
