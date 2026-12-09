// The selection as the reducer sees it (1.38): the four decisions that were argued before any of it was
// written, each with the case that holds it. The gestures are driven through the real pointer in
// `engine/composer-drag.test.ts`; these are the rules underneath them.
import { describe, expect, it } from 'vitest';
import { emptyEditor, expandPastes, keyToAction, PASTE_CHARS, rangeOf, reduceEditor, submitEditor, type Editor } from './editor.js';

const typed = (text: string, cursor = 0): Editor => ({ ...emptyEditor(), text, cursor });
/** A range the way the pointer makes one: the anchor where it began, the caret where it is. */
const picked = (text: string, from: number, to: number): Editor => ({ ...typed(text, to), anchor: from });
const run = (e: Editor, ...actions: Parameters<typeof reduceEditor>[1][]): Editor => actions.reduce((acc, a) => reduceEditor(acc, a), e);

describe('what a range is', () => {
  it('is the two ends whichever way round they were made', () => {
    expect(rangeOf(picked('abcdef', 4, 1))).toEqual({ from: 1, to: 4 });
    expect(rangeOf(picked('abcdef', 1, 4))).toEqual({ from: 1, to: 4 });
  });

  it('is nothing at all when the two ends are the same cell', () => {
    expect(rangeOf(picked('abcdef', 3, 3))).toBeNull();
    expect(rangeOf(typed('abcdef', 3))).toBeNull();
  });
});

describe('the kills take the range', () => {
  it('kills what is selected and puts that in the ring, not what the chord names', () => {
    // `^K` means kill-to-end-of-line, and with a range it kills the range instead. The state that changes what
    // the chord does is drawn on the screen; the alternative kills from the drag's focus end, which is the text
    // *beside* what was highlighted.
    const e = run(picked('one two three', 4, 7), { type: 'killToEnd' });
    expect(e.text).toBe('one  three');
    expect(e.ring).toEqual(['two']);
    expect(e.cursor).toBe(4);
  });

  it('is the same for all four of them, so the rule is one sentence', () => {
    for (const type of ['killToStart', 'killToEnd', 'killWordBack', 'killWordForward'] as const) {
      expect(run(picked('one two three', 4, 7), { type }).text).toBe('one  three');
    }
  });

  it('leaves every one of them exactly as it was when there is no range', () => {
    expect(run(typed('one two three', 7), { type: 'killToEnd' }).text).toBe('one two');
    expect(run(typed('one two three', 7), { type: 'killToStart' }).text).toBe(' three');
    expect(run(typed('one two three', 7), { type: 'killWordBack' }).text).toBe('one  three');
  });
});

describe('typing over a range does not fill the ring', () => {
  it('replaces it and leaves the kill ring alone', () => {
    // The ring is the record of what you asked to *take*. If a correction overwrote it, every typo fixed would
    // destroy the paste buffer — which is the "quietly breaks the kill ring" failure by another road.
    const e = run({ ...picked('one two three', 4, 7), killed: 'kept', ring: ['kept'] }, { type: 'insert', text: 'six' });
    expect(e.text).toBe('one six three');
    expect(e.ring).toEqual(['kept']);
    expect(e.killed).toBe('kept');
  });

  it('is one entry on the undo stack, not two', () => {
    const e = run(picked('one two three', 4, 7), { type: 'insert', text: 'six' });
    expect(run(e, { type: 'undo' }).text).toBe('one two three');
    expect(run(e, { type: 'undo' }).undo).toEqual([]);
  });

  it('brings the range back with the text when it is undone', () => {
    const e = run(picked('one two three', 4, 7), { type: 'insert', text: 'six' });
    expect(rangeOf(run(e, { type: 'undo' }))).toEqual({ from: 4, to: 7 });
  });
});

describe('a yank and a range are two different ranges', () => {
  it('pastes over the selection and remembers where the paste landed, not where the selection was', () => {
    const e = run({ ...picked('one two three', 4, 7), killed: 'six' }, { type: 'yank' });
    expect(e.text).toBe('one six three');
    expect(e.yanked).toEqual({ from: 4, to: 7 });
    expect(rangeOf(e)).toBeNull();
  });

  it('lets ⌥Y replace what ^Y put there, never what the pointer picked', () => {
    const yanked = run({ ...typed('one  three', 4), killed: 'two', ring: ['two', 'six'] }, { type: 'yank' });
    expect(yanked.text).toBe('one two three');
    // A range made *after* the yank: ⌥Y still swaps the yank, and drops the range because the text moved.
    const after = run({ ...yanked, anchor: 0, cursor: 3 }, { type: 'yankPop' });
    expect(after.text).toBe('one six three');
    expect(rangeOf(after)).toBeNull();
  });

  it('changes nothing, and keeps the range, when there is no yank to pop', () => {
    const e = picked('one two three', 4, 7);
    expect(run(e, { type: 'yankPop' })).toEqual(e);
  });
});

describe('a range and a paste chip', () => {
  const long = 'x'.repeat(PASTE_CHARS + 1);
  const withChip = (): Editor => reduceEditor(reduceEditor(emptyEditor(), { type: 'insert', text: 'see ' }), { type: 'insert', text: long });

  it('collapses to a chip, and the chip expands on the way out', () => {
    const e = withChip();
    expect(e.text).toMatch(/^see \[Pasted text #1 \+1 lines\]$/u);
    expect(expandPastes(e)).toBe(`see ${long}`);
    expect(submitEditor(e).text).toBe(`see ${long}`);
  });

  it('widens a range that cuts a chip to the whole of it', () => {
    // A chip is one thing on the line the way a two-cell glyph is one character, and this repo already answers
    // that question the same way: a press on the right half of a glyph puts the caret before it.
    const e = withChip();
    const cut = { ...e, anchor: 'see [Pasted te'.length, cursor: e.text.length - 3 };
    expect(rangeOf(reduceEditor(cut, { type: 'select', at: e.text.length - 3, how: 'extend' }))).toEqual({ from: 'see '.length, to: e.text.length });
  });

  it('drops the entry for a chip that is no longer on the line', () => {
    const e = withChip();
    const gone = reduceEditor({ ...e, anchor: 'see '.length, cursor: e.text.length }, { type: 'backspace' });
    expect(gone.text).toBe('see ');
    expect(gone.pastes).toEqual({});
    // And the undo brings the chip and its text back together, so the two can never disagree.
    const back = reduceEditor(gone, { type: 'undo' });
    expect(expandPastes(back)).toBe(`see ${long}`);
  });

  it('numbers the next chip past the highest, so a deleted one cannot be handed out twice', () => {
    // With #1 and #2 on the line, deleting #1 leaves one entry — and a count would call the next paste #2, which
    // is the number the live chip is already wearing. The pruning in `edit()` is what makes this reachable.
    const two = reduceEditor(withChip(), { type: 'insert', text: `${long}y` });
    expect(Object.keys(two.pastes)).toEqual(['1', '2']);
    const first = two.text.indexOf('[Pasted text #1');
    const cut = reduceEditor({ ...two, anchor: first, cursor: first + '[Pasted text #1 +1 lines]'.length }, { type: 'backspace' });
    expect(Object.keys(cut.pastes)).toEqual(['2']);
    const third = reduceEditor(cut, { type: 'insert', text: `${long}z` });
    expect(Object.keys(third.pastes)).toEqual(['2', '3']);
    expect(expandPastes(third)).toContain(`${long}z`);
  });
});

describe('what drops a range', () => {
  it('every move, and every edit that is not a replace', () => {
    for (const type of ['left', 'right', 'home', 'end', 'docStart', 'docEnd', 'wordBack', 'wordForward', 'stash', 'clear'] as const) {
      expect(rangeOf(run(picked('one two three', 4, 7), { type }))).toBeNull();
    }
    // ↑ and ↓ need somewhere to go: on a draft with a row above and below they move, and dropping it is the
    // same rule as every other move — one place, `at()`, does it for all of them.
    for (const type of ['up', 'down'] as const) {
      expect(rangeOf(run({ ...picked('one\ntwo\nthree', 5, 7) }, { type }))).toBeNull();
    }
  });

  it('but not a key that does nothing at all', () => {
    // ↑ with no row above and no history to browse is not a move, it is a key that did not land. Leaving the
    // range is the same answer `⌥Y` gives with nothing to pop: what changed nothing changes nothing.
    const e = picked('one two three', 4, 7);
    expect(run(e, { type: 'up' })).toEqual(e);
  });

  it('a press, which collapses it to the caret it landed on', () => {
    const e = run(picked('one two three', 4, 7), { type: 'select', at: 9, how: 'caret' });
    expect(rangeOf(e)).toBeNull();
    expect(e.cursor).toBe(9);
  });

  it('and submitting, which takes the whole draft anyway', () => {
    const { editor } = { editor: run(picked('one two three', 4, 7), { type: 'set', text: 'x' }) };
    expect(editor.anchor).toBeNull();
    expect(emptyEditor().anchor).toBeNull();
  });
});


describe('keyboard selection', () => {
  it('extends, reverses, replaces and undoes a keyboard range', () => {
    const key = { ctrl: false, meta: false, shift: true, leftArrow: true, rightArrow: false, upArrow: false, downArrow: false, backspace: false, delete: false };
    const action = keyToAction('', key);
    expect(action).toEqual({ type: 'extend', move: 'left' });
    const selected = run(typed('one two', 7), action ?? { type: 'left' }, action ?? { type: 'left' }, action ?? { type: 'left' });
    expect(rangeOf(selected)).toEqual({ from: 4, to: 7 });
    expect(run(selected, { type: 'backspace' }).text).toBe('one ');
    const replaced = run(selected, { type: 'insert', text: 'six' });
    expect(replaced.text).toBe('one six');
    expect(rangeOf(run(replaced, { type: 'undo' }))).toEqual({ from: 4, to: 7 });
    expect(rangeOf(run(selected, { type: 'extend', move: 'right' }))).toEqual({ from: 5, to: 7 });
  });

  it('selects across wrapped rows without browsing history at an edge', () => {
    const e = { ...typed('abcdef', 1), history: ['old'] };
    const next = reduceEditor(e, { type: 'extend', move: 'down' }, { cols: 3 });
    expect(rangeOf(next)).toEqual({ from: 1, to: 4 });
    expect(reduceEditor(e, { type: 'extend', move: 'up' }, { cols: 3 }).text).toBe('abcdef');
  });
});


describe('keyboard range boundaries', () => {
  it('never splits an emoji when extending and deleting in either direction', () => {
    const text = 'hi 😀';
    const back = run(typed(text, text.length), { type: 'extend', move: 'left' });
    expect(rangeOf(back)).toEqual({ from: 'hi '.length, to: text.length });
    expect(run(back, { type: 'backspace' }).text).toBe('hi ');
    const next = run(typed(text, 'hi '.length), { type: 'extend', move: 'right' });
    expect(run(next, { type: 'insert', text: 'x' }).text).toBe('hi x');
  });

  it('selects an entire paste chip and can reverse back across it', () => {
    const chip = reduceEditor(emptyEditor(), { type: 'insert', text: 'x'.repeat(PASTE_CHARS + 1) });
    const picked = run(chip, { type: 'extend', move: 'left' });
    expect(rangeOf(picked)).toEqual({ from: 0, to: chip.text.length });
    const reversed = run(picked, { type: 'extend', move: 'right' });
    expect(rangeOf(reversed)).toBeNull();
    expect(reversed.cursor).toBe(chip.text.length);
    expect(expandPastes(reversed)).toBe(expandPastes(chip));
  });
});
