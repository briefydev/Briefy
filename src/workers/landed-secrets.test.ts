import { afterEach, describe, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { git } from '../core/git-output.js';
import { useKeptOut } from '../core/secrets.js';
import { join } from 'node:path';
import { commitFiles, fixtureRepo, gitIn, headSha, tempDir } from './fixture.js';
import { ownHomeEach } from './home-fixture.js';
import { onHost } from './jail-fixture.js';
import { pushChecked, secretLanding } from './landed-secrets.js';
import { askedKept } from './secret-yes.js';

const VALUE = 'kept-out-fixture-value-0123456789', TOKEN = `ghp_${'c'.repeat(36)}`;
const HELD = 'a secret Briefy knows or a credential in its vendor’s format — take it out of the commits, or land them yourself';
const short = (repo: string, ref = 'HEAD'): string => gitIn(repo, ['rev-parse', '--short', ref]);

afterEach(() => { useKeptOut([]); });
// The yeses this file keeps and reads are its own, never another file's of the same run.
ownHomeEach();

/** A repo with these files at its base, and `VALUE` known as the value of `variable`. */
const knowing = async (variable: string, files: Readonly<Record<string, string>>): Promise<{ readonly repo: string; readonly base: string }> => {
  useKeptOut([{ said: `the value of ${variable}`, value: VALUE }]);
  const repo = await fixtureRepo(files, 'base');
  return { repo, base: headSha(repo) };
};

/** An empty bare repo, as `repo`'s origin. */
const originOf = async (repo: string): Promise<string> => {
  const remote = join(await tempDir(), 'remote.git');
  gitIn(repo, ['init', '-q', '--bare', remote]);
  gitIn(repo, ['remote', 'add', 'origin', remote]);
  return remote;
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

  onHost('reads what a merge of three parents adds itself, a file git takes for binary too, never a line a parent holds', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    for (const [side, line] of [['x', TOKEN], ['y', 'y']] as const) {
      gitIn(repo, ['checkout', '-q', '-b', side, base]);
      await commitFiles(repo, { [`${side}.txt`]: `${line}\n` }, side);
    }
    gitIn(repo, ['checkout', '-q', '-b', 'z', base]);
    await commitFiles(repo, { 'z.txt': 'z\n' }, 'z');
    gitIn(repo, ['merge', '-q', '--no-commit', 'x', 'y']);
    await commitFiles(repo, { 'blob.bin': `\0\x01${VALUE}\0`, 'config.json': `{"token": "${TOKEN}"}\n` }, 'Merge three');
    expect(gitIn(repo, ['rev-list', '--parents', '-1', 'HEAD']).split(' ')).toHaveLength(4);
    const merge = short(repo);
    expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`x.txt in ${short(repo, 'x')}, blob.bin in ${merge}, config.json in ${merge} hold ${HELD}`);
    // x.txt comes from one parent as it is there: the merge adds none of it.
    expect(await secretLanding(git, repo, ['x..HEAD'])).toBe(`blob.bin in ${merge}, config.json in ${merge} hold ${HELD}`);
  });

  onHost('reads a merge of three parents too large to show against all at once against one parent at a time', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    // A git with a smaller bound: each side's file fits one read, the merge shown against every parent does not.
    const bound = 64 * 1024;
    const bounded = (cwd: string, args: readonly string[]): ReturnType<typeof git> => git(cwd, args, bound);
    const large = (name: string, lines: number): string => Array.from({ length: lines }, (_v, i) => `${name} line ${String(i)}\n`).join('');
    for (const side of ['x', 'y', 'z']) {
      gitIn(repo, ['checkout', '-q', '-b', side, base]);
      await commitFiles(repo, { [`${side}.txt`]: large(side, 3000) }, side);
    }
    gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '-m', 'Merge three', 'x', 'y']);
    expect(gitIn(repo, ['rev-list', '--parents', '-1', 'HEAD']).split(' ')).toHaveLength(4);
    // A clean merge adds no line of its own: it lands.
    expect(await secretLanding(bounded, repo, [`${base}..HEAD`])).toBeNull();
    gitIn(repo, ['checkout', '-q', '-b', 'w', 'z']);
    gitIn(repo, ['merge', '-q', '--no-commit', 'x', 'y']);
    await commitFiles(repo, { 'blob.bin': `\0\x01${VALUE}\0`, 'notes.txt': large('notes', 3000), 'huge.txt': large('huge', 7000) }, `Merge three again\n\n${TOKEN}`);
    const merge = short(repo);
    // What the merge adds itself is read, a file git takes for binary too; one no read can show is named.
    expect(await secretLanding(bounded, repo, ['z..HEAD'])).toBe(`the message of ${merge}, blob.bin in ${merge} hold ${HELD}; what it would land could not be read for secrets: huge.txt in ${headSha(repo).slice(0, 10)}: that is more than 16 MB of output — too much to read here`);
  });

  onHost('names a file git shows as binary with none of its lines, and reads the rest of its commit', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    await commitFiles(repo, { 'blob.bin': `\0\x01${VALUE}\0`, 'config.yml': `password: ${VALUE}\n` }, 'Wire the config');
    // A git that shows a file it takes for binary with none of its lines.
    const asBinary = (cwd: string, args: readonly string[]): ReturnType<typeof git> => git(cwd, args.filter((a) => a !== '--text'));
    expect(await secretLanding(asBinary, repo, [`${base}..HEAD`])).toBe(`config.yml in ${short(repo)} holds ${HELD}; what it would land could not be read for secrets: blob.bin in ${headSha(repo).slice(0, 10)}: git showed it as binary, with none of its lines`);
  });

  onHost('reads a long history in batches, one after another', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    const messages = [`Note the token\n\n${TOKEN}`, ...Array.from({ length: 256 }, (_v, i) => `Step ${String(i)}`)];
    const stream = messages.map((m, i) => `commit refs/heads/long\ncommitter t <t@t> ${String(i)} +0000\ndata ${String(Buffer.byteLength(m))}\n${m}\n${i === 0 ? `from ${base}\n` : ''}\n`).join('');
    execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: stream });
    const batches: number[] = [];
    const counting = (cwd: string, args: readonly string[]): ReturnType<typeof git> => {
      if (args.includes('-p')) batches.push(args.filter((a) => /^[0-9a-f]{40}$/u.test(a)).length);
      return git(cwd, args);
    };
    expect(await secretLanding(counting, repo, [`${base}..long`])).toBe(`the message of ${short(repo, 'long~256')} holds ${HELD}`);
    expect(batches).toEqual([256, 1]);
  });

  onHost('reads a first commit whatever log.showRoot says, and the commits a replace ref hides', async () => {
    useKeptOut([{ said: 'the value of DB_PASSWORD', value: VALUE }]);
    const repo = await fixtureRepo({ 'a.txt': `${VALUE}\n` }, 'base');
    gitIn(repo, ['config', 'log.showRoot', 'false']);
    expect(await secretLanding(git, repo, ['HEAD'])).toBe(`a.txt in ${short(repo)} holds ${HELD}`);
    const { repo: other, base } = await knowing('DB_PASSWORD', { 'b.txt': 'b\n' });
    await commitFiles(other, { 'config.yml': `password: ${VALUE}\n` }, 'Wire the config');
    const held = headSha(other);
    gitIn(other, ['checkout', '-q', '--detach', base]);
    await commitFiles(other, { 'config.yml': 'password: from-the-environment\n' }, 'Wire the config');
    gitIn(other, ['replace', held, headSha(other)]);
    expect(await secretLanding(git, other, [`${base}..${held}`])).toBe(`config.yml in ${short(other, held)} holds ${HELD}`);
  });

  onHost('reads a range git cannot show at once in halves, down to one file, and names a part that still cannot be read', async () => {
    const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
    await commitFiles(repo, { 'big.bin': 'x\n', 'config.yml': `password: ${VALUE}\n` }, 'Wire the config');
    const first = short(repo);
    await commitFiles(repo, { 'notes.md': 'plain\n' }, 'Note it');
    // A git that shows a patch only one file of one commit at a time, and never big.bin's.
    const narrow = (cwd: string, args: readonly string[]): ReturnType<typeof git> => {
      const paths = args.slice(args.indexOf('--') + 1), shas = args.filter((a) => /^[0-9a-f]{40}$/u.test(a));
      const tooMuch = args.includes('-p') && (shas.length > 1 || paths.length !== 1 || paths[0] === 'big.bin');
      return tooMuch ? Promise.resolve({ ok: false, error: 'that is more than 16 MB of output — too much to read here' }) : git(cwd, args);
    };
    expect(await secretLanding(narrow, repo, [`${base}..HEAD`])).toBe(`config.yml in ${first} holds ${HELD}; what it would land could not be read for secrets: big.bin in ${gitIn(repo, ['rev-parse', 'HEAD~1']).slice(0, 10)}: that is more than 16 MB of output — too much to read here`);
  });

  onHost('passes a file the person said to commit as it was asked about, never a key Briefy holds', async () => {
    const HELD_KEY = 'sk-held-key-value-0123456789';
    vi.stubEnv('OPENAI_API_KEY', HELD_KEY);
    try {
      const { repo, base } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' });
      writeFileSync(join(repo, 'keys.txt'), `${TOKEN}\n`);
      writeFileSync(join(repo, 'held.txt'), `${HELD_KEY}\n`);
      expect(await askedKept(repo, ['keys.txt', 'held.txt'], () => Promise.resolve(true))).toBe(true);
      await commitFiles(repo, { 'keys.txt': `${TOKEN}\n`, 'held.txt': `${HELD_KEY}\n` }, 'Add the fixtures');
      expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`held.txt in ${short(repo)} holds ${HELD}`);
      // Said no, nothing is kept.
      writeFileSync(join(repo, 'other.txt'), `${TOKEN}\n`);
      expect(await askedKept(repo, ['other.txt'], () => Promise.resolve(false))).toBe(false);
      await commitFiles(repo, { 'other.txt': `${TOKEN}\n` }, 'Add another');
      expect(await secretLanding(git, repo, [`${base}..HEAD`])).toBe(`other.txt in ${short(repo)}, held.txt in ${short(repo, 'HEAD~1')} hold ${HELD}`);
    } finally { vi.unstubAllEnvs(); }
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
    const remote = await originOf(repo);
    gitIn(repo, ['push', '-q', 'origin', `${base}:refs/heads/main`]);
    await commitFiles(repo, { 'config.yml': 'password: from-the-environment\n' }, 'Read it from the environment');
    expect((await pushChecked(git, repo, { remote: 'origin', sha: headSha(repo), branch: 'feat', still: () => null })).ok).toBe(true);
    await commitFiles(repo, { 'config.yml': `password: ${VALUE}\n` }, 'Wire the config');
    gitIn(repo, ['update-ref', 'refs/remotes/origin/decoy', 'HEAD']);
    const pushed = await pushChecked(git, repo, { remote: 'origin', sha: headSha(repo), branch: 'feat', still: () => null });
    expect([pushed, gitIn(remote, ['rev-parse', 'feat'])]).toEqual([{ ok: false, error: `config.yml in ${short(repo)} holds ${HELD}` }, gitIn(repo, ['rev-parse', 'HEAD~1'])]);
  });

  onHost('pushes nothing that is held back once its commits were read, and says why', async () => {
    const { repo } = await knowing('DB_PASSWORD', { 'a.txt': 'a\n' }), remote = await originOf(repo), ran: string[] = [];
    const watched = (cwd: string, args: readonly string[]): ReturnType<typeof git> => { ran.push(args[0] ?? ''); return git(cwd, args); };
    const pushed = await pushChecked(watched, repo, { remote: 'origin', sha: headSha(repo), branch: 'feat', still: () => { ran.push('asked'); return 'held back'; } });
    expect([pushed, ran.at(-1), ran.length > 1, gitIn(remote, ['branch'])]).toEqual([{ ok: false, error: 'held back' }, 'asked', true, '']);
  });
});
