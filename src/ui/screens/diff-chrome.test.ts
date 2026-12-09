// The Changes pane's head (`diff-chrome.ts`): the task, the scopes, then its summary in two lines at most.
import { describe, expect, it } from 'vitest';
import { changesHead, type ChangesView } from './diff-chrome.js';

const WIDTH = 42;
const view = (summary: string): ChangesView => ({ task: { id: '4821', title: 'Add isEmpty', glyph: '✓', model: 'codex', summary, change: { added: 13, removed: 1, files: 2 } }, scope: 'branch', upTo: '', hunks: [], selected: null, viewed: [] });
const said = (summary: string): readonly string[] => changesHead(view(summary), WIDTH).map((row) => row.cells.map((cell) => cell.text).join('').trimEnd());

describe("the Changes head's summary", () => {
  // 2026-11-27, live: the row's words and the run's facts come joined by a line break. Laid as one run they read
  // `with two` / `teststests run: none recorded · setup`, and the second line stopped mid-phrase with no mark.
  it('keeps each line of its text apart, and marks what it leaves out', () => {
    const rows = said('Add isEmpty(items) to cart.js with two tests\ntests run: none recorded · setup failed: none recorded · left out: none recorded');
    expect(rows.slice(3, 6)).toEqual([' Add isEmpty(items) to cart.js with two', ' tests…', ' +13 −1 in 2 files']);
  });

  // What the checks said (`verification.ts checksLine`) is never what a long summary cuts: it has rows of its own,
  // wrapped whole. Live, 2026-11-27, at this width: `checks  ✓ test 11 passed · ✓ 6 more…`.
  it('keeps the checks’ line whole under a summary that fills its two lines', () => {
    const rows = said('Add money.js (formatCents, parseMoney, addTax) with tests and README section, and more words past two lines\nchecks  ✗ test 2 failed, 9 passed · ○ build not run · ✓ lint');
    expect(rows.slice(3, 8)).toEqual([' Add money.js (formatCents, parseMoney,', ' addTax) with tests and README section,…', ' checks  ✗ test 2 failed, 9 passed · ○', ' build not run · ✓ lint', ' +13 −1 in 2 files']);
  });

  // Live, 2026-11-27, at this width: the title read `Add…` beside its task's number and its model's name.
  it('cuts a title inside a long word rather than down to its first short one', () => {
    const head = changesHead({ ...view('x'), task: { ...view('x').task, id: '4825', model: 'raw-openai-large', title: 'Add scripts/soak.sh that prints step N of 12' } }, WIDTH)[0];
    expect(head?.cells.map((cell) => cell.text).join('')).toBe(' ✓ Add scripts/s… #4825 · raw-openai-large');
  });

  it('says a summary that fits whole, with no mark', () => {
    expect(said('Add isEmpty(items) to cart.js').slice(3, 5)).toEqual([' Add isEmpty(items) to cart.js', ' +13 −1 in 2 files']);
  });

  // Walk 2, 2026-11-28: the counts left the lock file out and nothing said so, so "12 files landed" read as a disagreement.
  it('says the lock file the change holds under its counts', () => {
    const rows = changesHead({ ...view('Add isEmpty(items) to cart.js'), quiet: [{ file: 'package-lock.json', added: 40, removed: 2 }] }, 80).map((row) => row.cells.map((cell) => cell.text).join('').trimEnd());
    expect(rows.slice(4, 6)).toEqual([' +13 −1 in 2 files', ' and package-lock.json — a lock file, not shown']);
    // Walk 3, 2026-11-28: in the narrow pane it was cut ("…, not…"); it wraps as the changed lines do.
    const narrow = changesHead({ ...view('Add isEmpty(items) to cart.js'), quiet: [{ file: 'package-lock.json', added: 40, removed: 2 }] }, 30).map((row) => row.cells.map((cell) => cell.text).join('').trim());
    expect(narrow.join(' ')).toContain('and package-lock.json — a lock file, not shown');
    expect(narrow.join(' ')).not.toContain('…');
  });
});

// The first-time walk and walk 2, 2026-11-28: the scopes drawn as `branch  last turn  uncommitted` read as one phrase, and
// two of the three could not be picked. Only the branch is served, so it is said as a plain label (the owner's decision).
describe("the Changes head's scope", () => {
  const rowsAt = (width: number): readonly string[] => changesHead({ ...view('x'), upTo: 'abcdef0123' }, width).map((row) => row.cells.map((cell) => cell.text).join('').trimEnd());
  it('says the one scope it shows as a label, never choices that cannot be picked, the commit at its right', () => {
    expect(rowsAt(WIDTH).slice(1, 3)).toEqual([` whole branch${' '.repeat(WIDTH - 26)}up to abcdef0`, '']);
    expect(rowsAt(WIDTH).join('\n')).not.toMatch(/last turn|uncommitted|─/u);
    // Too narrow for both: the commit goes on to a row of its own, and the blank under them stays.
    expect(rowsAt(20).slice(1, 4)).toEqual([' whole branch', '       up to abcdef0', '']);
  });
});
