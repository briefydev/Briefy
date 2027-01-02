import { describe, expect, it } from 'vitest';
import { completeSentences, gitSaid, joinSaid, plainly, refusedSaid } from './sentences.js';

const MAX = 400;

/** Feed deltas one at a time, the way the runner does, and collect what is said. */
const spoken = (deltas: readonly string[]): { readonly said: string[]; readonly rest: string } => {
  const said: string[] = [];
  let buffer = '';
  for (const d of deltas) {
    const r = completeSentences(buffer + d, MAX);
    said.push(...r.done);
    buffer = r.rest;
  }
  return { said, rest: buffer };
};

/** …and the end of the worker's turn, where the runner says whatever is left (`legs.ts` `speech().end`). Every
 *  buffer that holds no boundary reaches the screen through this, not through a guess at the delta's edge. */
const toEnd = (deltas: readonly string[]): readonly string[] => {
  const r = spoken(deltas);
  return [...r.said, ...(r.rest.trim() === '' ? [] : [r.rest.trim()])];
};

describe('whole sentences from stream deltas', () => {
  it('joins the fragments of one sentence and says it once, at its full stop', () => {
    expect(toEnd(['I', "'ll start by loo", 'king at the repo struct', 'ure.'])).toEqual(["I'll start by looking at the repo structure."]);
    expect(toEnd(['Z', 'ero mismatches against a ', 'string-reversal reference over ', '0-200,', '000.'])).toEqual(['Zero mismatches against a string-reversal reference over 0-200,000.']);
    expect(toEnd(['Committed on `', 'briefy/task-33`', ' as `648ad10`.'])).toEqual(['Committed on `briefy/task-33` as `648ad10`.']);
  });

  it('a line break ends a chunk, a stop with whitespace after it ends a sentence, and the boundary rides on the chunk', () => {
    expect(spoken(['first thing\nsecond thi', 'ng'])).toEqual({ said: ['first thing\n'], rest: 'second thing' });
    expect(spoken(['Empty repo. I will build the function. Then test it.'])).toEqual({ said: ['Empty repo. ', 'I will build the function. '], rest: 'Then test it.' });
    // Whatever was said, put end to end, is exactly what the worker wrote — nothing added, nothing dropped.
    const wrote = 'Empty repo.\nI will build the function. Then test it.';
    const r = spoken([wrote]);
    expect([...r.said, r.rest].join('')).toBe(wrote);
  });

  it('never cuts where the worker left no space — the drive\'s own two fragments (row 8)', () => {
    // A delta that stopped at a colon said `**Note:` and opened the next one at `** I deliberately do **not**…`.
    expect(toEnd(['I add **Note:', '** I deliberately do **not** pin what remove takes.'])).toEqual(['I add **Note:** I deliberately do **not** pin what remove takes.']);
    // …and one that stopped inside a line of code cut `(id) => store.remove(id)` out of the middle of it.
    expect(toEnd(['The remover is one expression (`', '(id) => store.remove(id)`, matching `finish`).'])).toEqual(['The remover is one expression (`(id) => store.remove(id)`, matching `finish`).']);
  });

  it('keeps an unfinished tail, and says a long stretch with no boundary as it stands', () => {
    expect(spoken(['reading the ', 'tests'])).toEqual({ said: [], rest: 'reading the tests' });
    // No boundary anywhere and past the cap: said whole, and the word it stops in is finished by the next chunk.
    const long = `${'word'.repeat(MAX / 4 + 1)}s here.`;
    const r = completeSentences(long, MAX);
    expect(r.done).toEqual([long]);
    expect([...r.done, r.rest].join('')).toBe(long);
  });
});

describe('joinSaid', () => {
  it('puts the trimmed boundary back, and leaves fragments that carry their own space alone', () => {
    expect(joinSaid('Reading the tests.', 'I will edit.')).toBe('Reading the tests. I will edit.');
    expect(joinSaid('', 'x')).toBe('x');
    expect(joinSaid('a ', 'b')).toBe('a b');
  });
});

describe('gitSaid — what a tool said, in one line', () => {
  it("keeps git's own reason and drops the command it was echoed behind", () => {
    const dump = 'Command failed: git -C /Users/me/Desktop/f_0 config --local --get user.name\nfatal: --local can only be used inside a git repository\n';
    expect(gitSaid(dump)).toBe('--local can only be used inside a git repository');
    expect(gitSaid('Command failed: git commit\nerror: nothing to commit\n')).toBe('nothing to commit');
  });

  it('never gives a warning as the reason where git said one', () => {
    expect(gitSaid('Command failed: git commit -m x\nwarning: in the working copy of a.txt, LF will be replaced by CRLF\nerror: pathspec x did not match\n')).toBe('pathspec x did not match');
  });

  it('falls back to the first line that is not the command, then to saying the tool did not say why', () => {
    expect(gitSaid('Command failed: gh pr create\nsomething odd happened\n', 'gh')).toBe('something odd happened');
    expect(gitSaid('Command failed: git push\n')).toBe('git did not say why');
    expect(gitSaid('', 'gh')).toBe('gh did not say why');
  });
});

describe('plainly — an error as a person reads it', () => {
  it('keeps the path the error is about, and drops it only where the caller names it already', () => {
    expect(plainly("ENOENT: no such file or directory, open '/w/src/a.ts'")).toBe('no such file or directory: /w/src/a.ts');
    expect(plainly("EACCES: permission denied, scandir '/w'", '/w')).toBe('permission denied');
  });
});

describe('refusedSaid — one way to say a git write that was refused', () => {
  it('says nothing of a write git made, and git’s own reason for one it refused, from a string or an Error', () => {
    const said = (why: string): string => `the ref stays (${why})`;
    expect([refusedSaid({ ok: true }, said), refusedSaid({ ok: false, error: 'fatal: cannot lock ref' }, said), refusedSaid({ ok: false, error: new Error('Command failed: git update-ref\nerror: bad object') }, said)])
      .toEqual(['', 'the ref stays (cannot lock ref)', 'the ref stays (bad object)']);
  });
});
