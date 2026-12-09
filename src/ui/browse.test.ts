// §C11's in-TUI folder browser: the keys it answers and the rows it draws. It opens only where the machine has
// no folder dialog of its own, or when `--tui` asked for it, so this is the gate that says it still works there.
import { describe, expect, it } from 'vitest';
import { browseKey, browseRows, ordered, type Browse } from './browse.js';

const ENTRIES = [
  { name: 'notes.md', dir: false, branch: '' },
  { name: 'p-map', dir: true, branch: 'main' },
  { name: '.cache', dir: true, branch: '' },
  { name: 'limiter', dir: true, branch: 'take-2' },
];

const AT: Browse = { path: '/work', entries: ENTRIES, index: 0, query: '', filtering: false, hidden: false };
const NO_KEY = { input: '' };
const text = (rows: readonly (readonly { readonly text: string }[])[], i: number): string => (rows[i] ?? []).map((cell) => cell.text).join('');

describe('the folder browser', () => {
  it('folders first, then files, each alphabetically — and no dotfiles until `.` asks for them', () => {
    expect(ordered(ENTRIES, { query: '', hidden: false }).map((e) => e.name)).toEqual(['limiter', 'p-map', 'notes.md']);
    expect(ordered(ENTRIES, { query: '', hidden: true }).map((e) => e.name)).toEqual(['.cache', 'limiter', 'p-map', 'notes.md']);
  });

  it('`.` toggles the hidden ones, `~` goes home, `←` goes up', () => {
    const dots = browseKey(AT, { ...NO_KEY, input: '.' });
    expect(dots?.kind === 'state' && dots.next.hidden).toBe(true);
    expect(browseKey(AT, { ...NO_KEY, input: '~' })).toEqual({ kind: 'home' });
    expect(browseKey(AT, { ...NO_KEY, left: true })).toEqual({ kind: 'up' });
  });

  it('`→` walks into the folder you are on, and does nothing on a file', () => {
    expect(browseKey(AT, { ...NO_KEY, right: true })).toEqual({ kind: 'open', path: '/work/limiter' });
    const onFile: Browse = { ...AT, index: 2 };
    expect(browseKey(onFile, { ...NO_KEY, right: true })).toEqual({ kind: 'state', next: onFile });
  });

  it('⏎ takes the folder you are on — or the one you are standing in when there is nothing to take', () => {
    expect(browseKey(AT, { ...NO_KEY, enter: true })).toEqual({ kind: 'choose', path: '/work/limiter' });
    expect(browseKey({ ...AT, entries: [] }, { ...NO_KEY, enter: true })).toEqual({ kind: 'choose', path: '/work' });
  });

  it('`/` filters as you type, and Esc gives the filter up before it gives the dialog up', () => {
    const armed = browseKey(AT, { ...NO_KEY, input: '/' });
    expect(armed?.kind === 'state' && armed.next.filtering).toBe(true);
    const typed = browseKey({ ...AT, filtering: true }, { ...NO_KEY, input: 'p' });
    expect(typed?.kind === 'state' && typed.next.query).toBe('p');
    expect(ordered(ENTRIES, { query: 'p', hidden: false }).map((e) => e.name)).toEqual(['p-map']);
    const cleared = browseKey({ ...AT, filtering: true, query: 'p' }, { ...NO_KEY, escape: true });
    expect(cleared?.kind === 'state' && cleared.next.query).toBe('');
    expect(browseKey(AT, { ...NO_KEY, escape: true })).toEqual({ kind: 'close' });
  });

  it('draws where you are, the folders with `❯` on the one you are on, and a repo’s branch on the right', () => {
    const rows = browseRows({ ...AT, index: 1 }, 76).rows;
    expect(text(rows, 0)).toContain('/work');
    expect(text(rows, 2)).toContain('limiter/');
    expect(text(rows, 2)).toContain('take-2');
    expect(text(rows, 3)).toContain('❯ p-map/');
    // The branches line up: every row spends the same field on the name and the branch between them.
    expect(text(rows, 2).length).toBe(text(rows, 3).length);
    // A file is drawn in the quiet step, a folder in the bright one.
    const file = rows[4]?.find((cell) => cell.text.includes('notes.md'));
    const folder = rows[3]?.find((cell) => cell.text.includes('p-map'));
    expect(file?.ink).toBe('t4');
    expect(folder?.ink).toBe('t1');
  });

  it('the block and the ❯ land on the same row once the list scrolls (R20 review)', () => {
    // Thirty folders and twelve drawn: the window slides, so the row the dialog blocks is the row of the
    // *window*, not the index into the whole list. They part company from the seventh entry on.
    const many: Browse = { ...AT, entries: Array.from({ length: 30 }, (_, i) => ({ name: `dir${String(i).padStart(2, '0')}`, dir: true, branch: '' })), index: 20 };
    const drawn = browseRows(many, 76);
    const marked = drawn.rows.findIndex((row) => row.some((cell) => cell.text.includes('❯')));
    // `at` is counted from the first entry; the rows carry the path and its blank row before them.
    expect(drawn.at + 2).toBe(marked);
    expect((drawn.rows[marked] ?? []).map((cell) => cell.text).join('')).toContain('dir20');
  });

  it('is always the same twenty rows tall, however much the folder holds', () => {
    expect(browseRows(AT, 76).rows).toHaveLength(browseRows({ ...AT, entries: [] }, 76).rows.length);
  });
});
