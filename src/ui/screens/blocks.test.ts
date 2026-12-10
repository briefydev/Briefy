// A reply's markdown → the blocks C1 draws → rows in the screens' own inks (UITodo C). What the old renderer's
// tests asserted about colour names is asserted about inks here: nothing in a reply names a colour.
import { describe, expect, it } from 'vitest';
import { blocksOf } from './blocks.js';
import { replyRows, withCursor } from './reply.js';
import { textOf, type Row } from '../paint/model.js';

const draw = (source: string, width = 40, o: { readonly cursor?: boolean } = {}): readonly Row[] => {
  const rows = replyRows(blocksOf(source), { prose: width, full: width });
  return o.cursor === true ? withCursor(rows) : rows;
};
const texts = (rows: readonly Row[]): string[] => rows.map((r) => textOf(r).trimEnd());
const widest = (rows: readonly Row[]): number => Math.max(...rows.map((r) => textOf(r).length));

describe('a reply as blocks', () => {
  // F-e30 preservation ledger — E30/R11 (e055fd2df, 2026-09-02).
  // Every sets/e30.jsonl id/input/expected-lines fixture below moves to this file's
  // "E30 %s draws its expected frame whole and byte by byte" case, at the original width 40.
  // Both predicates survive: exact independent expected lines and full/stream-final equality.
  // Removal reason: the old execution only called blocksOf → replyRows → textOf, as draw does.
  // Existing wrapping, ink, table, fence, quote and underscore regressions remain below.
  it.each([
    ['e30-01', '# Title', ['  ▍Title']],
    ['e30-02', '- one\n- two', ['  • one', '  • two']],
    ['e30-03', '1. first\n2. second', ['  1. first', '  2. second']],
    ['e30-04', 'say `hi` and **loud**', ['  say hi and loud']],
    ['e30-05', '```sh\nnpm test\n```', ['  sh', '       1  npm test']],
    ['e30-06', '| a | b |\n|---|---|\n| 1 | 22 |', ['  a   b', '  ─  ──', '  1  22']],
    ['e30-07', '> quoted', ['  ▏ quoted']],
    ['e30-08', 'a long line that must wrap because it is wider than forty columns', ['  a long line that must wrap because it', '  is wider than forty columns']],
  ] as const)('E30 %s draws its expected frame whole and byte by byte', (_id, input, expected) => {
    const whole = texts(draw(input));
    expect(whole).toEqual(expected);
    let source = '';
    let streamed: string[] = [];
    for (const byte of new TextEncoder().encode(input)) {
      source += String.fromCharCode(byte);
      streamed = texts(draw(source));
    }
    expect(streamed).toEqual(expected);
    expect(streamed).toEqual(whole);
  });

  it('draws a heading as the accent tick, a list under its marks, inline code in the accent, and a fence on the sunken surface', () => {
    const rows = draw(['# Title', '- first item that is long enough to wrap around the pane width', '2. second `code` and **loud** here', '```ts', 'const x = "s"; // note', '```', 'done'].join('\n'), 44);
    // Two columns in: the reply's rows sit under the words of its `⏺ text` first row (the reference's column).
    expect(rows[0]?.cells.map((c) => [c.ink, c.text])).toEqual([['plain', '  '], ['bar', '▍'], ['t1', 'Title']]);
    const list = texts(rows).findIndex((t) => t.startsWith('  • first'));
    expect(list).toBeGreaterThan(0);
    // A wrapped line hangs under its item's words, never under its mark; and a numbered item keeps its own number.
    expect(texts(rows)[list + 1]).toMatch(/^ {4}\S/u);
    expect(texts(rows)).toContain('  2. second code and loud here');
    // Inline code is the accent and bold is bold — the reference CLI's two roles inside a reply (2026-09-16).
    const second = rows.find((r) => textOf(r).includes('second'));
    expect(second?.cells.find((c) => c.text === 'code')?.ink).toBe('accent');
    // Prose is the bright, unbolded `prose` step (the glass chat, 2026-10-14); bold is its own weight on it.
    expect(second?.cells.find((c) => c.text === 'loud')).toMatchObject({ ink: 'prose', paint: { bold: true } });
    const code = rows.find((r) => r.surface === 'sink');
    expect(code).toBeDefined();
    expect(code?.cells.some((c) => c.text === 'const' && c.ink === 'kw')).toBe(true);
    expect(code?.cells.some((c) => c.text === '"s"' && c.ink === 'str')).toBe(true);
    expect(code?.cells.some((c) => c.text === '// note' && c.ink === 'cmt')).toBe(true);
    // The ghost line number sits in the gutter, before the code.
    expect(textOf(code ?? { surface: 'base', cells: [] })).toMatch(/^\s+1\s+const/u);
    expect(texts(rows).at(-1)).toBe('  done');
  });

  it('aligns a table on a hairline, sets quantities to the right, and gives a state cell its ink', () => {
    const rows = draw('| what | ctx |\n|---|---|\n| a | 301k |\n| ✓ b | 8k |');
    expect(texts(rows)).toEqual(['  what   ctx', '  ────  ────', '  a     301k', '  ✓ b     8k']);
    expect(rows[0]?.cells.find((c) => c.text.startsWith('what'))?.ink).toBe('t3');
    expect(rows[3]?.cells.find((c) => c.text.startsWith('✓'))?.ink).toBe('teal');
    expect(rows[2]?.cells.find((c) => c.text.startsWith('a'))?.ink).toBe('t2');
  });

  it('keeps a table inside the room by taking the room back from its widest columns', () => {
    expect(widest(draw(`| id | what |\n|---|---|\n| #1 | ${'x'.repeat(200)} |`))).toBeLessThanOrEqual(40);
    const five = ['| a | b | c | d | e |', '|---|---|---|---|---|', `| ${['x'.repeat(40), 'y'.repeat(40), 'z'.repeat(40), 'w'.repeat(40), 'v'.repeat(40)].join(' | ')} |`].join('\n');
    expect(widest(draw(five, 80))).toBeLessThanOrEqual(80);
    // Two wide columns share the room, in proportion to their words: neither is crushed to a word a row beside the other.
    const two = texts(draw(`| | first | second |\n|---|---|---|\n| risk | ${'a missing price makes the total wrong '.repeat(2)}| ${'the code match is exact so it is skipped '.repeat(2)}|`, 78));
    expect(two[0]).toMatch(/^ {8}first {29}second$/u);
    expect(two.length).toBeLessThanOrEqual(5);
    // A short column gives back what its one long cell held to the sentences beside it (developer drive, 2026-12-10:
    // `README (#10), whole goal` kept its column 24 cells wide, the sentences stood 23 and six rows deep each).
    const notes = Array.from({ length: 5 }, (_, i) => `| #${String(i)} | export (#${String(i)}) | ${'the export ignores the extra words and prints the list '.repeat(2)}|`);
    const review = texts(draw(['| Review | Of | What it noted |', '|---|---|---|', ...notes, '| #11, #12 | README (#10), whole goal | No findings. |'].join('\n'), 60));
    expect((review[1] ?? '').trim().split(/\s+/u).map((rule) => rule.length)).toEqual([6, 10, 38]);
    expect(review.length).toBeLessThanOrEqual(26);
    // Too narrow for each column's longest word: one `head: value` line a cell, never a word cut across two rows.
    const narrow = texts(draw('| Point | total | withCoupon |\n|---|---|---|\n| Test cover | cart.test.js:5 covers it | cart.test.js:9 covers one |', 30));
    expect(narrow).toEqual(['  Point: Test cover', '  total: cart.test.js:5 covers', '  it', '  withCoupon: cart.test.js:9', '  covers one']);
    // Columns that fit only word by word (the live room, a 61-cell pane): the column of sentences had ten cells and
    // two rows stood twenty-five deep. Stacked is the shorter read there, and with room the same table stays a table.
    const wordy = '| Function | Input | Output | Edge case it misses |\n|---|---|---|---|\n| `total(items)` | Array of `{ price, qty }`, price in cents | Sum of `price * qty`, in cents | An item with no price or no qty makes the whole sum NaN, with no error |\n| `withCoupon(cents, code)` | A price in cents and a code string | `Math.round(cents * 0.8)` for `SAVE20`, otherwise cents unchanged | Any other spelling silently gets no discount, and so does an unknown code |';
    const cramped = texts(draw(wordy, 61));
    expect(cramped.slice(0, 3)).toEqual(['  Function: total(items)', '  Input: Array of { price, qty }, price in cents', '  Output: Sum of price * qty, in cents']);
    expect(cramped).toHaveLength(12);
    expect(texts(draw(wordy, 120))[1]).toMatch(/^ {2}─+ {2}─+ {2}─+ {2}─+$/u);
    // A column with no head says its cell alone.
    expect(texts(draw('| | first |\n|---|---|\n| Takes | a list of everything it is ever going to need |', 16))).toEqual(['  Takes', '  first: a list', '  of everything', '  it is ever', '  going to need']);
    // A ragged table keeps every cell — the widest row decides the columns.
    expect(texts(draw('| a | b | c |\n|---|---|---|\n| one | two | three |\n| x | y |', 60))[2]).toContain('three');
  });

  it('streams an unclosed fence as code, and puts the cursor on the last block', () => {
    const streaming = draw('```sh\nnpm test', 20, { cursor: true });
    expect(texts(streaming)[0]).toBe('  sh');
    expect(streaming[1]?.surface).toBe('sink');
    expect(textOf(streaming[1] ?? { surface: 'base', cells: [] })).toContain('npm test▍');
    expect(textOf(draw('hello', 20, { cursor: true })[0] ?? { surface: 'base', cells: [] })).toBe('  hello▍');
  });

  it('keeps a code block inside the room however long the line, and measures a tab as the columns it draws', () => {
    const long = draw(['```diff', `+ ${'x'.repeat(200)}`, '```'].join('\n'), 60);
    expect(widest(long)).toBeLessThanOrEqual(60);
    expect(widest(draw(['```js', `\t${'a'.repeat(50)}`, '```'].join('\n')))).toBeLessThanOrEqual(40);
  });

  // The first-time walk, 2026-11-28: a command in an answer was cut at the pane's edge — `--tag …` — and could be read
  // or copied whole nowhere. A reply's code wraps under its indentation; its numbers count the writer's lines.
  it('wraps a long code line under its indentation, every word kept, the number on its first row only', () => {
    const command = 'node src/cli.js add https://example.com --title "Example" --tag docs';
    const rows = texts(draw(['```sh', command, '  if (x) return links.filter((l) => l.tags.some((t) => t === want));', 'npm test', '```'].join('\n'), 50));
    expect(rows.join('\n')).not.toContain('…');
    expect(rows.slice(1).map((r) => r.slice(10)).join(' ').replace(/\s+/gu, ' ')).toContain(command);
    expect(rows.slice(1).map((r) => r.slice(0, 10).trim())).toEqual(['1', '', '2', '', '3']);
    expect(rows[3]).toMatch(/^ {7}2 {4}if /u);
    expect(rows[4]).toMatch(/^ {12}l\.tags/u);
    expect(widest(draw(['```sh', command, '```'].join('\n'), 50))).toBeLessThanOrEqual(50);
  });

  it('keeps the line breaks a writer put in a run of prose — a command answer is not a paragraph', () => {
    expect(texts(draw('/help — this list\n/cost — what this repo has spent\n\nafter'))).toEqual(['  /help — this list', '  /cost — what this repo has spent', '', '  after']);
    expect(texts(draw('one\ntwo', 20, { cursor: true }))).toEqual(['  one', '  two▍']);
  });

  it('treats a bare rule line as a break, never as an empty table', () => {
    expect(texts(draw('a\n\n---\n\nb'))).toEqual(['  a', '', '  b']);
  });

  it('draws a quote behind the bar and a task reference in the accent', () => {
    const rows = draw('> the limiter is per-request\n\nsee #11 for the rest');
    expect(rows[0]?.cells.map((c) => c.ink)).toContain('bar');
    expect(rows.at(-1)?.cells.find((c) => c.text === '#11')?.ink).toBe('accent');
  });

  // Task row 104: the help a machine with no model reads named `OPENAI_API_KEY` as `OPENAIAPIKEY` — `_API_` read as an
  // italic. CommonMark's rule: `_` is emphasis only outside a word, and the variable a person copies keeps its name.
  it('keeps the underscores of a name inside a word, and still reads a word that stands in them as emphasis', () => {
    const said = (rows: readonly Row[]): string[] => texts(rows).map((t) => t.trim());
    expect(said(draw('export OPENAI_API_KEY or OPENAI_BASE_URL, and read my_long_name', 80))).toEqual(['export OPENAI_API_KEY or OPENAI_BASE_URL, and read my_long_name']);
    const italic = draw('it is _never_ empty', 80);
    expect(said(italic)).toEqual(['it is never empty']);
  });
  // The owner, 2026-11-26: "the chat response should adapt into everything be it a formatted table, bullet points,
  // decorated div". Each case below stood wrong on the reader this one replaced (the drawn rows are in the PR).
  it('draws bullets as bullets, a list under an item set in under it, and a task as its box', () => {
    expect(texts(draw('- Frontend\n  - React 19\n  - Vite\n- Backend\n  - Bun\n    - SQLite'))).toEqual(['  • Frontend', '    • React 19', '    • Vite', '  • Backend', '    • Bun', '      • SQLite']);
    expect(texts(draw('- [ ] write the test\n- [x] fix the bug'))).toEqual(['  ☐ write the test', '  ☑ fix the bug']);
  });

  it('keeps the number a step was written with, so the step after a command is the next one', () => {
    const steps = texts(draw('1. Install it:\n\n```sh\nnpm i briefy\n```\n\n2. Start it:\n\n```sh\nbriefy\n```\n\n3. Type a line.'));
    expect(steps.filter((t) => /^ {2}\d\./u.test(t))).toEqual(['  1. Install it:', '  2. Start it:', '  3. Type a line.']);
    // A list numbered lazily counts on from its first number.
    expect(texts(draw('4. four\n4. five'))).toEqual(['  4. four', '  5. five']);
  });

  it('keeps what an item holds under the item: its second line, and a fence as code', () => {
    expect(texts(draw('- **Cause:** the key changes.\n  That is why nothing is reused.\n- **Fix:** freeze it.'))).toEqual(['  • Cause: the key changes.', '    That is why nothing is reused.', '  • Fix: freeze it.']);
    const rows = draw('- Run the build:\n  ```sh\n  npm run build\n  ```\n- Then test.', 60);
    expect(texts(rows)[0]).toBe('  • Run the build:');
    expect(texts(rows)[1]).toBe('    sh');
    const code = rows.find((r) => r.surface === 'sink');
    expect(textOf(code ?? { surface: 'base', cells: [] })).toMatch(/1 {2}npm run build$/u);
    // The blanks before a block set in stand on the room's ground: only the code is sunken.
    expect(code?.cells[0]).toMatchObject({ surface: 'base' });
    expect(texts(rows).join('\n')).not.toContain('```');
    expect(texts(rows).at(-1)).toBe('  • Then test.');
    // Set in by the mark alone, as its caption is: the block under a `1.` stands as a block at the top does, moved three
    // columns (the third walk: the number stood thirteen cells in, two further from `sh` than at the top). Every row
    // still ends inside the room.
    const where = (source: string): readonly number[] => ['sh', '1  npm', 'npm'].map((word) => texts(draw(source, 40)).find((t) => t.includes(word))?.indexOf(word) ?? -1);
    expect(where('1. Run:\n\n   ```sh\n   npm test\n   ```')).toEqual(where('```sh\nnpm test\n```').map((column) => column + '1. '.length));
    expect(Math.max(...texts(draw('1. Run:\n\n   ```sh\n   ' + 'x'.repeat(80) + '\n   ```', 40)).map((t) => t.length))).toBeLessThanOrEqual(40);
    // A blank line a writer left between two items is a blank row; none is added where none was written.
    expect(texts(draw('1. One\n\n2. Two'))).toEqual(['  1. One', '', '  2. Two']);
  });

  it('styles what a table cell says, sets a column to the side its rule names, and keeps a pipe that is code', () => {
    const rows = draw('| Option | Cost | Note |\n|:--|--:|:-:|\n| **A** | $2 | `fast` path |\n| B | $10 | slow |');
    expect(texts(rows)).toEqual(['  Option  Cost    Note', '  ──────  ────  ─────────', '  A         $2  fast path', '  B        $10    slow']);
    expect(rows[2]?.cells.find((c) => c.text === 'A')).toMatchObject({ ink: 't2', paint: { bold: true } });
    expect(rows[2]?.cells.find((c) => c.text === 'fast')?.ink).toBe('accent');
    expect(texts(draw('| Flag | Meaning |\n|---|---|\n| `a \\| b` | either one |'))).toEqual(['  Flag   Meaning', '  ─────  ──────────', '  a | b  either one']);
    // A table a paragraph's last line runs straight into is still a table.
    expect(texts(draw('Here:\n| a | b |\n|---|---|\n| 1 | 2 |'))).toEqual(['  Here:', '', '  a  b', '  ─  ─', '  1  2']);
  });

  it('draws a note as its name over a bar in its kind’s ink, and a quote that is none as a quote', () => {
    const rows = draw('> [!WARNING]\n> This deletes the branch.\n> It cannot be undone.');
    expect(texts(rows)).toEqual(['  ▏ Warning', '  ▏ This deletes the branch.', '  ▏ It cannot be undone.']);
    expect(rows[0]?.cells.find((c) => c.text === 'Warning')).toMatchObject({ ink: 'warn', paint: { bold: true } });
    expect(rows.map((r) => r.cells.find((c) => c.text === '▏')?.ink)).toEqual(['warn', 'warn', 'warn']);
    expect(texts(draw('> [!note] Reads on one line too.'))).toEqual(['  ▏ Note', '  ▏ Reads on one line too.']);
    expect(texts(draw('> [!SOMETHING]\n> else'))).toEqual(['  ▏ [!SOMETHING]', '  ▏ else']);
    // A quote in two parts keeps its bar across the blank between them.
    expect(texts(draw('> first\n>\n> second'))).toEqual(['  ▏ first', '  ▏', '  ▏ second']);
  });

  it('reads a title and a section apart, italic as italic, and words struck through as quiet words', () => {
    const rows = draw('# Title\n\n### A `section`\n\nit is *really* ~~not~~ so', 60);
    expect(rows[0]?.cells.at(-1)).toEqual({ ink: 't1', text: 'Title' });
    expect(rows[2]?.cells.find((c) => c.text.startsWith('A'))).toMatchObject({ ink: 't2', paint: { bold: true } });
    expect(rows[2]?.cells.find((c) => c.text === 'section')?.ink).toBe('accent');
    expect(rows[4]?.cells.find((c) => c.text === 'really')).toMatchObject({ paint: { italic: true } });
    expect(rows[4]?.cells.find((c) => c.text === 'not')?.ink).toBe('t4');
    expect(texts(rows)[4]).toBe('  it is really not so');
  });

  it('reads no later line into a block above it: no heading from a rule, no code from an indent, a tag as its characters', () => {
    expect(texts(draw('a paragraph\n---\nafter'))).toEqual(['  a paragraph', '', '  after']);
    expect(texts(draw('first line\n    set in by four'))).toEqual(['  first line', '  set in by four']);
    expect(texts(draw('see <details> and [ref]\n\n[ref]: https://example.com', 60))).toEqual(['  see <details> and [ref]', '', '  [ref]: https://example.com']);
  });
});
