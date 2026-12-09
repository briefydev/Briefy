// The worker pane shows the work (Phase 2, #1; the owner: "no diff visible / basic"): an edit the worker makes
// is drawn as the change itself — added on the green ground, removed on the red, context dim, the code lit —
// under the latest edit's row, and older edits collapse to their counts. The change is read off the call's own
// input, never scraped from a screen (P1).
import { describe, expect, it } from 'vitest';
import { paths } from '../../core/paths.js';
import { c } from '../paint/model.js';
import { diffLineCells, diffLineRowCount, diffLineRows, editOf, editRows, EDIT_ROWS, langOf, parseDiffLine } from './edit-diff.js';

const text = (rows: ReturnType<typeof editRows>): readonly string[] => rows.map((r) => r.cells.map((cell) => cell.text).join(''));

describe('an edit, read off the call', () => {
  it('is the old lines out and the new lines in, with the lines around them as context', () => {
    const e = editOf('Edit', { file_path: `${paths.worktrees}/app-1a2b3c4d/briefy/task-3/src/limiter.ts`, old_string: 'const a = 1;\nconst b = 2;\nreturn a;', new_string: 'const a = 1;\nconst b = 3;\nreturn a;' });
    expect(e?.file).toBe('src/limiter.ts');
    expect(e?.lang).toBe('ts');
    expect(e?.lines.map((l) => `${l.sign}${l.text}`)).toEqual([' const a = 1;', '-const b = 2;', '+const b = 3;', ' return a;']);
    expect([e?.added, e?.removed]).toEqual([1, 1]);
  });

  it('a write is every line in; a multi-edit is each edit in turn', () => {
    const w = editOf('Write', { file_path: 'a.py', content: 'x = 1\ny = 2' });
    expect(w?.lines.every((l) => l.sign === '+')).toBe(true);
    expect([w?.added, w?.removed, w?.lang]).toEqual([2, 0, 'py']);
    // The line break that ends a file's last line is not a line more: git counts two here, and so does the row (2026-11-27).
    expect(editOf('Write', { file_path: 'a.py', content: 'x = 1\ny = 2\n' })?.added).toBe(2);
    expect(editOf('Edit', { file_path: 'a.py', old_string: 'x = 1\n', new_string: 'x = 1\n\n' })?.added).toBe(1);
    const m = editOf('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] });
    expect(m?.lines.map((l) => l.sign).join('')).toBe('-+-+');
  });

  it('is nothing for a call that is not an edit, or an edit it cannot read', () => {
    expect(editOf('Bash', { command: 'ls' })).toBeNull();
    expect(editOf('Edit', { file_path: 'a.ts' })).toBeNull();
  });
});

describe('the rows an edit draws', () => {
  it('wear the change on the ground and the sign in the gutter, and light the code', () => {
    const e = editOf('Edit', { file_path: 'a.ts', old_string: 'const a = 1;', new_string: 'const a = "two";' });
    const rows = e === null ? [] : editRows(e, { to: 60 });
    expect(rows.map((r) => r.surface)).toEqual(['bad', 'good']);
    expect(text(rows)).toEqual(['  − const a = 1;', '  + const a = "two";']);
    // The string literal wears the string ink: light language colouring, not one flat green.
    expect(rows[1]?.cells.some((cell) => cell.ink === 'str' && cell.text === '"two"')).toBe(true);
  });

  // Changed on purpose (the design, 2026-10-22; a reference CLI's twelve lines): the first lines, then the cut that names what it
  // holds back and the key that shows them — every line once opened. A write numbers its lines from the first.
  it('are bounded at twelve lines and a cut that names ctrl+o, every line once opened', () => {
    const many = Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join('\n');
    const e = editOf('Write', { file_path: 'big.md', content: many });
    const rows = e === null ? [] : editRows(e, { to: 60 });
    expect(rows.length).toBe(EDIT_ROWS + 1);
    const said = text(rows);
    expect(said[0]).toBe('   1 + line 0');
    expect(said.at(-1)).toBe(`  … +${String(40 - EDIT_ROWS)} lines · ctrl+o`);
    expect(text(e === null ? [] : editRows(e, { to: 60, expanded: true })).at(-1)).toBe('  40 + line 39');
  });

  it('numbers a removed line where it was and every other where it is, from the first changed line back', () => {
    const e = editOf('Edit', { file_path: 'a.ts', old_string: 'keep\nold one\nold two\nafter', new_string: 'keep\nnew\nafter' });
    const rows = e === null ? [] : editRows({ ...e, start: { old: 44, new: 44 } }, { to: 60 });
    expect(text(rows)).toEqual(['  43   keep', '  44 − old one', '  45 − old two', '  44 + new', '  45   after']);
  });

  it('names the language by the file', () => {
    expect(langOf('src/a.tsx')).toBe('tsx');
    expect(langOf('Makefile')).toBe('');
  });
});

describe('the one diff-line renderer', () => {
  const said = (cells: readonly { readonly text: string }[]): string => cells.map((cell) => cell.text).join('');

  it('reads a line as git writes it: the sign, then the text as it is', () => {
    expect(parseDiffLine('+const a = 1;')).toEqual({ sign: '+', text: 'const a = 1;' });
    expect(parseDiffLine('-const a = 1;')).toEqual({ sign: '-', text: 'const a = 1;' });
    expect(parseDiffLine(' const a = 1;')).toEqual({ sign: ' ', text: 'const a = 1;' });
    expect(parseDiffLine('')).toEqual({ sign: ' ', text: '' });
    expect(parseDiffLine('\\ No newline at end of file')).toEqual({ sign: ' ', text: '\\ No newline at end of file' });
  });

  // The owner, 2026-11-28: a changed line wraps, whole, in the narrow diff pane. A diff is read for its exact text.
  it('wraps a changed line keeping every character, the spaces where it breaks too, and counts its rows the same', () => {
    const line = { sign: '+' as const, text: "    x = slug('  Trim me  ') + slug('  and  me  ')" };
    const rows = diffLineRows(line, { lang: 'ts', to: 24, look: 'changes' });
    expect(rows.map((cells) => said(cells).slice(8)).join('')).toBe(line.text.trimStart());
    expect(rows.map(said).every((r) => r.length <= 24)).toBe(true);
    expect([said(rows[0] ?? []).slice(0, 4), said(rows[1] ?? []).slice(0, 8)]).toEqual(['  + ', '        ']);
    expect(diffLineRowCount(line, 24)).toBe(rows.length);
    // Context stays one row, cut with its mark; a changed line that fits is one row as it was.
    expect(diffLineRows({ sign: ' ', text: line.text }, { lang: 'ts', to: 24, look: 'changes' }).map(said)).toEqual([said(diffLineCells({ sign: ' ', text: line.text }, { lang: 'ts', to: 24, look: 'changes' }))]);
    expect(diffLineRowCount({ sign: '-', text: 'short' }, 24)).toBe(1);
  });

  it('lights a removed line where a ground can say it went out, and mutes it where none can', () => {
    const line = { sign: '-' as const, text: 'const a = "one";' };
    const grounded = diffLineCells(line, { lang: 'ts', to: 60, look: 'grounded' });
    const flat = diffLineCells(line, { lang: 'ts', to: 60, look: 'flat' });
    expect(said(grounded)).toBe('  − const a = "one";');
    expect(grounded.some((cell) => cell.ink === 'str' && cell.text === '"one"')).toBe(true);
    expect(said(flat)).toBe(said(grounded));
    expect(flat.slice(3)).toEqual([c('fail', 'const a = "one";')]);
  });
});
