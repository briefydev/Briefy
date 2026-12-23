import { describe, expect, it } from 'vitest';
import { hunksOf, placeOf, reversePatch, startsAt, takeBack } from './hunks.js';

const diff = [
  'diff --git a/src/auth.ts b/src/auth.ts',
  '--- a/src/auth.ts',
  '+++ b/src/auth.ts',
  '@@ -10,3 +10,4 @@ export const login = () => {',
  ' const a = 1;',
  '-const old = true;',
  '+const next = true;',
  '+const extra = 2;',
  ' return a;',
  '@@ -30,2 +31,2 @@',
  '-const gone = 1;',
  '+const kept = 1;',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,1 +1,2 @@',
  ' # briefy',
  '+a line',
].join('\n');

describe('hunks', () => {
  it('splits a diff into the pieces you can act on, each knowing its file', () => {
    const hunks = hunksOf(diff);
    expect(hunks.map((h) => `${h.file} +${String(h.added)} -${String(h.removed)}`)).toEqual([
      'src/auth.ts +2 -1',
      'src/auth.ts +1 -1',
      'README.md +1 -0',
    ]);
  });

  it('reverses one hunk and nothing else, so rejecting a line is a patch git can apply', () => {
    const [first] = hunksOf(diff);
    if (!first) throw new Error('no hunk');
    const back = reversePatch(first);
    expect(back).toContain('+const old = true;');
    expect(back).toContain('-const next = true;');
    // The sides of the header swap, because the patch now runs the other way.
    expect(back).toContain('@@ -10,4 +10,3 @@');
    // Context is untouched, and no other hunk is in it.
    expect(back).toContain(' const a = 1;');
    expect(back).not.toContain('kept = 1');
  });

  // Task row 112: a hunk that made a whole file was taken back as an empty file left standing.
  it('takes back a whole new file by removing it, and a whole removed file by bringing it back', () => {
    const made = { index: 0, file: 'app.js', header: '@@ -0,0 +1,2 @@', lines: ['+a', '+b'], added: 2, removed: 0 };
    expect(reversePatch(made).split('\n').slice(0, 3)).toEqual(['--- a/app.js', '+++ /dev/null', '@@ -1,2 +0,0 @@']);
    const gone = { ...made, header: '@@ -1,2 +0,0 @@', lines: ['-a', '-b'], added: 0, removed: 2 };
    expect(reversePatch(gone).split('\n').slice(0, 3)).toEqual(['--- /dev/null', '+++ b/app.js', '@@ -0,0 +1,2 @@']);
  });

  it('names a removed file by its old side, a file git gave no name by none, and keeps the no-newline note', () => {
    const hunks = hunksOf([
      'diff --git a/kept.ts b/kept.ts', '--- a/kept.ts', '+++ b/kept.ts', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b', '\\ No newline at end of file',
      'diff --git a/gone.ts b/gone.ts', '--- a/gone.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-x',
    ].join('\n'));
    expect(hunks.map((h) => [h.file, h.lines, h.added, h.removed])).toEqual([
      ['kept.ts', ['-a', '\\ No newline at end of file', '+b', '\\ No newline at end of file'], 1, 1],
      ['gone.ts', ['-x'], 0, 1],
    ]);
  });

  it('reads where a hunk starts on the side a finding counts in', () => {
    // The two sides deliberately differ. `results.ts` builds a reject message's `file:line` from this number and
    // `handlers.ts` the review pane's `at`, and both mean the line in the file **after** the change — so it is
    // the `+` start, not the `-` one. A header whose sides happen to match cannot tell the two apart, which is
    // how this went untested: its only assertion used to be a side effect of a hunk at `-10 +10`.
    const moved = hunksOf(['--- a/a.ts', '+++ b/a.ts', '@@ -10,3 +20,4 @@', ' const a = 1;', '+const b = 2;'].join('\n'));
    const [hunk] = moved;
    if (!hunk) throw new Error('no hunk');
    expect(startsAt(hunk)).toBe(20);
    // A header it cannot read is 0 rather than NaN — the caller prints this number into a message.
    expect(startsAt({ index: 0, file: '', header: 'not a header', lines: [], added: 0, removed: 0 })).toBe(0);
  });

  it('takes back the hunk that is what you were looking at, and none once it is not in the diff', () => {
    const [, second] = hunksOf(diff);
    if (!second) throw new Error('no hunk');
    expect(takeBack(diff, { file: second.file, lines: second.lines })).toEqual({ file: 'src/auth.ts', at: 31, patch: reversePatch(second) });
    // The same lines in another file, or one line short, are not that hunk.
    expect(takeBack(diff, { file: 'README.md', lines: second.lines })).toBeNull();
    expect(takeBack(diff, { file: second.file, lines: second.lines.slice(1) })).toBeNull();
  });
});

describe('where a finding is', () => {
  it('is said as its line, its file alone, or the whole change', () => {
    expect([{ path: 'src/a.ts', line: 12 }, { path: 'src/a.ts', line: 0 }, { path: '', line: 0 }].map(placeOf)).toEqual(['src/a.ts:12', 'src/a.ts', 'the whole change']);
  });
});
