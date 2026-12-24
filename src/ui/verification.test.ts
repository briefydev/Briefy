// What a task's checks said, in the one line under its summary (the owner, 2026-11-27: "check what would be best here").
import { describe, expect, it } from 'vitest';
import { RAN_NOTHING } from '../core/words.js';
import { checksLine, evidenceCells, evidenceSplit, executionFor, type Verified, type VerifiedCheck } from './verification.js';

const check = (name: string, over: Partial<VerifiedCheck> = {}): VerifiedCheck => ({ name, ok: true, evidence: '', rule: '', ...over });
const verdict = (checks: readonly VerifiedCheck[], passed = true): Verified => ({ type: 'task.verified', taskId: '7', passed, checks: [...checks], seq: 1, at: 1, repo: '' });

describe('the line that says what a task’s checks said', () => {
  // Live, 2026-11-27: `npm test` passed 11 tests, and the detail under the summary read `none recorded` three times.
  it('names each check with its mark and its runner’s own count', () => {
    const said = checksLine(verdict([check('test', { evidence: 'ℹ tests 11\nℹ pass 11\nℹ fail 0' }), check('lint')]));
    expect(said).toBe('checks  ✓ test 11 passed · ✓ lint');
  });

  it('says what failed first, then what did not run, then what passed', () => {
    const red = check('test', { ok: false, evidence: 'tests: 2 failed, 9 passed\nAssertionError: expected 1 to be 2' });
    const idle = check('build', { ungated: true, evidence: `${RAN_NOTHING}: no test files found` });
    expect(checksLine(verdict([check('lint'), idle, red], false))).toBe('checks  ✗ test 2 failed, 9 passed · ○ build not run · ✓ lint');
  });

  // A check's output is its own: one that ran and printed these words first still passed, or still failed.
  it('reads whether a check ran from the verdict’s fields, never from the words its output begins with', () => {
    const said = ['not run: 3 optional suites', 'did not run 2 rules', 'not applicable — skipped 1', `${RAN_NOTHING} new`];
    for (const evidence of said) {
      expect(checksLine(verdict([check('lint', { evidence }), check('types', { ok: false, evidence })], false))).toBe('checks  ✗ types · ✓ lint');
    }
    expect(checksLine(verdict([check('a', { ungated: true, evidence: 'clean' }), check('b', { ok: false, notChecked: true, evidence: 'clean' })]))).toBe('checks  ○ a not run · ○ b not run');
  });

  it('marks a check that only noted something as a note, and counts it as no pass', () => {
    const note = check('proven', { warning: true, evidence: 'warning: no check .briefy.json declares ran on this change' });
    const plain = ['a', 'b', 'c', 'd'].map((name) => check(name));
    expect(checksLine(verdict([...plain, note]))).toBe('checks  △ proven noted · ✓ 4 more in Checks');
    // A run that passed with a caveat keeps its count under the note's mark.
    expect(checksLine(verdict([check('test', { warning: true, evidence: 'ℹ pass 11\nℹ fail 0' })]))).toBe('checks  △ test 11 passed, noted');
    // Red once and green again: the words kept are the red run's, and its counts are not this pass's.
    expect(checksLine(verdict([check('test', { warning: true, evidence: 'warning: flaky — red on run 1, green on run 2. Run 1 said:\nℹ pass 10\nℹ fail 1' })]))).toBe('checks  △ test noted');
    // One that failed or never ran is that first.
    expect(checksLine(verdict([{ ...note, ok: false }], false))).toBe('checks  ✗ proven');
    expect(checksLine(verdict([check('build', { warning: true, ungated: true, evidence: `${RAN_NOTHING}: no files` })]))).toBe('checks  ○ build not run');
    expect(evidenceCells('checks  △ proven noted').map((cell) => [cell.ink, cell.text])).toEqual([['t3', 'checks  '], ['warn', '△'], ['t3', ' proven noted']]);
  });

  // Live, 2026-11-27: seven checks passed and the line read `7 checks passed`, with the test count behind it.
  it('counts the passes past three, keeps a counted test run by name, and says so where no check stood behind the change', () => {
    const plain = ['a', 'b', 'c', 'd'].map((name) => check(name));
    expect(checksLine(verdict(plain))).toBe('checks  ✓ all 4 passed in Checks');
    expect(checksLine(verdict([...plain, check('test', { evidence: 'ℹ pass 5\nℹ fail 0' })]))).toBe('checks  ✓ test 5 passed · ✓ 4 more in Checks');
    expect(checksLine(verdict([]))).toBe('checks  ○ none ran');
    // A pass that kept a file is named with it, however many plain passes stand beside it: the file is the work.
    const render = check('render', { kept: [{ path: 'out/final.mp4', sha256: '1a2b3c4d5e6f'.padEnd(64, '0'), bytes: 45_484 }] });
    expect(checksLine(verdict([...plain, render]))).toBe('checks  ✓ render kept out/final.mp4 44 KB 1a2b3c4d · ✓ 4 more in Checks');
    expect(checksLine(verdict([{ ...render, ok: false }], false))).toBe('checks  ✗ render');
    const refused = check('render', { ok: false, evidence: 'render passed, and out/final.mp4 is 10.0 s, where it is declared 2.5 to 3.5 s\n' });
    expect(checksLine(verdict([refused, check('lint')], false))).toBe('checks  ✗ render out/final.mp4 is 10.0 s, where it is declared 2.5 to 3.5 s · ✓ lint');
    // The reason is read off the first line, or the one under the command a whole run begins with — never further
    // down, where the run's own output could say anything in these words.
    expect(checksLine(verdict([{ ...refused, evidence: `built 3 files\nrender passed, and all is well\n` }], false))).toBe('checks  ✗ render');
    expect(checksLine(verdict([{ ...refused, evidence: `$ npm run -s render\n${refused.evidence}` }], false))).toBe('checks  ✗ render out/final.mp4 is 10.0 s, where it is declared 2.5 to 3.5 s');
    // What Briefy measured of the file itself follows its fingerprint.
    const measured = check('render', { kept: [{ path: 'out/final.mp4', sha256: 'ab'.repeat(32), bytes: 2_500_000, facts: { seconds: 3, width: 1920, height: 1080, sound: false } }] });
    expect(checksLine(verdict([measured]))).toBe('checks  ✓ render kept out/final.mp4 2.4 MB abababab 3.0 s 1920×1080 no sound');
    const unlengthed = check('render', { kept: [{ path: 'out/clip.webm', sha256: 'cd'.repeat(32), bytes: 2048, facts: { seconds: null, width: 1280, height: 720, sound: true } }] });
    expect(checksLine(verdict([unlengthed]))).toBe('checks  ✓ render kept out/clip.webm 2 KB cdcdcdcd 1280×720 sound');
    // A workbook, a deck and a PDF say their own measures; a PDF's sheet is of its pages.
    const built = (path: string, facts: NonNullable<NonNullable<VerifiedCheck['kept']>[number]['facts']>) => check('build', { kept: [{ path, sha256: 'ef'.repeat(32), bytes: 2048, facts, at: 'ef/efef/it', sheet: 'ef/efef/sheet.png' }] });
    expect([
      built('out/model.xlsx', { sheets: 2, formulas: 14, errors: 0, unworked: 0 }),
      built('out/model.xlsx', { sheets: 1, formulas: 1, errors: 3, unworked: 4 }),
      built('out/deck.pptx', { slides: 12 }),
      built('out/deck.pdf', { pages: 1 }),
    ].map((one) => checksLine(verdict([one])).slice('checks  ✓ build kept '.length))).toEqual([
      'out/model.xlsx 2 KB efefefef 2 sheets 14 formulas no errors',
      'out/model.xlsx 2 KB efefefef 1 sheet 1 formula 3 errors 4 not worked out',
      'out/deck.pptx 2 KB efefefef 12 slides',
      'out/deck.pdf 2 KB efefefef 1 page',
    ]);
    expect(checksLine(null)).toBe('');
  });

  // The read of the second build: `✓ render-short` stood among the project's checks and read as one of them.
  it('says the checks the task’s own .briefy.json added on a line of their own, marked, each name on one line', () => {
    const short = check('render\nshort', { kept: [{ path: 'out/short.mp4', sha256: '5e'.repeat(32), bytes: 2048 }] });
    expect(checksLine({ ...verdict([check('render'), check('lint')]), own: [short] })).toBe('checks  ✓ render · ✓ lint\nthe task’s own  ✓ render short kept out/short.mp4 2 KB 5e5e5e5e');
    // Where none of the project's ran, its contract row says so and reads as not run.
    expect(checksLine(verdict([check('checks', { ungated: true, evidence: 'ungated — none of the project’s checks ran · .briefy.json: test' })]))).toBe('checks  ○ checks not run');
  });
});

describe('the evidence under a task row’s words', () => {
  const held = { '7': { verdict: verdict([check('test', { execution: { ran: ['a.test.ts'], setupFailed: [], leftOut: [] } })]), seqs: [1] } };

  it('is the checks’ line, then the lists a proof run recorded', () => {
    expect(executionFor(held, '7')).toBe('checks  ✓ test\ntests run: a.test.ts');
    expect(executionFor(held, '8')).toBe('');
    expect(executionFor(undefined, '7')).toBe('');
  });

  it('wears each check’s mark in its own ink, and keeps the words quiet', () => {
    expect(evidenceCells('checks  ✗ test 2 failed · ✓ lint').map((cell) => [cell.ink, cell.text])).toEqual([['t3', 'checks  '], ['fail', '✗'], ['t3', ' test 2 failed · '], ['ok', '✓'], ['t3', ' lint']]);
  });

  it('comes apart from the row’s words again, whatever lines those have', () => {
    const body = `cli fixed\nin two steps\n${executionFor(held, '7')}`;
    expect(evidenceSplit(body)).toEqual({ said: 'cli fixed\nin two steps', evidence: ['checks  ✓ test', 'tests run: a.test.ts'] });
    expect(evidenceSplit('cli fixed')).toEqual({ said: 'cli fixed', evidence: [] });
  });
});
