import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dropElsewhere, dropFrom, dropped, keepDropped, keepLarge, mentionsFor } from './drop.js';

const REAL = new Set(['/Users/me/repo/src/a.ts', '/Users/me/repo/a.ts', '/Users/me/repo/my file.txt', '/Users/me/repo/b.ts', '/Users/me/repo/notes (old).md']);
const exists = (p: string): boolean => REAL.has(p);

describe('a dropped file', () => {
  // F-e39 ledger: src/evals/e39/run.ts DROPS, e39-01/§12 phase 0 (638dad3f4, 2026-08-28).
  // Every original name/text/want -> src/ui/drop.test.ts / "a dropped file" / "e39-01 / §12 phase 0 / %s".
  // Original existence fixture stays separate from REAL above: spaces, multiple paths and the non-path twin.
  // Remove only the duplicate dropped(text, exists).paths judge; all five recordings survive unchanged.
  const recorded = new Set(['/tmp/a file.ts', '/tmp/one.ts', '/tmp/two.ts']);
  it.each<[string, string, readonly string[]]>([
    ['Ghostty types an escaped path', '/tmp/a\\ file.ts', ['/tmp/a file.ts']],
    ['Terminal.app quotes it', "'/tmp/a file.ts'", ['/tmp/a file.ts']],
    ['a file:// URL', 'file:///tmp/a%20file.ts', ['/tmp/a file.ts']],
    ['two paths at once', '/tmp/one.ts /tmp/two.ts', ['/tmp/one.ts', '/tmp/two.ts']],
    ['a sentence that is not a path', 'have a look at the router', []],
  ])('e39-01 / §12 phase 0 / %s', (_name, text, want) => {
    expect(dropped(text, (path) => recorded.has(path)).paths).toEqual(want);
  });

  it('reads an escaped path, the way a terminal types it', () => {
    expect(dropped('/Users/me/repo/my\\ file.txt', exists).paths).toEqual(['/Users/me/repo/my file.txt']);
    expect(dropped('/Users/me/repo/notes\\ \\(old\\).md', exists).paths).toEqual(['/Users/me/repo/notes (old).md']);
  });
  it('reads two files as two, and one path with spaces as one', () => {
    expect(dropped('/Users/me/repo/a.ts /Users/me/repo/b.ts', exists).paths).toEqual(['/Users/me/repo/a.ts', '/Users/me/repo/b.ts']);
    expect(dropped('/Users/me/repo/my file.txt', exists).paths).toEqual(['/Users/me/repo/my file.txt']);
  });
  it('reads a file:// URL and a quoted path', () => {
    expect(dropped('file:///Users/me/repo/my%20file.txt', exists).paths).toEqual(['/Users/me/repo/my file.txt']);
    expect(dropped('"/Users/me/repo/a.ts"', exists).paths).toEqual(['/Users/me/repo/a.ts']);
  });
  it('is not a drop when the text names nothing that exists', () => {
    expect(dropped('add a LICENSE and mention it in the README', exists).paths).toEqual([]);
    expect(dropped('/Users/me/repo/gone.ts', exists).paths).toEqual([]);
    expect(dropped('/Users/me/repo/a.ts and something else', exists).paths).toEqual([]);
    expect(dropped('', exists).paths).toEqual([]);
  });
  it('enters the draft as the mention the front already understands, relative to the repo', () => {
    expect(mentionsFor(['/Users/me/repo/src/a.ts', '/elsewhere/b.ts'], '/Users/me/repo')).toBe('@src/a.ts @/elsewhere/b.ts ');
    // The two spellings of /tmp are one place: git says /private/tmp, the terminal types /tmp (R27 session).
    expect(mentionsFor(['/tmp/demo/readme.md'], '/private/tmp/demo')).toBe('@readme.md ');
  });
  // The line reaches the model and the phone, and a home's own path names its owner — so a file under home is spelled
  // from it, and where no project is open every file is.
  it('spells a file under home from home, and every file so where the folder is no project', () => {
    expect(mentionsFor(['/Users/me/Downloads/my clip.mov', '/Users/me/repo/a.ts', '/Volumes/STICK/b.mov'], '/Users/me/repo', '/Users/me')).toBe('@"~/Downloads/my clip.mov" @a.ts @/Volumes/STICK/b.mov ');
    expect(mentionsFor(['/Users/me/Downloads/a.mov', '/Users/me/notes.txt'], '', '/Users/me')).toBe('@~/Downloads/a.mov @~/notes.txt ');
    // Quoted where the path has a space, the form the installed CLI reads whole; one that holds a `"` stays as it was.
    expect(mentionsFor(['/Users/me/say "hi" now.png'], '', '/Users/me')).toBe('@~/say "hi" now.png ');
  });
  // The review of 2026-11-29: every folder git had never seen spelled its drops from home, so a folder that becomes a repo
  // itself had its own `notes.md` named `~/code/site/notes.md` in the brief. Only where a project starts is every file so.
  it('spells drops from home only where work starts a project, and a folder’s own files short everywhere else', () => {
    const starts = (folder: string): boolean => folder === '/Users/me';
    expect(dropFrom({ repo: '', folder: '/Users/me' }, starts)).toBe('');
    expect(dropFrom({ repo: '', folder: '/Users/me/code/site' }, starts)).toBe('/Users/me/code/site');
    expect(dropFrom({ repo: '/Users/me/code/app', folder: '/Users/me/code/app' }, starts)).toBe('/Users/me/code/app');
    expect(mentionsFor(['/Users/me/code/site/notes.md'], dropFrom({ repo: '', folder: '/Users/me/code/site' }, starts), '/Users/me')).toBe('@notes.md ');
  });
});

describe('a very large paste (2026-12-13)', () => {
  it('is kept as a file, a picture’s pasted bytes as the picture, and a paste of any usual size stays text', () => {
    const home = mkdtempSync('/tmp/briefy-home-');
    const long = 'a long log line\n'.repeat(10_000), bytes = `\u0089PNG${'\u00ff\u0000x'.repeat(40_000)}`;
    const [text, picture, small] = [long, encodeURIComponent(bytes), 'a few lines\n'.repeat(100)].map(keepLarge(home));
    const kept = [text, picture].map((at) => readFileSync(at ?? ''));
    rmSync(home, { recursive: true, force: true });
    expect([text?.startsWith(join(home, 'drops')), kept[0]?.toString() === long]).toEqual([true, true]);
    expect([picture?.endsWith('.png'), kept[1]?.equals(Buffer.from(bytes, 'latin1')), small]).toEqual([true, true, null]);
  });
});

// Two kept in one millisecond each get their own file: the second never writes over the first (`free-name.ts`).
it('keeps two large pastes of one millisecond apart', () => {
  const home = mkdtempSync('/tmp/briefy-home-'), now = vi.spyOn(Date, 'now').mockReturnValue(1);
  try {
    const first = keepLarge(home)('first paste\n'.repeat(20_000)) ?? '', second = keepLarge(home)('second paste\n'.repeat(20_000)) ?? '';
    expect([first === second, readFileSync(first, 'utf8').startsWith('first'), readFileSync(second, 'utf8').startsWith('second')]).toEqual([false, true, true]);
  } finally {
    now.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

describe('keepDropped (2026-09-24)', () => {
  it('copies a picture dropped from a folder that empties itself — a screenshot\'s thumbnail — under the home at the drop', () => {
    // macOS takes the thumbnail's file away seconds after the drag, before the line is sent.
    const passing = mkdtempSync('/tmp/briefy-drop-');
    const home = mkdtempSync('/tmp/briefy-home-');
    try {
      const shot = join(passing, 'Screenshot 2026-09-23 at 11.26.01 PM.png');
      writeFileSync(shot, 'png');
      const kept = keepDropped(home)(shot);
      expect(kept.startsWith(join(home, 'drops'))).toBe(true);
      expect(kept.endsWith('Screenshot 2026-09-23 at 11.26.01 PM.png')).toBe(true);
      rmSync(shot);
      expect(readFileSync(kept, 'utf8')).toBe('png');
      expect(keepDropped(home)('/Users/me/Desktop/shot.png')).toBe('/Users/me/Desktop/shot.png');
      expect(keepDropped(home)(join(passing, 'notes.txt'))).toBe(join(passing, 'notes.txt'));
    } finally {
      rmSync(passing, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// `briefy --host`: the daemon is on another machine, so a file dropped here is said, never mentioned — and the text
// stands as it arrived, so nothing typed is lost.
describe('a drop with the daemon on another machine', () => {
  it('says the files are here and leaves the text to the draft; text that names no file says nothing', () => {
    const said: string[] = [];
    const say = (t: string): void => {
      said.push(t);
    };
    expect(dropElsewhere('/Users/me/repo/a.ts', { exists, say, target: 'box' })).toBe(false);
    expect(dropElsewhere('/Users/me/repo/a.ts /Users/me/repo/b.ts', { exists, say, target: 'box' })).toBe(false);
    expect(dropElsewhere('fix the login', { exists, say, target: 'box' })).toBe(false);
    expect(said).toEqual([
      'that file is on this machine, and Briefy’s background service runs on box — copy it there (scp) and mention the path there',
      'those 2 files are on this machine, and Briefy’s background service runs on box — copy them there (scp) and mention the path there',
    ]);
  });
});
