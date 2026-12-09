import { describe, expect, it } from 'vitest';
import { pastedPath, recoveryLine, recoveryOf } from './recovery.js';

describe('a failure a person can act on', () => {
  // A project Briefy made is said in Finder's words, which no shell takes: the command a person pastes names it from
  // $HOME, quoted, so an apostrophe or a space in its name stays one word (the read of the drop build's third round).
  it('puts a made project in its pasted command from $HOME, never in Finder\u2019s words', () => {
    const home = '/Users/you';
    expect([pastedPath(`${home}/Movies/Briefy/Coffee Cart's Opening`, home), pastedPath(`${home}/Briefy/A "$5" deal`, home), pastedPath('/Volumes/Stick/Reel', home)]).toEqual(['"$HOME/Movies/Briefy/Coffee Cart\'s Opening"', '"$HOME/Briefy/A \\"\\$5\\" deal"', '"/Volumes/Stick/Reel"']);
    const r = recoveryOf('EACCES: permission denied', 'Movies › Briefy › Spring Sale', { command: pastedPath(`${home}/Movies/Briefy/Spring Sale`, home) });
    expect(r.fix).toBe('make it writable — `chmod u+w "$HOME/Movies/Briefy/Spring Sale"` — or pick a folder you own, then try again');
  });

  // The line the owner read on 2026-09-21: node's prefix, the command echoed back, the path cut off.
  const DENIED = 'Command failed: git init -q /Users/you/Desktop/f\n/Users/you/Desktop/f/.git: Permission denied\n';

  it('names the reason in one clause and the way out in one sentence, with the folder as the person sees it', () => {
    const r = recoveryOf(DENIED, '~/Desktop/f');
    expect(r.what).toBe('it is not writable by you');
    expect(r.fix).toBe('make it writable — `chmod u+w ~/Desktop/f` — or pick a folder you own, then try again');
    expect(recoveryLine(r, '~/Desktop/f could not be set up as a repo')).toBe('~/Desktop/f could not be set up as a repo — it is not writable by you. make it writable — `chmod u+w ~/Desktop/f` — or pick a folder you own, then try again');
  });

  it('knows the failures that have one fix each', () => {
    expect(recoveryOf('spawn git ENOENT', '~/f').what).toBe('git is not installed on this machine');
    expect(recoveryOf('fatal: Unable to read current working directory: Operation not permitted', '~/f').fix).toContain('Privacy & Security');
    expect(recoveryOf('EROFS: read-only file system, mkdir', '~/f').what).toBe('it is on a read-only disk');
    expect(recoveryOf('fatal: could not write: No space left on device', '~/f').what).toBe('the disk is full');
    expect(recoveryOf("fatal: detected dubious ownership in repository at '/x'", '~/f').fix).toContain('safe.directory ~/f');
    expect(recoveryOf('Author identity unknown\n*** Please tell me who you are.', '~/f').what).toContain('no name and email');
  });

  it("stands on git's own sentence where the reason is not known, and says the honest way out", () => {
    const r = recoveryOf('Command failed: git -C /x commit\nfatal: index file corrupt\n', '~/x');
    expect(r.what).toBe('index file corrupt');
    expect(r.fix).toBe('fix that, then try again — nothing has been changed');
  });

  it('reads macOS refusing before a plain permission, since its sentence says both', () => {
    expect(recoveryOf('EPERM: operation not permitted, mkdir', '~/f').fix).toContain('System Settings');
  });
});
