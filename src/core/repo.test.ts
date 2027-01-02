// How a folder is named to a reader (§P4): under the home as a tilde, and — when it is gone — as a sentence
// with the one thing to do about it in it, never an errno.
import { describe, expect, it, onTestFinished } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { POINTER_BYTES } from './git-pointer.js';
import { ok } from './result.js';
import { refusal, withoutGit } from './git-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { asideFolder, asideLabel, folderState, fromHome, GIT_ENV, gitUntilExit, goneFrom, headOf, leftBriefy, mainCheckoutOf, onDisk, previousKey, renewedLine, repoIdOf, repoRoot, underHome } from './repo.js';

describe('underHome', () => {
  it('is a tilde under the home, the home itself, or the path as it is', () => {
    expect(underHome('/Users/dev/Desktop/f2', '/Users/dev')).toBe('~/Desktop/f2');
    expect(underHome('/Users/dev', '/Users/dev')).toBe('~');
    expect(underHome('/opt/work/f2', '/Users/dev')).toBe('/opt/work/f2');
    // Not a prefix match on the string: `/Users/devon` is not inside `/Users/dev`.
    expect(underHome('/Users/devon/f2', '/Users/dev')).toBe('/Users/devon/f2');
  });

  // Track 1, 2026-11-29: a drop under home is mentioned from it, and read back as the path it names.
  it('is read back as the path it names under the home, and any other spelling as it is', () => {
    expect(fromHome(underHome('/Users/dev/Downloads/my clip.mov', '/Users/dev'), '/Users/dev')).toBe('/Users/dev/Downloads/my clip.mov');
    expect([fromHome('Footage/a.mov', '/Users/dev'), fromHome('/opt/a.mov', '/Users/dev'), fromHome('~notes', '/Users/dev')]).toEqual(['Footage/a.mov', '/opt/a.mov', '~notes']);
  });

  // §23.4: git says `/private/tmp/x` and the terminal types `/tmp/x`. Compared as raw strings the two are not
  // the same place, and a checkout under a home of `/tmp/p4home` drew `main · /private/tmp/p4home/Desktop` on
  // its second line — the whole path, where the tilde was the point (found by driving it, R27).
  it('reads `/private/tmp` and `/tmp` as the one place they are', () => {
    expect(underHome('/private/tmp/p4home/Desktop/f2', '/tmp/p4home')).toBe('~/Desktop/f2');
    expect(underHome('/tmp/p4home/Desktop/f2', '/private/tmp/p4home')).toBe('~/Desktop/f2');
    expect(underHome('/private/var/x/f2', '/var/x')).toBe('~/f2');
  });
});

describe('onDisk', () => {
  /** A folder holding a file, a link to nothing, and a file where a folder of the asked path would be. */
  const folder = (): string => {
    const at = mkdtempSync(join(tmpdir(), 'briefy-on-disk-'));
    onTestFinished(() => { rmSync(at, { recursive: true, force: true }); });
    writeFileSync(join(at, 'there.txt'), 'x');
    writeFileSync(join(at, 'file.txt'), 'x');
    symlinkSync(join(at, 'nowhere'), join(at, 'dangling'));
    return at;
  };

  it('keeps what is there, a dangling link included, and leaves out only what the OS says is gone', async () => {
    expect(await onDisk(folder(), ['there.txt', 'dangling', 'missing.txt', 'file.txt/child'])).toEqual(ok(['there.txt', 'dangling']));
  });

  // Root reads every folder, so only another user meets a folder it may not search.
  it.skipIf(process.getuid?.() === 0)('refuses where the OS gives no answer on a path, naming it', async () => {
    const at = folder();
    mkdirSync(join(at, 'shut'));
    writeFileSync(join(at, 'shut', 'f'), 'x');
    chmodSync(join(at, 'shut'), 0o000);
    const said = await onDisk(at, ['there.txt', 'shut/f']).finally(() => { chmodSync(join(at, 'shut'), 0o755); });
    expect(said.ok ? said.value : said.error).toMatch(/^shut\/f: EACCES/u);
  });
});

describe('goneFrom', () => {
  it('names the folder, where it was, and the one thing that clears the row', () => {
    expect(goneFrom('/Users/dev/Desktop/f2', '/Users/dev')).toBe('f2 is gone from ~/Desktop — /repo archive f2 removes the row');
  });
});

describe('renewedLine', () => {
  // `rm -rf .git` in a full project reaches the same `bare` branch as an emptied folder does, and the first line
  // the room said told that person their files were gone (R20 review, M8). The sentence says what the attach
  // knows — no git project here — and nothing it never looked at.
  it('says a bare folder holds no git project, not that it is empty', () => {
    expect(renewedLine({ name: 'f_0', label: 'f_0 (until 15 Sep)', tasks: 8, facts: 41, how: 'bare' })).toBe('this folder has no git project in it now; the f_0 that used to be here is set aside — /repo lists it as "f_0 (until 15 Sep)", ^Z keeps it for this folder');
  });
});

describe('previousKey and asideFolder', () => {
  // A real path can hold an `@` (`~/code/@acme/tools`, `site@2024`), so the marker alone names nothing; the key
  // is read back only against the id its mark carries (R20 review, M10).
  it('reads a set-aside key back to its folder by the id stored at it, and a folder with an @ in it as itself', () => {
    const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    expect(previousKey('/Users/dev/Desktop/f_0', id)).toBe('/Users/dev/Desktop/f_0@3fa85f64');
    expect(asideFolder('/Users/dev/Desktop/f_0@3fa85f64', id)).toBe('/Users/dev/Desktop/f_0');
    expect(asideFolder(previousKey('/Users/dev/code/site@2024', 'legacy'), 'legacy')).toBe('/Users/dev/code/site@2024');
    expect(asideFolder('/Users/dev/code/@acme/tools', id)).toBeNull();
    expect(asideFolder('/Users/dev/code/site@2024', id)).toBeNull();
    expect(asideFolder('/Users/dev/Desktop/f_0@3fa85f64', 'another-id')).toBeNull();
  });

  it('labels a set-aside by its folder\'s name and the day it lasted until', () => {
    expect(asideLabel('/Users/dev/code/site@2024', Date.UTC(2026, 8, 14, 12))).toMatch(/^site@2024 \(until \d+ \w+\)$/u);
  });
});

describe('leftBriefy', () => {
  // The toast every client hears is the daemon's own sentence (R7). A set-aside hidden from `/repo` is neither
  // out of the sidebar nor put back by `/repo add` — the words it got before (R20 review, M7).
  it('says a hidden set-aside is hidden from /repo, and a live repo that it is out of the sidebar', () => {
    const left = { name: 'f2', removed: false, worktrees: 0, bytes: 0 };
    expect(leftBriefy({ ...left, label: 'f2 (until 14 Sep)' })).toBe('f2 (until 14 Sep) is hidden from /repo — nothing is deleted; ^Z lists it again');
    expect(leftBriefy(left)).toBe('f2 is out of the sidebar — everything about it is kept; /repo add puts it back');
  });
});

// A transient git failure used to read as "no repo" — the worst possible misread: a live attachment was dropped
// and its pool with it, a folder that held a repo was set aside as "empty now", and an offer to "set it up" was
// made over a project that was there (R20 review of repo-identity, row 4). git's one answer that is about the
// folder is `not a git repository`; everything else is about the moment, and is said as "could not tell".
describe('repoRoot', () => {
  it('answers the toplevel of a repo, and `` for a folder git has never seen', async () => {
    const at = mkdtempSync(join(tmpdir(), 'briefy-root-'));
    execFileSync('git', ['init', '-q', at]);
    expect(await repoRoot(at)).toEqual(ok(realpathSync(at)));
    const fresh = mkdtempSync(join(tmpdir(), 'briefy-fresh-'));
    expect(await repoRoot(fresh)).toEqual(ok(''));
  });

  it('cannot tell about a folder git could not enter — never ``', async () => {
    expect(refusal(await repoRoot('/nonexistent/briefy/folder'))).toMatch(/^briefy could not tell whether folder is a git project — cannot change to .*; nothing was changed, try again$/u);
  });

  it('cannot tell when git itself could not be started', async () => {
    expect(refusal(await withoutGit(() => repoRoot(tmpdir())))).toContain('git was not found on the PATH');
  });

  // The no-repo reading is git's English sentence, and a translated git (Homebrew's, every distro's) says
  // `Kein Git-Repository …` under a German locale — which read as "could not tell" for every folder, for ever
  // (R20 review, 2026-09-16). git is asked in the C locale whatever the machine speaks.
  it('reads a folder git has never seen as no repo whatever locale the machine speaks', async () => {
    expect(GIT_ENV).toEqual({ LC_ALL: 'C' });
    const fresh = mkdtempSync(join(tmpdir(), 'briefy-locale-'));
    // A translated git first on the PATH where the machine has one (Homebrew's), so the case is red without the
    // fix here and not only on a Linux box; Apple's own git ships no translations.
    const brew = '/opt/homebrew/bin';
    const was = { LC_ALL: process.env['LC_ALL'], LANG: process.env['LANG'], LANGUAGE: process.env['LANGUAGE'], PATH: process.env['PATH'] };
    process.env['LC_ALL'] = 'de_DE.UTF-8';
    process.env['LANG'] = 'de_DE.UTF-8';
    process.env['LANGUAGE'] = 'de';
    if (existsSync(join(brew, 'git'))) process.env['PATH'] = `${brew}:${was.PATH ?? ''}`;
    try {
      expect(await repoRoot(fresh)).toEqual(ok(''));
      expect(await folderState(fresh)).toEqual(ok('fresh'));
    } finally {
      process.env['LC_ALL'] = was.LC_ALL ?? '';
      process.env['LANG'] = was.LANG ?? '';
      process.env['LANGUAGE'] = was.LANGUAGE ?? '';
      process.env['PATH'] = was.PATH ?? '';
    }
  });
});

describe('folderState', () => {
  it('tells fresh, unborn and repo apart', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'briefy-state-'));
    expect(await folderState(fresh)).toEqual(ok('fresh'));
    execFileSync('git', ['init', '-q', fresh]);
    expect(await folderState(fresh)).toEqual(ok('unborn'));
    execFileSync('git', ['-C', fresh, 'commit', '-q', '--allow-empty', '-m', 'first'], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    expect(await folderState(fresh)).toEqual(ok('repo'));
  });

  it('cannot tell about a folder git could not enter — never fresh, so nothing offers to set it up', async () => {
    expect(refusal(await folderState('/nonexistent/briefy/folder'))).toContain('could not tell');
  });
});

// R20 review of repo-identity, row 5: `commonDirOf` honoured a `commondir` file inside a main checkout's `.git`
// — a file no checkout of its own writes, and one the Linux jail lets a worker create — so the mark was read
// from whatever repo the worker named, and the next attach set the developer's memory aside for it. The id is
// read from the main checkout's own `.git`; a linked worktree's `commondir` is followed only to the store that
// actually holds its git dir.
describe('repoIdOf', () => {
  const COMMIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const marked = (id: string): string => {
    const at = realpathSync(mkdtempSync(join(tmpdir(), 'briefy-id-')));
    execFileSync('git', ['init', '-q', at]);
    execFileSync('git', ['-C', at, 'config', 'briefy.id', id]);
    execFileSync('git', ['-C', at, 'commit', '-q', '--allow-empty', '-m', 'first'], { env: COMMIT_ENV });
    return at;
  };

  it('reads the main checkout`s own config, whatever a commondir file inside its .git says', () => {
    const repo = marked('honest');
    const decoy = marked('decoy');
    writeFileSync(join(repo, '.git', 'commondir'), `${decoy}/.git\n`);
    expect(repoIdOf(repo)).toEqual(ok('honest'));
  });

  /** A linked worktree of `repo`, and the git dir its `.git` file names. */
  const linked = (repo: string): { readonly wt: string; readonly gitdir: string } => {
    const wt = join(repo, '..', `${basename(repo)}-wt`);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', wt]);
    return { wt, gitdir: readFileSync(join(wt, '.git'), 'utf8').trim().slice('gitdir: '.length) };
  };

  it('follows a linked worktree to the store that holds its git dir, and no further', () => {
    const { wt, gitdir } = linked(marked('honest'));
    expect(repoIdOf(wt)).toEqual(ok('honest'));
    // The worker rewrites its own commondir at another repo: the id is not read from there — it is not read at all.
    const decoy = marked('decoy');
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, 'commondir'), `${decoy}/.git\n`);
    const steered = repoIdOf(wt);
    expect(steered.ok).toBe(false);
    expect(!steered.ok && steered.error.message).toContain('commondir');
  });

  // A worker can write a pointer of its checkout, and these reads hold whoever asks: neither is worth waiting on.
  it('reads no pointer longer than one can be', () => {
    const { wt, gitdir } = linked(marked('honest')), pointer = join(wt, '.git');
    writeFileSync(pointer, `gitdir: ${gitdir}\n${'\n'.repeat(POINTER_BYTES)}`);
    expect(repoIdOf(wt).ok).toBe(false);
    writeFileSync(pointer, `gitdir: ${gitdir}\n`);
    expect(repoIdOf(wt)).toEqual(ok('honest'));
  });

  onHost('waits on no pipe in a pointer’s place', () => {
    const { wt, gitdir } = linked(marked('honest')), pointer = join(wt, '.git'), commondir = join(gitdir, 'commondir');
    rmSync(pointer);
    execFileSync('mkfifo', [pointer]);
    expect(repoIdOf(wt).ok).toBe(false);
    rmSync(pointer);
    writeFileSync(pointer, `gitdir: ${gitdir}\n`);
    expect(repoIdOf(wt)).toEqual(ok('honest'));
    rmSync(commondir);
    execFileSync('mkfifo', [commondir]);
    expect(repoIdOf(wt)).not.toEqual(ok('honest'));
  });

  it('knows a branch checked out in a linked worktree has commits, loose or packed, and tells it from a longer name', () => {
    const repo = marked('born');
    execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'second'], { env: COMMIT_ENV });
    const { wt } = linked(repo);
    execFileSync('git', ['-C', wt, 'checkout', '-q', '-b', 'feat/login']);
    expect(headOf(wt)).toEqual({ branch: 'feat/login', born: true });
    execFileSync('git', ['-C', repo, 'pack-refs', '--all']);
    expect(headOf(wt)).toEqual({ branch: 'feat/login', born: true });
    execFileSync('git', ['-C', wt, 'checkout', '-q', '--orphan', 'feat/log']);
    expect(headOf(wt)).toEqual({ branch: 'feat/log', born: false });
  });

  // S156: a probe's throwaway is cut from the main checkout, never from the task's, whose packages the jail cannot read.
  it('mainCheckoutOf: a linked worktree is its main checkout; the main one is itself', () => {
    const repo = marked('main');
    const { wt } = linked(repo);
    expect(realpathSync(mainCheckoutOf(wt))).toBe(repo);
    expect(mainCheckoutOf(repo)).toBe(repo);
  });

  // A checkout Briefy cuts names a common folder of its own, inside its git dir (`checkout-common.ts`): its repo is the
  // store that holds that git dir, not the folder.
  it('reads a checkout whose commondir names a folder inside its own git dir as the store that holds it', () => {
    const repo = marked('held');
    const { wt, gitdir } = linked(repo);
    mkdirSync(join(gitdir, 'own-common'));
    writeFileSync(join(gitdir, 'commondir'), 'own-common\n');
    expect([repoIdOf(wt), realpathSync(mainCheckoutOf(wt))]).toEqual([ok('held'), repo]);
  });
});

describe('gitUntilExit', () => {
  // A stopped `git add` was answered before it exited, and wrote into the `.git` the stop then took back (init-repo.test.ts).
  it('settles a stopped step as failed once git has exited, and a finished one as done', async () => {
    const stop = new AbortController();
    // `hash-object --stdin` waits on its input for ever: only the stop ends it.
    const waiting = gitUntilExit(tmpdir(), ['hash-object', '--stdin'], stop.signal);
    stop.abort();
    expect((await waiting).ok).toBe(false);
    expect((await gitUntilExit(tmpdir(), ['--version'])).ok).toBe(true);
  });
});
