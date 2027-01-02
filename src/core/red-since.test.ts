// One verdict for a red check against the same check on the tree before the work: new, before, or could not tell.
import { describe, expect, it } from 'vitest';
import { failureKey, placed, redSince, type RedRun } from './red-since.js';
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
    expect(redSince(fewer, run(['adds']))).toEqual({ kind: 'unread', why: SINCE_CUT, then: run(['adds']).evidence.trim() });
  });

  it('is before by words only for the same whole output and the same exit status', () => {
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module x'))).toEqual({ kind: 'before', old: [], by: 'words' });
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module x', { exit: 2 }))).toEqual({ kind: 'unread', why: 'the two runs printed the same, but one exited with 1 and the other with 2', then: 'ImportError: no module x' });
    expect(redSince(said('ImportError: no module x', { exit: null }), said('ImportError: no module x'))).toEqual({ kind: 'unread', why: 'the two runs printed the same, but one exited with no exit code and the other with 1', then: 'ImportError: no module x' });
  });

  it('is unread where the outputs differ, or where a run was cut and kept no whole output', () => {
    expect(redSince(said('ImportError: no module x'), said('ImportError: no module y'))).toEqual({ kind: 'unread', why: SINCE_DIFFERS, then: 'ImportError: no module y' });
    const cut: RedRun = { ok: false, exit: 1, evidence: 'ImportError: no module x' };
    expect(redSince(cut, said('ImportError: no module x'))).toEqual({ kind: 'unread', why: SINCE_CUT, then: 'ImportError: no module x' });
  });

  it('keeps the before-run’s own last ten lines on an unread verdict, for the worker to compare', () => {
    const long = Array.from({ length: 14 }, (_, i) => `line ${String(i + 1)}`).join('\n');
    const then = said(`${long}\nImportError: no module y`, { words: `${long}\nImportError: no module y` });
    const since = redSince(said('ImportError: no module x'), then);
    expect(since?.kind === 'unread' ? since.then.split('\n') : []).toEqual([...Array.from({ length: 9 }, (_, i) => `line ${String(i + 6)}`), 'ImportError: no module y']);
  });
});

describe('the key a failed round is compared on', () => {
  const NOT_FOUND = 'key of the block: module not found', WRONG = 'key of the block: expected 1 to be 2';
  /** A red naming one case, the key of the block under it, and how many failed in all. */
  const red = (key: string, count: number): RedRun & { readonly name: string; readonly caseKeys: readonly (readonly [string, string])[] } =>
    ({ name: 'test', ok: false, evidence: ` FAIL  a.test.ts > adds${counted(count, 1)}`, caseKeys: key === '' ? [] : [['a.test.ts > adds', key]] });
  it.each([
    { before: 'passed', since: { kind: 'new', new: ['a.test.ts > adds'], old: [], by: 'run' } },
    { before: 'failed', since: { kind: 'new', new: ['a.test.ts > adds'], old: ['a.test.ts > takes'], by: 'names' } },
  ] as const)('is each new failure by name with the key of its block, where the before-run $before', ({ since }) => {
    const told = [{ name: 'test', since }];
    // The same test failing another way is progress; the same block with only the count moved is the same failure.
    expect(failureKey([red(NOT_FOUND, 1)], told)).not.toBe(failureKey([red(WRONG, 1)], told));
    expect(failureKey([red(WRONG, 2)], told)).toBe(failureKey([red(WRONG, 3)], told));
    // No block known under a new case: the check's words, as with no verdict.
    expect(failureKey([red('', 2)], told)).not.toBe(failureKey([red('', 3)], told));
    expect(failureKey([red(WRONG, 2)])).not.toBe(failureKey([red(WRONG, 3)]));
  });
  it('leaves out a check of which nothing new is known: not told apart from its red before, or only past its time', () => {
    expect(failureKey([red(WRONG, 1)], [{ name: 'test', since: { kind: 'unread', why: SINCE_DIFFERS, then: '' } }])).toBe('');
    expect(failureKey([{ ...red(WRONG, 1), timedOut: true }])).toBe('');
  });
});

describe('where a round placed each red check', () => {
  const red = (name: string, more: object = {}): { readonly name: string; readonly ok: false; readonly evidence: string } => ({ name, ok: false, evidence: '', ...more });
  const base = {
    red: [{ name: 'lint', by: 'words' as const }, { name: 'a', by: 'names' as const }, { name: 'b', by: 'run' as const }],
    since: [{ name: 'test', since: { kind: 'new' as const, new: ['x'], old: [], by: 'names' as const } }, { name: 'e2e', since: { kind: 'unread' as const, why: SINCE_DIFFERS, then: '' } }, { name: 'c', since: { kind: 'new' as const, new: ['y'], old: [], by: 'run' as const } }],
  };
  it('names every red check once: new, before with how and whether set apart, not told apart, only late, or no verdict', () => {
    expect(placed([red('test'), red('lint'), red('e2e'), red('slow', { timedOut: true }), red('types'), { name: 'ok', ok: true, evidence: '' }], [], base, ['lint'])).toEqual([
      { name: 'test', since: 'new', by: 'names' }, { name: 'lint', since: 'before', by: 'words', apart: true }, { name: 'e2e', since: 'unread' }, { name: 'slow', since: 'late' }, { name: 'types', since: 'none' },
    ]);
  });
  it.each([
    ['a new failure in one', ['a', 'c'], { since: 'new', by: 'run' }],
    ['no verdict for one, and none new', ['a', 'gone'], { since: 'none' }],
    ['all before, by the weakest evidence', ['a', 'b'], { since: 'before', by: 'run' }],
    ['before beside not told apart', ['a', 'e2e'], { since: 'unread' }],
  ] as const)('places a row speaking for the task’s own checks as they are: %s', (_what, speaksFor, as) => {
    expect(placed([red('own', { speaksFor })], speaksFor.map((n) => red(n)), base, [])).toEqual([{ name: 'own', ...as }]);
  });
});
