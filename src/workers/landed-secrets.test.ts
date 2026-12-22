import { afterEach, describe, expect } from 'vitest';
import { git } from '../core/git-output.js';
import { useKeptOut } from '../core/secrets.js';
import { join } from 'node:path';
import { commitFiles, fixtureRepo, gitIn, headSha, tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { pushChecked, secretLanding } from './landed-secrets.js';

const VALUE = 'kept-out-fixture-value-0123456789', TOKEN = `ghp_${'c'.repeat(36)}`;
const HELD = 'a secret Briefy knows or a credential in its vendor’s format — take it out of the commits, or land them yourself';
const short = (repo: string, ref = 'HEAD'): string => gitIn(repo, ['rev-parse', '--short', ref]);

afterEach(() => { useKeptOut([]); });

/** A repo with these files at its base, and `VALUE` known as the value of `variable`. */
const knowing = async (variable: string, files: Readonly<Record<string, string>>): Promise<{ readonly repo: string; readonly base: string }> => {
  useKeptOut([{ said: `the value of ${variable}`, value: VALUE }]);
  const repo = await fixtureRepo(files, 'base');
  return { repo, base: headSha(repo) };
};

// A worker's own `git commit` reaches its task's branch with no card: the commits are read where they would land.
describe('what a landing would add', () => {
  onHost('names each commit that adds a known secret to a file of any name, or a credential to its message', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    await commitFiles(repo, { 'config.yml': `password: ${encodeURIComponent(VALUE)}\n` }, 'Wire the config');
    const first = short(repo);
    gitIn(repo, ['commit', '-q', '--allow-empty', '-m', `Note the token\n\n${TOKEN}`]);
    // Taken out again later in the range: it still lands in the history.
    await commitFiles(repo, { 'config.yml': 'password: from-the-environment\n' }, 'Read it from the environment');
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`the message of ${short(repo, 'HEAD~1')}, config.yml in ${first} hold ${HELD}`);
  });

  onHost('reads a file git takes for binary as well', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    await commitFiles(repo, { 'blob.bin': `\0\x01${VALUE}\0` }, 'Add a blob');
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`blob.bin in ${short(repo)} holds ${HELD}`);
  });

  onHost('reads a file whose name git quotes in the patch', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    await commitFiles(repo, { 'a"b.txt': `${VALUE}\n`, 'tab\there.txt': `${VALUE}\n` }, 'Add two oddly named files');
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`"b/a\\"b.txt" in ${short(repo)}, "b/tab\\there.txt" in ${short(repo)} hold ${HELD}`);
  });

  onHost('reads only what the range adds: a value already there, and its removal, land', async () => {
    const { repo, base } = await knowing('GOPROXY', { 'Makefile': `GOPROXY=${VALUE}\nall:\n\techo a\n` });
    await commitFiles(repo, { 'Makefile': `GOPROXY=${VALUE}\nall:\n\techo b\n` }, 'Echo b');
    await commitFiles(repo, { 'Makefile': 'all:\n\techo b\n' }, 'Drop the proxy');
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBeNull();
  });

  onHost('reads a merge’s own resolution, never the two sides again', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    gitIn(repo, ['checkout', '-q', '-b', 'side']);
    await commitFiles(repo, { 'a.txt': 'side\n' }, 'Side');
    gitIn(repo, ['checkout', '-q', '-']);
    await commitFiles(repo, { 'a.txt': 'main\n' }, 'Main');
    expect(() => gitIn(repo, ['merge', '-q', 'side'])).toThrow();
    await commitFiles(repo, { 'a.txt': `${VALUE}\n` }, 'Settle the merge');
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`a.txt in ${short(repo)} holds ${HELD}`);
  });

  onHost('says why where git cannot show the range', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    expect(await secretLanding(git, repo, ['no-such-ref..HEAD'])).toMatch(/^what it would land could not be read for secrets: /u);
  });
});

// A push leaves out only what the remote says it has: `refs/remotes` is written by any fetch, a worker's own included.
describe('what a push would publish', () => {
  onHost('reads every commit past the remote’s own branches, whatever refs/remotes says, and pushes only what holds none', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    const remote = join(await tempDir(), 'remote.git');
    gitIn(repo, ['init', '-q', '--bare', remote]);
    gitIn(repo, ['remote', 'add', 'origin', remote]);
    gitIn(repo, ['push', '-q', 'origin', `${base}:refs/heads/main`]);
    await commitFiles(repo, { 'config.yml': 'password: from-the-environment\n' }, 'Read it from the environment');
    expect((await pushChecked(git, repo, { remote: 'origin', sha: headSha(repo), branch: 'feat' })).ok).toBe(true);
    await commitFiles(repo, { 'config.yml': `password: ${VALUE}\n` }, 'Wire the config');
    gitIn(repo, ['update-ref', 'refs/remotes/origin/decoy', 'HEAD']);
    const pushed = await pushChecked(git, repo, { remote: 'origin', sha: headSha(repo), branch: 'feat' });
    expect([pushed, gitIn(remote, ['rev-parse', 'feat'])]).toEqual([{ ok: false, error: `config.yml in ${short(repo)} holds ${HELD}` }, gitIn(repo, ['rev-parse', 'HEAD~1'])]);
  });
});
