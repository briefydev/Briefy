// `scripts/install.sh`, run for real on a release of the test's own: a `file://` folder signed by a key made here, a
// stand-in for the binary that says its version, and folders of the run's own for the versions, the link and the
// home. Nothing comes off the network and nothing of this machine's is written. E106 runs the same script on the
// compiled binary; here is what the script says and whose signature it believes (2026-11-27): the release key or its
// backup, as `scripts/release-key.sh` wrote them into it, and never a third; and an `ssh-keygen` too old to check a
// signature at all is said to be that, not read as a release nobody signed. And what a second run and a crowded PATH
// leave true (2026-11-28): a copy that is not the signed one is replaced, another `briefy` that a typed one still
// runs is named, and a release that cannot be fetched is said in the script's own words.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { describe, expect, onTestFinished } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { keyedTree, keysIn, releaseKey, releaseOf, sayingVersion, type ReleaseKey } from './release-fixture.js';
import { latestRelease } from '../core/latest-release.js';
import { platformName } from '../clients/self-update.js';

const VERSION = '0.2.0';
const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'install.sh');
const UNSIGNED = 'latest.json is not signed by Briefy\'s release key: nothing installed';
/** What `believed` answers for a release that is taken, and for one that is refused, by both. */
const TAKEN = { install: 'installed', binary: 'believed' };
const REFUSED = { install: UNSIGNED, binary: UNSIGNED };

/** A release of `VERSION` that `key` signed. Its binary is a stand-in that says its version to anything it is
 *  asked, `doctor --brief` too. */
const signedWith = async (key: ReleaseKey): Promise<string> => (await releaseOf({ version: VERSION, binary: await sayingVersion(VERSION), key })).url;

/** An install script run against `release`, into folders of the run's own, or `at`'s where a test runs it there
 *  twice. `BRIEFY_RELEASE_KEY` is '' unless `env` names one, so a script is asked for the keys written into it. */
const installFrom = async (script: string, release: string, env: NodeJS.ProcessEnv = {}, at?: string) => {
  at ??= await tempDir();
  const places = { BRIEFY_BIN_DIR: join(at, 'bin'), BRIEFY_DATA_DIR: join(at, 'data'), HOME: at };
  const done = spawnSync('sh', [script], { env: { ...process.env, ...places, BRIEFY_RELEASE: release, BRIEFY_RELEASE_KEY: '', ...env }, encoding: 'utf8' });
  return { code: done.status, out: done.stdout, err: done.stderr, bin: places.BRIEFY_BIN_DIR, link: join(places.BRIEFY_BIN_DIR, 'briefy'), kept: join(places.BRIEFY_DATA_DIR, 'versions', VERSION, 'briefy') };
};

/** A release of the test's own and the key that says so, for a run of the script as it is in this tree. */
const ownRelease = async (): Promise<{ readonly url: string; readonly env: NodeJS.ProcessEnv }> => {
  const key = await releaseKey();
  return { url: await signedWith(key), env: { BRIEFY_RELEASE_KEY: key.pub } };
};

/** A `briefy` that is not this install's, alone in a folder for a PATH. */
const otherBriefy = async (): Promise<string> => {
  const dir = await tempDir();
  writeFileSync(join(dir, 'briefy'), '#!/bin/sh\necho another\n', { mode: 0o755 });
  return dir;
};

/** `ssh-keygen` as OpenSSH before 8.1 has it, alone in a folder for the front of a PATH: `-Y` is no option of its,
 *  so whatever it is asked with one it names the option and prints its usage, which has no `-Y` in it. */
const oldSshKeygen = async (): Promise<string> => {
  const dir = await tempDir();
  const says = ['ssh-keygen: illegal option -- Y', 'usage: ssh-keygen [-q] [-b bits] [-t dsa | ecdsa | ed25519 | rsa] [-m format]', '                  [-N new_passphrase] [-C comment] [-f output_keyfile]', '       ssh-keygen -l [-v] [-E fingerprint_hash] [-f input_keyfile]'];
  writeFileSync(join(dir, 'ssh-keygen'), ['#!/bin/sh', ...says.map((line) => `echo '${line}' >&2`), 'exit 1', ''].join('\n'), { mode: 0o755 });
  return dir;
};

/** `curl` for a run's PATH that brings the site's files and the published ones from two folders, and any other as curl
 *  does; `asked` is each url of the two it was asked for. */
const servedBy = async (o: { readonly site: string; readonly published: string }): Promise<{ readonly bin: string; readonly asked: () => readonly string[] }> => {
  const bin = await tempDir(), log = join(bin, 'asked');
  const script = `#!/bin/sh
for a do [ "\${last:-}" != -o ] || out=$a; case "$a" in *://*) url=$a ;; esac; last=$a; done
case "$url" in
  https://briefy.sh/*) from='${o.site}' ;;
  https://api.github.com/repos/briefydev/briefydev.github.io/contents/*) from='${o.published}' ;;
  *) PATH=\${PATH#*:}; exec curl "$@" ;;
esac
echo "$url" >> '${log}'
cp "$from/\${url##*/}" "$out" 2> /dev/null || exit 22
`;
  writeFileSync(join(bin, 'curl'), script, { mode: 0o755 });
  return { bin, asked: () => readFileSync(log, 'utf8').trim().split('\n') };
};

/** What becomes of a release `signer` signed, for a tree's install script and for a binary carrying the tree's keys. */
const believed = async (tree: string, signer: ReleaseKey): Promise<{ readonly install: string; readonly binary: string }> => {
  const release = await signedWith(signer);
  const r = await installFrom(join(tree, 'scripts', 'install.sh'), release);
  const latest = await latestRelease({ base: `${release}/`, key: keysIn(tree).binary });
  return { install: r.code === 0 && existsSync(r.link) ? 'installed' : r.err.trim(), binary: latest.ok ? 'believed' : latest.error.replace(/^.*latest\.json/u, 'latest.json') };
};

describe('the one-line install (scripts/install.sh)', () => {
  // It runs the script, which runs curl and the key tool: a program test, so the host's (`test-policy.test.ts`).
  onHost('installs a release its key signed, and says that this copy updates itself and what turns that off', async () => {
    const key = await releaseKey();
    const release = await signedWith(key);
    const r = await installFrom(SCRIPT, release, { BRIEFY_RELEASE_KEY: key.pub });
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out.split('\n')).toEqual([
      `fetching ${release}/latest.json`,
      `fetching briefy ${VERSION} for ${platformName()}`,
      `installed ${r.link} — briefy ${VERSION}`,
      `${r.bin} is not on your PATH yet: add  export PATH="${r.bin}:$PATH"  to your shell's rc file`,
      // The test names both folders, as `installFrom` does for every run.
      'BRIEFY_BIN_DIR and BRIEFY_DATA_DIR placed this install: keep them set where briefy runs, or it only tells you of a newer release instead of installing it.',
      'briefy checks for a newer release each time you open it and every hour, and installs it by itself: it restarts between agent turns, or after two minutes if they are still going.',
      'To get only a notice instead, put "update": { "auto": false } in ~/.briefy/config.json; "update": { "check": false } turns the check off.',
      // The doctor's turn: the stand-in's one word.
      VERSION,
      '',
    ]);
    expect(readlinkSync(r.link)).toBe(r.kept);
  });

  onHost('installs from the gzipped copy where the release has one, and refuses one that is not the signed one', async () => {
    const key = await releaseKey();
    const made = await releaseOf({ version: VERSION, binary: await sayingVersion(VERSION), key, gzipped: true });
    const binary = join(made.dir, `briefy-${platformName()}`), signed = readFileSync(binary, 'utf8');
    rmSync(binary);
    const r = await installFrom(SCRIPT, made.url, { BRIEFY_RELEASE_KEY: key.pub });
    expect([r.code, r.err, readFileSync(r.kept, 'utf8')]).toEqual([0, '', signed]);
    writeFileSync(`${binary}.gz`, 'another file');
    const other = await installFrom(SCRIPT, made.url, { BRIEFY_RELEASE_KEY: key.pub });
    expect([other.code, existsSync(other.bin)]).toEqual([1, false]);
    expect(other.err).toContain('gzipped, does not match the signed one');
  });

  onHost('installs from the backup where the first place has not got the file, and says so', async () => {
    const key = await releaseKey();
    const made = await releaseOf({ version: VERSION, binary: await sayingVersion(VERSION), key, gzipped: true, first: 'file:///no-release-here' });
    const r = await installFrom(SCRIPT, made.url, { BRIEFY_RELEASE_KEY: key.pub });
    expect([r.code, existsSync(r.link)]).toEqual([0, true]);
    const name = `briefy-${platformName()}.gz`;
    expect(r.out).toContain(`file:///no-release-here/${name} did not answer: fetching from ${made.url}/${name}\n`);
  });

  onHost('says an ssh-keygen without -Y is too old, before it fetches anything, and never that the release is unsigned', async () => {
    const key = await releaseKey();
    const r = await installFrom(SCRIPT, await signedWith(key), { BRIEFY_RELEASE_KEY: key.pub, PATH: `${await oldSshKeygen()}:${process.env['PATH'] ?? ''}` });
    expect([r.code, r.out, r.err]).toEqual([1, '', 'ssh-keygen on this machine is too old to check the release\'s signature — that takes OpenSSH 8.1 or newer; update OpenSSH and run this again: nothing installed\n']);
    expect(existsSync(r.bin)).toBe(false);
  });

  onHost('replaces a copy of the version that is not the signed one, and leaves the signed one where it is', async () => {
    const [release, at] = [await ownRelease(), await tempDir()];
    const first = await installFrom(SCRIPT, release.url, release.env, at);
    const signed = readFileSync(first.kept, 'utf8');
    writeFileSync(first.kept, '#!/bin/sh\necho damaged\n');
    const repaired = await installFrom(SCRIPT, release.url, release.env, at);
    expect([repaired.code, repaired.err, readFileSync(repaired.kept, 'utf8')]).toEqual([0, '', signed]);
    // Nothing is left beside it: not the damaged copy, not the staging folder.
    expect(readdirSync(join(repaired.kept, '..', '..'))).toEqual([VERSION]);
    const file = statSync(repaired.kept).ino;
    await installFrom(SCRIPT, release.url, release.env, at);
    expect(statSync(repaired.kept).ino).toBe(file);
  });

  onHost.each([
    { name: 'another briefy comes first on the PATH', first: true, says: 1 },
    { name: 'this install comes first on the PATH', first: false, says: 0 },
  ])('names the briefy a typed one still runs only where one does: $name', async ({ first, says }) => {
    const [release, at, other] = [await ownRelease(), await tempDir(), await otherBriefy()];
    const bin = join(at, 'bin');
    const path = (first ? [other, bin] : [bin, other]).join(':');
    const r = await installFrom(SCRIPT, release.url, { ...release.env, PATH: `${path}:${process.env['PATH'] ?? ''}` }, at);
    expect([r.code, r.err]).toEqual([0, '']);
    const said = `typing briefy still runs ${join(other, 'briefy')}, which comes before ${bin} on your PATH: remove that one, or put ${bin} first`;
    expect(r.out.split('\n').filter((line) => line === said)).toHaveLength(says);
    expect(r.out).not.toContain('is not on your PATH yet');
  });

  // The restart is asked of the daemon and answered at once: a yes leaves the command waiting on the agents, a no ends
  // it. Each is said, a no with its reason and the command that restarts now — it used to be thrown away unread.
  const ASKED = `asked the briefy already running to restart on ${VERSION} once its agents are between turns and no card waits; briefy restart does it now`;
  const HELD = 'not now — a card waits on you, and a restart would close it';
  onHost.each([
    { answer: 'waits on the agents', restart: 'echo "waiting for every agent to be between turns: 2 still working"; exec sleep 5', said: (log: string) => [ASKED, `what that restart says is kept in ${log}`], kept: 'waiting for every agent to be between turns: 2 still working\n' },
    { answer: 'is refused', restart: `echo "briefy: ${HELD}" >&2; exit 1`, said: () => [`the briefy already running did not restart on ${VERSION} — briefy: ${HELD}; briefy restart does it now`], kept: `briefy: ${HELD}\n` },
    { answer: 'is refused, and takes a moment to close', restart: `echo "briefy: ${HELD}" >&2; sleep 1; exit 1`, said: () => [`the briefy already running did not restart on ${VERSION} — briefy: ${HELD}; briefy restart does it now`], kept: `briefy: ${HELD}\n` },
    { answer: 'fails without a word', restart: 'exit 1', said: () => [`the briefy already running did not restart on ${VERSION} — it gave no reason; briefy restart does it now`], kept: '' },
    { answer: 'is done at once', restart: 'echo "restarted — a fresh daemon answers"', said: () => [`restarted the briefy already running on ${VERSION}`], kept: 'restarted — a fresh daemon answers\n' },
    { answer: 'is done, and takes a moment to close', restart: 'echo "restarted — a fresh daemon answers"; exec sleep 1', said: () => [`restarted the briefy already running on ${VERSION}`], kept: 'restarted — a fresh daemon answers\n' },
  ])('asks a daemon still running on the old build to restart on the new one, and says what became of it where the restart $answer', async ({ restart, said, kept }) => {
    const [key, at] = [await releaseKey(), await tempDir()];
    const binary = join(await tempDir(), 'briefy');
    writeFileSync(binary, `#!/bin/sh\n[ "$1" = restart ] || { echo ${VERSION}; exit 0; }\n${restart}\n`, { mode: 0o755 });
    const release = await releaseOf({ version: VERSION, binary, key });
    const home = mkdtempSync('/tmp/bi-');
    const daemon = createServer().listen(join(home, 'briefy.sock'));
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); daemon.close(); });
    await once(daemon, 'listening');
    const r = await installFrom(SCRIPT, release.url, { BRIEFY_RELEASE_KEY: key.pub, BRIEFY_HOME: home }, at);
    expect([r.code, r.err]).toEqual([0, '']);
    const log = join(at, 'data', 'restart.log');
    const lines = r.out.split('\n');
    const from = lines.findIndex((line) => line.startsWith(`installed ${r.link}`)) + 1;
    expect(lines.slice(from, from + said(log).length + 1)).toEqual([...said(log), `${r.bin} is not on your PATH yet: add  export PATH="${r.bin}:$PATH"  to your shell's rc file`]);
    expect(readFileSync(log, 'utf8')).toBe(kept);
  });

  // Just after a release: the site still hands out the copy before it.
  onHost.each([
    { where: 'is read', github: 'newer', takes: VERSION, asked: 0, doubt: false },
    { where: 'does not answer', github: 'nothing', takes: '0.1.0', asked: 2, doubt: true },
    { where: 'has one another key signed', github: 'unsigned', takes: '0.1.0', asked: 2, doubt: true },
  ] as const)('takes the newest release from where it is published, and says a newer one may be out where that $where', async ({ github, takes, asked, doubt }) => {
    const [key, other] = [await releaseKey(), await releaseKey()];
    const made = async (version: string, signer: ReleaseKey): Promise<string> => (await releaseOf({ version, binary: await sayingVersion(version), key: signer, first: 'file:///no-release-here' })).dir;
    const site = await made('0.1.0', key), published = github === 'nothing' ? await tempDir() : await made(VERSION, github === 'newer' ? key : other);
    const net = await servedBy({ site, published });
    const r = await installFrom(SCRIPT, '', { BRIEFY_RELEASE_KEY: key.pub, PATH: `${net.bin}:${process.env['PATH'] ?? ''}` });
    expect([r.code, r.out.includes(`installed ${r.link} — briefy ${takes}\n`)]).toEqual([0, true]);
    expect(net.asked().filter((url) => url.startsWith('https://briefy.sh/latest.json'))).toHaveLength(asked);
    expect(r.out.includes(`https://briefy.sh names briefy ${takes}, and its answer can be ten minutes old`)).toBe(doubt);
  });

  onHost('says in its own words that no release is there, where latest.json cannot be fetched', async () => {
    const nowhere = `file://${await tempDir()}`;
    const r = await installFrom(SCRIPT, nowhere);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`${nowhere}/latest.json did not download — no release is published there yet, or the network is down: nothing installed\n`);
    expect(existsSync(r.bin)).toBe(false);
  });

  onHost('believes the backup key as it believes the release key, and no third key: the binary\'s check alike', async () => {
    const [key, backup, third] = [await releaseKey(), await releaseKey(), await releaseKey()];
    const tree = await keyedTree(key, backup);
    expect(keysIn(tree).install).toHaveLength(2);
    expect([await believed(tree, key), await believed(tree, backup), await believed(tree, third)]).toEqual([TAKEN, TAKEN, REFUSED]);
  });

  onHost('with no backup key believes the release key alone, as before', async () => {
    const [key, other] = [await releaseKey(), await releaseKey()];
    const tree = await keyedTree(key);
    expect(keysIn(tree).install).toHaveLength(1);
    expect([await believed(tree, key), await believed(tree, other)]).toEqual([TAKEN, REFUSED]);
  });
});
