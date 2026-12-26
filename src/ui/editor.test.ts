import { describe, expect, it } from 'vitest';
import { emptyEditor, expandPastes, filled, keyToAction, reduceEditor, submitEditor, type Editor, type EditorAction, type KeyFlags } from './editor.js';

const none: KeyFlags = { ctrl: false, meta: false, backspace: false, delete: false, leftArrow: false, rightArrow: false, upArrow: false, downArrow: false };
// Spelled out rather than `reduce(reduceEditor, e)`: `reduce` hands its callback the array index, which since
// 1.37 would arrive as the width the draft is wrapped to and walk ↑/↓ over rows two cells wide. These cases
// pass no width, which is `NO_WRAP` — a visual row is a whole line, exactly as it was before that item.
const run = (e: Editor, ...actions: EditorAction[]): Editor => actions.reduce((acc, a) => reduceEditor(acc, a), e);
const type = (e: Editor, text: string): Editor => run(e, { type: 'insert', text });

describe('editor', () => {
  // F-e32 preservation ledger — E32/R11 (96c7f8d99, 2026-08-28), original sample id "long".
  // Its 40-line fixture, exact chip, full submit/expansion and shortStays predicates move to
  // "E32 long sends all forty lines behind its chip" and "E32 shortStays inserts a short paste literally".
  // Removal reason: both executions call the real editor reducer/submit seam; no process is involved.
  // The >800-character / >2-line boundaries are kept explicitly, including their negative twins.
  // The one-line long fixture and chip selection regressions in selection.test.ts remain.
  it('E32 long sends all forty lines behind its chip', () => {
    const pasted = Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join('\n');
    const editor = type(type(emptyEditor(), 'see: '), pasted);
    expect(editor.text).toBe('see: [Pasted text #1 +40 lines]');
    expect(expandPastes(editor)).toBe(`see: ${pasted}`);
    expect(submitEditor(editor).text).toBe(`see: ${pasted}`);
  });
  it('E32 shortStays inserts a short paste literally', () => {
    const editor = type(emptyEditor(), 'two words');
    expect(editor.text).toBe('two words');
    expect(editor.pastes).toEqual({});
    expect(submitEditor(editor).text).toBe('two words');
  });
  it.each([
    ['800 characters', 'x'.repeat(800), null],
    ['801 characters', 'x'.repeat(801), '[Pasted text #1 +1 lines]'],
    ['two lines', 'one\ntwo', null],
    ['three lines', 'one\ntwo\nthree', '[Pasted text #1 +3 lines]'],
  ] as const)('E32 %s preserves the paste boundary and full submission', (_name, input, chip) => {
    const editor = type(emptyEditor(), input);
    expect(editor.text).toBe(chip ?? input);
    expect(submitEditor(editor).text).toBe(input);
  });
  // A bracketed paste reaches the reducer as one insert, never through keyToAction (pty-input.ts `paste`), and the
  // terminal had sent its line breaks as `\r`: the draft drew "follow it.Where" glued, and the model got the `\r`.
  it('makes a pasted \\r or \\r\\n a line break, on the line, in the chip and in what is sent', () => {
    const short = type(emptyEditor(), 'follow it.\rWhere');
    expect(short.text).toBe('follow it.\nWhere');
    expect(submitEditor(short).text).toBe('follow it.\nWhere');
    const long = type(emptyEditor(), 'one\r\ntwo\r\nthree');
    expect(long.text).toBe('[Pasted text #1 +3 lines]');
    expect(submitEditor(long).text).toBe('one\ntwo\nthree');
  });

  it('moves the cursor, edits in the middle, kills words and lines', () => {
    let e = type(emptyEditor(), 'add a licence file');
    e = run(e, { type: 'wordBack' }, { type: 'wordBack' });
    // Was `splitAtCursor(e)`, which is deleted (1.38): it was a draw helper no drawing code had called since
    // the composer was rewritten, kept alive by this line alone, and the only thing these three assertions ever
    // read from it was where the caret is. They say that directly now.
    expect(e.cursor).toBe('add a '.length);
    e = run(e, { type: 'killWordBack' });
    expect(e.text).toBe('add licence file');
    e = run(e, { type: 'end' }, { type: 'left' }, { type: 'left' }, { type: 'left' }, { type: 'left' }, { type: 'killToEnd' });
    expect(e.text).toBe('add licence ');
    e = run(e, { type: 'home' }, { type: 'delete' }, { type: 'delete' }, { type: 'delete' }, { type: 'delete' });
    expect(e.text).toBe('licence ');
    expect(run(e, { type: 'killToStart' }).text).toBe('licence ');
  });
  it('keeps history, browses it with ↑/↓ and keeps the fresh line aside', () => {
    const first = submitEditor(type(emptyEditor(), 'one'));
    const second = submitEditor(type(first.editor, 'two'));
    expect(second.text).toBe('two');
    let e = type(second.editor, 'thr');
    e = run(e, { type: 'up' });
    expect(e.text).toBe('two');
    e = run(e, { type: 'up' });
    expect(e.text).toBe('one');
    e = run(e, { type: 'down' }, { type: 'down' });
    expect(e.text).toBe('thr');
  });
  it('takes earlier lines behind its own, each once, while you type and while you browse', () => {
    const own = submitEditor(type(submitEditor(type(emptyEditor(), 'one')).editor, 'two')).editor;
    const typing = filled(type(run(type(own, 'kept'), { type: 'stash' }), 'thr'), ['zero', 'one', 'half', 'zero']);
    expect(typing).toMatchObject({ text: 'thr', stashed: 'kept', history: ['half', 'zero', 'one', 'two'] });
    const browsing = filled(run(type(own, 'thr'), { type: 'up' }), ['zero', 'two']);
    expect(browsing.text).toBe('two');
    expect(run(browsing, { type: 'up' }).text).toBe('one');
    expect(run(browsing, { type: 'up' }, { type: 'up' }).text).toBe('zero');
    expect(run(browsing, { type: 'down' }).text).toBe('thr');
  });
  // F-e61 ledger: E61/M13.6 MULTILINE, e61-multiline/multiline,
  // "\\ Enter continues the line": submitEditor("one\\") must withhold
  // submission and keep "one\n". Extend this existing case; retain its
  // first-line regression and every keyToAction input.
  it('turns a trailing backslash + Enter into a newline and maps keys to actions', () => {
    for (const line of ['first line', 'one']) {
      const r = submitEditor(type(emptyEditor(), `${line}\\`));
      expect(r.text, line).toBeNull();
      expect(r.editor.text, line).toBe(`${line}\n`);
    }
    expect(keyToAction('a', { ...none, ctrl: true })).toEqual({ type: 'home' });
    expect(keyToAction('', { ...none, leftArrow: true, meta: true })).toEqual({ type: 'wordBack' });
    expect(keyToAction('', { ...none, backspace: true })).toEqual({ type: 'backspace' });
    expect(keyToAction('pasted\ntext\n', none)).toEqual({ type: 'insert', text: 'pasted\ntext' });
    expect(keyToAction('pasted\r\ntext\r\n', none)).toEqual({ type: 'insert', text: 'pasted\ntext' });
    expect(keyToAction('', none)).toBeNull();
  });
  // A terminal with no kitty keyboard sends a control key as its raw byte. The table that reads them held the six
  // characters `\u001f` rather than the byte, so ^_ typed U+001F into the draft instead of undoing (row 41).
  it('reads a control key that arrives as its raw byte', () => {
    expect(keyToAction('\u001f', none)).toEqual({ type: 'undo' });
    expect(keyToAction('\u0001', none)).toEqual({ type: 'home' });
    expect(keyToAction('\u0017', none)).toEqual({ type: 'killWordBack' });
  });
  it('keeps a kill ring, undoes edits, moves inside multi-line drafts, and stashes', () => {
    let e = type(emptyEditor(), 'keep this part');
    e = run(e, { type: 'killWordBack' });
    expect(e.killed).toBe('part');
    e = run(e, { type: 'yank' }, { type: 'yank' });
    expect(e.text).toBe('keep this partpart');
    // The ring: a second kill sits on top; ⌥Y right after ^Y swaps the pasted text for the one before it.
    e = run(e, { type: 'killWordBack' }, { type: 'yank' }, { type: 'yankPop' });
    expect(e.ring).toEqual(['part', 'partpart']);
    expect(e.text).toBe('keep this part');
    e = run(e, { type: 'yankPop' });
    expect(e.text).toBe('keep this partpart');
    // ^J is a newline, whether it arrives as the byte or as the letter with ctrl; ∂ typed is text, ⌥D is the chord.
    expect(keyToAction('\n', none)).toEqual({ type: 'newline' });
    expect(keyToAction('j', { ...none, ctrl: true })).toEqual({ type: 'newline' });
    expect(keyToAction('∂', none)).toEqual({ type: 'insert', text: '∂' });
    expect(keyToAction('d', { ...none, meta: true })).toEqual({ type: 'killWordForward' });
    e = run(e, { type: 'undo' });
    expect(e.text).toBe('keep this part');
    e = run(e, { type: 'set', text: 'line one\nline two' }, { type: 'up' });
    expect(e.cursor).toBe('line one'.length);
    e = run(e, { type: 'down' });
    expect(e.cursor).toBe('line one\nline two'.length);
    e = run(e, { type: 'stash' });
    expect(e.text).toBe('');
    expect(run(e, { type: 'stash' }).text).toBe('line one\nline two');
  });
});
