// One verdict for a red check against the same check on the tree before the work: new, before, or could not tell.
import { describe, expect, it } from 'vitest';
import { redSince, type RedRun } from './red-since.js';
import { SINCE_CUT, SINCE_DIFFERS } from './words.js';

const counted = (failed: number, passed: number): string => `\n Test Files  1 failed (1)\n      Tests  ${String(failed)} failed | ${String(passed)} passed (${String(failed + passed)})`;
/** A vitest run naming each failed case, with `passed` more that passed. */
const run = (cases: readonly string[], passed = 2): RedRun => ({ ok: false, exit: 1, evidence: `${cases.map((c) => ` FAIL  a.test.ts > ${c}`).join('\n')}${counted(cases.length, passed)}` });
const said = (words: string, more: Partial<RedRun> = {}): RedRun => ({ ok: false, exit: 1, evidence: words, digest: `key of ${words}`, ...more });
const GREEN: RedRun = { ok: true, exit: 0, evidence: 'Tests  3 passed (3)' };

describe('a red check read against the tree before the work', () => {
  it('is nothing to read where it passed', () => {
    expect(redSince(GREEN, run(['adds']))).toBeNull();
  });

  it('is all new where the before-run passed, named where the run named them', () => {
    expect(redSince(run(['adds', 'takes']), GREEN)).toEqual({ kind: 'new', new: ['a.test.ts > adds', 'a.test.ts > takes'], old: [], by: 'run' });
    expect(redSince(said('Traceback: boom'), GREEN)).toEqual({ kind: 'new', new: [], old: [], by: 'run' });
  });

  it('is before by names where every failure failed there too, the old ones named', () => {
    expect(redSince(run(['adds']), run(['adds']))).toEqual({ kind: 'before', old: ['a.test.ts > adds'], by: 'names' });
  });

  it('is new by names for one more failure, naming it apart from the old', () => {
    expect(redSince(run(['adds', 'takes']), run(['adds']))).toEqual({ kind: 'new', new: ['a.test.ts > takes'], old: ['a.test.ts > adds'], by: 'names' });
  });

  it('says short where fewer tests ran than before, as the names alone do not show the rest', () => {
    expect(redSince(run(['adds'], 0), run(['adds'], 2))).toEqual({ kind: 'before', old: ['a.test.ts > adds'], by: 'names', short: true });
  });

  it('does not go by names a run counted more failures than it named', () => {
    const fewer: RedRun = { ...run(['adds']), evidence: ` FAIL  a.test.ts > adds${counted(2, 1)}` };
    expect(redSince(fewer, run(['adds']))).toEqual({ kind: 'unread', why: SINCE_CUT });
  });

  it('is before by words only for the same whole output and the same exit status', () => {
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module x'))).toEqual({ kind: 'before', old: [], by: 'words' });
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module x', { exit: 2 }))).toEqual({ kind: 'unread', why: 'the two runs printed the same, but one exited with 1 and the other with 2' });
    expect(redSince(said('ImportError: no module x', { exit: null }), said('ImportError: no module x'))).toEqual({ kind: 'unread', why: 'the two runs printed the same, but one exited with no exit code and the other with 1' });
  });

  it('is unread where the outputs differ, or where a run was cut and kept no whole output', () => {
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module y'))).toEqual({ kind: 'unread', why: SINCE_DIFFERS });
    const cut: RedRun = { ok: false, exit: 1, evidence: 'ImportError: no module x' };
    expect(redSince(cut, said('ImportError: no module x'))).toEqual({ kind: 'unread', why: SINCE_CUT });
  });
});
