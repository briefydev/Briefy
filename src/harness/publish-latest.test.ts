// `scripts/publish-latest.sh`, run for real on a release of the test's own: a checkout with its tag, a key made here,
// a stand-in for the hosting CLI that hands back the four checksums the release workflow uploads, and a site to commit
// into. Nothing is fetched and nothing leaves the machine. What it signs is read back as an install reads it
// (`self-update.ts latestRelease`), and it signs nothing the tag's binaries or the site's install script could not
// check: on 2026-11-16, run from a tree whose key was never committed, it put an install script on the site that
// refused every install and said the release goes live.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect } from 'vitest';
import { commitAll, fixtureRepo, gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { committed, releaseKey } from './release-fixture.js';
import { latestRelease } from '../core/latest-release.js';

const ROOT = join(import.meta.dirname, '..', '..');
const VERSION = '9.9.9';
const TAG = `v${VERSION}`;
/** The four the release workflow builds, and the sum the stand-in gives each: its place in the list, 64 digits. */
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
/** One whose gzipped copy the release has not got, as every release before 2026-12-16. */
const UNZIPPED = 'linux-x64';
const sumOf = (file: string): string => `${file.endsWith('.gz') ? 'a' : '0'}${String(PLATFORMS.indexOf(file.replace('.gz', '')) + 1).padStart(63, '0')}`;
const script = (name: string): string => readFileSync(join(ROOT, 'scripts', name), 'utf8');

/** A stand-in for the hosting CLI, alone in a folder for the PATH: `release download … -D <dir>` writes each
 *  platform's `.sha256` there as `sha256sum` writes one — the sum, two spaces, the file's name. */
const hostingCli = async (): Promise<string> => {
  const dir = await tempDir();
  const sums = [...PLATFORMS, ...PLATFORMS.filter((p) => p !== UNZIPPED).map((p) => `${p}.gz`)].map((p) => `echo "${sumOf(p)}  briefy-${p}" > "$out/briefy-${p}.sha256"`);
  writeFileSync(join(dir, 'gh'), ['#!/bin/sh', 'while [ $# -gt 1 ]; do [ "$1" = -D ] && out=$2; shift; done', ...sums, ''].join('\n'), { mode: 0o755 });
  return dir;
};

type Carrier = 'binary' | 'install';
type Release = {
  /** Which carry the public half of the key that signs: the tag's binary, the checkout's install script. */
  readonly carrying: readonly Carrier[];
  /** The tag the checkout has, and the tag the script is asked for. */
  readonly tagged: string;
  readonly asked: string;
  /** How they carry it: as their release key, or as the backup beside another release key (2026-11-27). */
  readonly as: 'release' | 'backup';
};
const WHOLE: Release = { carrying: ['binary', 'install'], tagged: TAG, asked: TAG, as: 'release' };

/** The script run on a checkout that is `release`: how it ended, what it said, and the site it was given. */
const published = async (release: Release, more: NodeJS.ProcessEnv = {}) => {
  const key = await releaseKey();
  const pub = committed(key);
  const carried = (by: Carrier): string => (release.carrying.includes(by) ? pub : '');
  const other = committed(await releaseKey());
  /** A carrier's two lines: the key that signs here as its release key, or as the backup of `other`. */
  const lines = (by: Carrier): { readonly key: string; readonly backup: string } => (release.as === 'release' ? { key: carried(by), backup: '' } : { key: other, backup: carried(by) });
  const repo = await fixtureRepo({
    'package.json': `${JSON.stringify({ name: 'briefy', version: VERSION }, null, 2)}\n`,
    'src/core/release-sig.ts': `export const RELEASE_KEY = '${lines('binary').key}';\nexport const BACKUP_KEY = '${lines('binary').backup}';\n`,
    'scripts/install.sh': script('install.sh').replace(/^KEY='.*'$/mu, `KEY='${lines('install').key}'`).replace(/^BACKUP_KEY='.*'$/mu, `BACKUP_KEY='${lines('install').backup}'`),
    'scripts/publish-latest.sh': script('publish-latest.sh'),
  }, 'a release');
  gitIn(repo, ['tag', release.tagged]);
  const site = await tempRepo();
  const env = { ...process.env, PATH: `${await hostingCli()}${delimiter}${process.env['PATH'] ?? ''}`, BRIEFY_SIGNING_KEY: key.file, ...more };
  const ran = spawnSync('sh', [join(repo, 'scripts', 'publish-latest.sh'), release.asked, site], { env, encoding: 'utf8' });
  return { code: ran.status, said: ran.stderr, site, key, pub };
};

describe('a release made the newest (scripts/publish-latest.sh)', () => {
  // It runs the script, git and the key tool: a program test, so the host's (AGENTS.md, `test-policy.test.ts`).
  onHost('signs what the tag built: an install reads it, one platform to a line, and the site gets the keyed install script', async () => {
    const r = await published(WHOLE);
    expect(r.code, r.said).toBe(0);
    const at = `https://github.com/briefydev/Briefy/releases/download/${TAG}/briefy-`;
    const files = Object.fromEntries(PLATFORMS.map((p) => [p, { url: `${at}${p}`, sha256: sumOf(p), ...(p === UNZIPPED ? {} : { gz: `${at}${p}.gz`, gzSha256: sumOf(`${p}.gz`) }) }]));
    expect(await latestRelease({ base: `file://${r.site}/`, key: r.key.pub })).toEqual({ ok: true, value: { version: VERSION, files } });
    // `scripts/install.sh` reads a platform's url and its sum off the one line that names the platform.
    const lines = readFileSync(join(r.site, 'latest.json'), 'utf8').split('\n');
    expect(PLATFORMS.map((p) => lines.filter((l) => l.includes(`"${p}":`) && l.includes(`/briefy-${p}"`) && l.includes(sumOf(p))).length)).toEqual([1, 1, 1, 1]);
    expect(readFileSync(join(r.site, 'install.sh'), 'utf8')).toContain(`KEY='${r.pub}'`);
    expect(gitIn(r.site, ['log', '-1', '--format=%s'])).toBe(`briefy ${VERSION}`);
    expect(gitIn(r.site, ['status', '--porcelain'])).toBe('');
  });

  onHost('names the downloads\' own address first where the files are there too, and GitHub as the backup', async () => {
    const r = await published(WHOLE, { BRIEFY_DOWNLOADS: 'https://dl.example.com' });
    expect(r.code, r.said).toBe(0);
    const read = await latestRelease({ base: `file://${r.site}/`, key: r.key.pub });
    expect(read.ok ? read.value.files['darwin-arm64'] : read.error).toEqual({
      url: `https://dl.example.com/${TAG}/briefy-darwin-arm64`, sha256: sumOf('darwin-arm64'),
      gz: `https://dl.example.com/${TAG}/briefy-darwin-arm64.gz`, gzSha256: sumOf('darwin-arm64.gz'),
      backup: `https://github.com/briefydev/Briefy/releases/download/${TAG}/briefy-darwin-arm64`,
    });
  });

  onHost('signs with the backup key where the tag\'s binaries and the install script carry it as their backup', async () => {
    const r = await published({ ...WHOLE, as: 'backup' });
    expect(r.code, r.said).toBe(0);
    expect((await latestRelease({ base: `file://${r.site}/`, key: r.key.pub })).ok).toBe(true);
    expect(readFileSync(join(r.site, 'install.sh'), 'utf8')).toContain(`\nBACKUP_KEY='${r.pub}'\n`);
  });

  onHost.each<{ readonly name: string; readonly release: Release; readonly why: string }>([
    { name: 'a tag whose binaries carry no key', release: { ...WHOLE, carrying: ['install'] }, why: `the binaries ${TAG} built do not carry` },
    { name: 'a backup key the tag\'s binaries do not carry', release: { ...WHOLE, as: 'backup', carrying: ['install'] }, why: `the binaries ${TAG} built do not carry` },
    { name: 'an install script without the key', release: { ...WHOLE, carrying: ['binary'] }, why: 'scripts/install.sh in this checkout does not carry' },
    { name: 'a tag built from another version', release: { ...WHOLE, tagged: 'v9.9.8', asked: 'v9.9.8' }, why: `says ${VERSION}, not 9.9.8` },
    { name: 'a tag this checkout has not got', release: { ...WHOLE, asked: 'v1.2.3' }, why: 'no tag v1.2.3' },
    // An installed copy reads a candidate as newer than its final (`update-check.ts newer`), and would stay on it.
    { name: 'a pre-release', release: { ...WHOLE, tagged: `${TAG}-rc.1`, asked: `${TAG}-rc.1` }, why: `${VERSION}-rc.1 is a pre-release` },
  ])('signs nothing for $name, and the site is left as it was', async ({ release, why }) => {
    const r = await published(release);
    expect(r.code, r.said).toBe(1);
    expect(r.said).toContain(why);
    expect(r.said).toContain('nothing signed');
    expect(['latest.json', 'latest.json.sig', 'install.sh'].filter((f) => existsSync(join(r.site, f)))).toEqual([]);
    expect(gitIn(r.site, ['log', '--format=%s'])).toBe('init');
  });
});

const OLDER = 'v9.9.8';
/** A tag of the right shape whose commit never reached main. */
const ASIDE = 'v9.9.7';

/** A checkout at the newest of two releases, as the workflow started by hand on its tag has it: each release with a
 *  manifest and an install script of its own, both on main, and a third tag on a commit main never took. */
const twoReleases = async () => {
  const key = await releaseKey();
  const pub = committed(key);
  const installer = (version: string): string => `${script('install.sh').replace(/^KEY='.*'$/mu, `KEY='${pub}'`)}# as ${version} shipped it\n`;
  const manifest = (version: string): string => `${JSON.stringify({ name: 'briefy', version }, null, 2)}\n`;
  const repo = await fixtureRepo({
    'package.json': manifest(OLDER.slice(1)),
    'src/core/release-sig.ts': `export const RELEASE_KEY = '${pub}';\nexport const BACKUP_KEY = '';\n`,
    'scripts/install.sh': installer(OLDER),
    'scripts/publish-latest.sh': script('publish-latest.sh'),
    'scripts/release-back.sh': script('release-back.sh'),
  }, 'an older release');
  gitIn(repo, ['tag', OLDER]);
  gitIn(repo, ['checkout', '-q', '-b', 'aside']);
  writeFileSync(join(repo, 'package.json'), manifest(ASIDE.slice(1)));
  commitAll(repo, 'never on main');
  gitIn(repo, ['tag', ASIDE]);
  gitIn(repo, ['checkout', '-q', 'main']);
  writeFileSync(join(repo, 'package.json'), manifest(VERSION));
  writeFileSync(join(repo, 'scripts', 'install.sh'), installer(TAG));
  commitAll(repo, 'the newest release');
  gitIn(repo, ['tag', TAG]);
  gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const env = { ...process.env, PATH: `${await hostingCli()}${delimiter}${process.env['PATH'] ?? ''}`, BRIEFY_SIGNING_KEY: key.file };
  const run = (name: string, args: readonly string[]) => spawnSync('sh', [join(repo, 'scripts', name), ...args], { env, encoding: 'utf8' });
  return { repo, key, run, older: installer(OLDER) };
};

describe('the way back from a bad release (scripts/release-back.sh, then scripts/publish-latest.sh)', () => {
  onHost('makes an older release the newest again: its version, its files and the install script it shipped, signed', async () => {
    const r = await twoReleases();
    const back = r.run('release-back.sh', [OLDER]);
    expect(back.status, back.stderr).toBe(0);
    const site = await tempRepo();
    const signed = r.run('publish-latest.sh', [OLDER, site]);
    expect(signed.status, signed.stderr).toBe(0);
    const read = await latestRelease({ base: `file://${site}/`, key: r.key.pub });
    expect(read.ok ? [read.value.version, read.value.files['linux-arm64']?.url] : read.error).toEqual([OLDER.slice(1), `https://github.com/briefydev/Briefy/releases/download/${OLDER}/briefy-linux-arm64`]);
    expect(readFileSync(join(site, 'install.sh'), 'utf8')).toBe(r.older);
    expect(gitIn(site, ['log', '--format=%s'])).toBe(`briefy ${OLDER.slice(1)}\ninit`);
    // Only the install script came from the older release: what signs is still the newest release's own script.
    expect(gitIn(r.repo, ['status', '--porcelain'])).toBe('M  scripts/install.sh');
  });

  onHost.each<{ readonly name: string; readonly asked: string; readonly why: string }>([
    { name: 'a version with no v', asked: OLDER.slice(1), why: 'named by its tag' },
    { name: 'a pre-release', asked: `${OLDER}-rc.1`, why: 'named by its tag' },
    { name: 'a branch', asked: 'main', why: 'named by its tag' },
    { name: 'half a version', asked: 'v9.9', why: 'named by its tag' },
    { name: 'an option', asked: '--help', why: 'named by its tag' },
    { name: 'a tag with a second line', asked: `${OLDER}\n::error::x`, why: 'named by its tag' },
    { name: 'a tag with a command after it', asked: `${OLDER};id`, why: 'named by its tag' },
    { name: 'a tag this checkout has not got', asked: 'v1.2.3', why: 'no tag v1.2.3' },
    { name: 'a tag whose commit is not on main', asked: ASIDE, why: `${ASIDE} is not on main` },
  ])('goes back to nothing for $name, and the checkout is left as it was', async ({ asked, why }) => {
    const r = await twoReleases();
    const back = r.run('release-back.sh', [asked]);
    expect(back.status, back.stderr).toBe(1);
    expect(back.stderr).toContain(why);
    expect(back.stderr).toContain('nothing changed');
    // A value that is not a tag's name is never said back: a runner reads its log for commands.
    expect(back.stderr.includes('::error::') || back.stdout.includes('::error::')).toBe(false);
    expect(gitIn(r.repo, ['status', '--porcelain'])).toBe('');
  });
});
