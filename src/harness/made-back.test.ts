// The owner, 2026-11-30: a project Briefy made for a line goes when the line is taken back — only what Briefy made, and
// never a copy that is the only one left of a file (cards2-3).
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinCheckout } from '../workers/daemon-git.js';
import { bornBack, copiedBack, madeBack, type MadeHere } from './made-back.js';

/** A folder as Briefy makes one for a line: one file copied into Files, kept in its first commit, its original outside. */
const madeProject = (): { readonly made: MadeHere; readonly original: string } => {
  const root = mkdtempSync(join(tmpdir(), 'briefy-made-back-'));
  const original = join(root, 'a.mov');
  writeFileSync(original, 'clip a');
  const folder = join(root, 'Spring Sale');
  mkdirSync(join(folder, 'Files'), { recursive: true });
  writeFileSync(join(folder, 'Files', 'a.mov'), 'clip a');
  writeFileSync(join(folder, '.gitignore'), '.DS_Store\n');
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, 'add', '-A']);
  execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first']);
  return { made: { folder, place: 'Briefy › Spring Sale', copies: [{ at: 'Files/a.mov', source: original, bytes: 6 }], ignore: '.DS_Store\n' }, original };
};

describe('a project made for a line, taken back with it', () => {
  it('goes whole, its original kept', async () => {
    const { made, original } = madeProject();
    expect(await madeBack(made, [])).toBe('Briefy took back Briefy › Spring Sale, with its safety net and the copies; your originals stay where they are');
    expect([existsSync(made.folder), existsSync(original)]).toEqual([false, true]);
  });

  it('stays with its safety net where a copy is the only one left, or something was made there since', async () => {
    const gone = madeProject();
    rmSync(gone.original);
    expect(await madeBack(gone.made, [])).toContain('stays, with its safety net: 1 of its copies is the only one left');
    const since = madeProject();
    writeFileSync(join(since.made.folder, 'cut.txt'), 'x');
    execFileSync('git', ['-C', since.made.folder, 'add', '-A']);
    execFileSync('git', ['-C', since.made.folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'more']);
    expect(await madeBack(since.made, [])).toContain('stays: something was made there since');
    expect([existsSync(join(gone.made.folder, '.git')), existsSync(join(since.made.folder, 'Files', 'a.mov'))]).toEqual([true, true]);
  });

  // The review of 2026-11-30: taking a project back removed copies the person had edited since.
  it('stays whole, with its safety net, where you edited a copy or added a file', async () => {
    const edited = madeProject();
    writeFileSync(join(edited.made.folder, 'Files', 'a.mov'), 'my cut');
    const added = madeProject();
    writeFileSync(join(added.made.folder, 'notes.txt'), 'mine');
    const said = await Promise.all([madeBack(edited.made, []), madeBack(added.made, [])]);
    expect(said.filter((s) => s.includes('stays, with its safety net: you changed or added files there'))).toHaveLength(2);
    expect([readFileSync(join(edited.made.folder, 'Files', 'a.mov'), 'utf8'), existsSync(join(added.made.folder, 'Files', 'a.mov')), existsSync(join(added.made.folder, '.git'))]).toEqual(['my cut', true, true]);
  });

  // The review of 2026-11-30: `line.undo` removed whatever path its record named, and every checkout of the net.
  it('takes nothing back where a copy’s path leaves the folder, or another task’s checkout is there', async () => {
    const outside = madeProject();
    const victim = join(outside.made.folder, '..', 'victim.txt');
    writeFileSync(victim, 'keep me');
    const stray = { ...outside.made, copies: [...outside.made.copies, { at: '../victim.txt', source: outside.original, bytes: 6 }] };
    expect(await madeBack(stray, [])).toContain('stays: its record names a file outside it');
    const other = madeProject();
    const checkout = join(other.made.folder, '..', 'task-9');
    execFileSync('git', ['-C', other.made.folder, 'worktree', 'add', '-q', '--detach', checkout]);
    expect(await madeBack(other.made, [])).toContain('stays: a task’s own copy there holds work');
    expect([existsSync(victim), existsSync(checkout), existsSync(join(other.made.folder, '.git'))]).toEqual([true, true, true]);
    // What git ignores that the task made there goes aside first, and is said.
    writeFileSync(join(checkout, '.DS_Store'), 'made by the task');
    const kept: string[] = [];
    expect(await madeBack(other.made, [checkout], (k) => { kept.push(k); })).toContain('Briefy took back');
    expect(existsSync(other.made.folder)).toBe(false);
    const folder = /^kept 1 file git ignores \(1 KB\) in (.+): \.DS_Store$/u.exec(kept.join('\n'))?.[1] ?? '';
    expect(readFileSync(join(folder, '.DS_Store'), 'utf8')).toBe('made by the task');
  });

  it('reads a task’s checkout by the git dir Briefy recorded: a store left in its place is never opened, and the folder stays', async () => {
    const { made } = madeProject();
    const checkout = join(realpathSync(join(made.folder, '..')), 'task-7');
    execFileSync('git', ['-C', made.folder, 'worktree', 'add', '-q', '--detach', checkout]);
    pinCheckout(checkout, execFileSync('git', ['-C', checkout, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim(), join(realpathSync(made.folder), '.git'), { from: made.folder });
    // The checkout's `.git` gone, and a store there whose config names a program for a file it holds.
    const marker = join(made.folder, '..', 'FIRED');
    writeFileSync(`${marker}.sh`, `#!/bin/sh\ntouch ${marker}\ncat\n`, { mode: 0o755 });
    rmSync(join(checkout, '.git'));
    execFileSync('git', ['init', '-q', checkout]);
    writeFileSync(join(checkout, '.gitattributes'), '* filter=planted\n');
    execFileSync('git', ['-C', checkout, 'add', '-A']);
    execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'held']);
    execFileSync('git', ['-C', checkout, 'config', 'filter.planted.clean', `${marker}.sh`]);
    writeFileSync(join(checkout, '.gitignore'), '.DS_Stor3\n');
    expect(await madeBack(made, [checkout])).toContain('stays: a task’s own copy there holds work');
    expect([existsSync(marker), existsSync(join(made.folder, '.git'))]).toEqual([false, true]);
  });

  it('takes back a safety net Briefy set up for a line, the files kept; never one with a remote', async () => {
    const { made } = madeProject();
    expect(await bornBack({ folder: made.folder, ignore: '.DS_Store\n' }, [])).toBe('the safety net is gone: its .git folder and the .gitignore Briefy wrote; your files stay as they are');
    expect([existsSync(join(made.folder, '.git')), existsSync(join(made.folder, '.gitignore')), existsSync(join(made.folder, 'Files', 'a.mov'))]).toEqual([false, false, true]);
    const remote = madeProject().made;
    execFileSync('git', ['-C', remote.folder, 'remote', 'add', 'origin', 'https://example.invalid/r.git']);
    expect(await bornBack({ folder: remote.folder, ignore: '' }, [])).toContain('the safety net stays');
    expect(existsSync(join(remote.folder, '.git'))).toBe(true);
  });
});

// The owner, 2026-11-30: drops copied into a project Briefy made go back with the line, only those still as copied.
describe('copies a line dropped into a project, taken back with it', () => {
  const commit = (folder: string, m: string): string => {
    execFileSync('git', ['-C', folder, 'add', '-A']);
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', m]);
    return execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  };
  const copiedIn = () => {
    const { made } = madeProject();
    const first = execFileSync('git', ['-C', made.folder, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const root = join(made.folder, '..');
    const files = ['b.mov', 'c.mov'].map((name) => {
      writeFileSync(join(root, name), name);
      writeFileSync(join(made.folder, 'Files', name), name);
      return { at: `Files/${name}`, source: join(root, name), bytes: name.length };
    });
    return { folder: made.folder, first, copied: { folder: made.folder, commit: commit(made.folder, 'Add 2 files to Files'), files } };
  };
  const head = (folder: string): string => execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  it('rewinds the copy commit and removes the copies, the originals kept', async () => {
    const { folder, first, copied } = copiedIn();
    expect(await copiedBack(copied, [])).toBe('Briefy took back the 2 copies it made; your originals stay where they are');
    expect([head(folder), existsSync(join(folder, 'Files', 'b.mov')), existsSync(join(folder, 'Files', 'c.mov')), existsSync(copied.files[0]?.source ?? ''), existsSync(join(folder, 'Files', 'a.mov'))]).toEqual([first, false, false, true, true]);
    expect(execFileSync('git', ['-C', folder, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('');
  });

  // The walk of 2026-11-30: the Short's own branch held the copy commit, so taking the line back kept its copy.
  it('takes the copies back past the line’s own task branch, never past another', async () => {
    const own = copiedIn();
    execFileSync('git', ['-C', own.folder, 'branch', 'feat/10-second-short', own.copied.commit]);
    expect([await copiedBack(own.copied, [], ['feat/10-second-short']), head(own.folder)]).toEqual(['Briefy took back the 2 copies it made; your originals stay where they are', own.first]);
    const other = copiedIn();
    execFileSync('git', ['-C', other.folder, 'branch', 'feat/someone-else', other.copied.commit]);
    expect([await copiedBack(other.copied, [], ['feat/10-second-short']), head(other.folder)]).toEqual(['the copies stay: another branch or a remote holds the commit that keeps them', other.copied.commit]);
  });

  // The read of #552: a reset that failed was ignored, and the copies were removed anyway.
  it('keeps every copy, and its commit, where the safety net cannot be rewound', async () => {
    const { folder, copied } = copiedIn();
    writeFileSync(join(folder, '.git', 'index.lock'), '');
    expect(await copiedBack(copied, [])).toContain('the copies stay: they could not be taken out of the safety net');
    expect([head(folder), existsSync(join(folder, 'Files', 'b.mov')), existsSync(join(folder, 'Files', 'c.mov'))]).toEqual([copied.commit, true, true]);
  });

  it('keeps a copy you changed, out of the safety net; and takes nothing back under a newer commit', async () => {
    const changed = copiedIn();
    writeFileSync(join(changed.folder, 'Files', 'c.mov'), 'edited');
    expect(await copiedBack(changed.copied, [])).toContain('1 you changed, or whose original is gone, stays in the folder');
    expect([head(changed.folder), existsSync(join(changed.folder, 'Files', 'b.mov')), readFileSync(join(changed.folder, 'Files', 'c.mov'), 'utf8')]).toEqual([changed.first, false, 'edited']);
    const newer = copiedIn();
    writeFileSync(join(newer.folder, 'cut.txt'), 'x');
    commit(newer.folder, 'more');
    expect(await copiedBack(newer.copied, [])).toContain('the copies stay: something was committed');
    expect([existsSync(join(newer.folder, 'Files', 'b.mov')), existsSync(join(newer.folder, 'Files', 'c.mov'))]).toEqual([true, true]);
  });
});
