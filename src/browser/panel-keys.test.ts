import { describe, expect, it } from 'vitest';
import { composerKey, escStops, historyOf, isClearLine, onFirstRow, onLastRow, rowsAround, type Composer, type EscState } from '../../extension/panel-keys.js';

const QUIET: EscState = { running: true, composing: false, listOpen: false, askOpen: false };
const KEY = { isComposing: false, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };

describe('the side panel composer’s own keys', () => {
  it('takes exactly /clear for a new chat, and /clear with words after it for a line', () => {
    expect([isClearLine('/clear'), isClearLine('/clear the cache'), isClearLine('clear'), isClearLine('/clearer')]).toEqual([true, false, false, false]);
  });

  it('stops the answer under way on Esc only where nothing else takes it', () => {
    expect(escStops(QUIET)).toBe(true);
    expect([{ running: false }, { composing: true }, { listOpen: true }, { askOpen: true }].map((o) => escStops({ ...QUIET, ...o }))).toEqual([false, false, false, false]);
  });

  it('stops on Esc with words in the field and keeps them; with no answer under way Esc leaves the field as it is', () => {
    let field = { text: 'half a thought', caret: 4 }, stops = 0, running = true;
    const c: Composer = { field: () => field, put: (text) => { field = { text, caret: text.length }; }, esc: () => ({ running, listOpen: false, askOpen: false }), stop: () => { stops += 1; }, history: historyOf(() => ['older']) };
    expect([composerKey(c, { ...KEY, key: 'Escape' }), stops, field.text]).toEqual([true, 1, 'half a thought']);
    running = false;
    expect([composerKey(c, { ...KEY, key: 'Escape' }), stops, field.text]).toEqual([false, 1, 'half a thought']);
    expect([composerKey(c, { ...KEY, key: 'Escape', isComposing: true }), composerKey(c, { ...KEY, key: 'Enter' })]).toEqual([false, false]);
  });

  it('knows the first and the last row by the line breaks', () => {
    const two = 'one\ntwo';
    expect([onFirstRow({ text: two, caret: 3 }), onFirstRow({ text: two, caret: 4 }), onLastRow({ text: two, caret: 3 }), onLastRow({ text: two, caret: 4 })]).toEqual([true, false, false, true]);
    expect([onFirstRow({ text: '', caret: 0 }), onLastRow({ text: '', caret: 0 })]).toEqual([true, true]);
  });

  it('walks older lines up and newer ones down, past both ends, from an empty field only', () => {
    const h = historyOf(() => ['first', 'second', 'third']), empty = { text: '', caret: 0 };
    const at = (text: string) => ({ text, caret: text.length });
    expect([h.arrow(-1, empty), h.arrow(-1, at('third')), h.arrow(-1, at('second')), h.arrow(-1, at('first'))]).toEqual(['third', 'second', 'first', null]);
    expect([h.arrow(1, at('first')), h.arrow(1, at('second')), h.arrow(1, at('third')), h.arrow(1, empty)]).toEqual(['second', 'third', '', null]);
    // Never over words being written, and nothing down where no walk began.
    expect([h.arrow(-1, at('mine')), h.arrow(1, at('mine'))]).toEqual([null, null]);
    expect(historyOf(() => []).arrow(-1, empty)).toBeNull();
  });

  it('begins the walk again from the newest once the field is edited, a line is sent or the chat begins anew', () => {
    const typed = ['first', 'second'], h = historyOf(() => typed), empty = { text: '', caret: 0 };
    expect([h.arrow(-1, empty), h.arrow(-1, { text: 'second', caret: 6 })]).toEqual(['second', 'first']);
    h.reset();
    expect(h.arrow(-1, { text: 'first!', caret: 6 })).toBeNull();
    expect(h.arrow(-1, empty)).toBe('second');
    typed.push('third');
    h.reset();
    expect(h.arrow(-1, empty)).toBe('third');
    typed.length = 0;
    h.reset();
    expect(h.arrow(-1, empty)).toBeNull();
  });

  it('leaves a recalled line of several rows to be edited: up only from its first row, down only from its last', () => {
    const h = historyOf(() => ['a\nb', 'c']), empty = { text: '', caret: 0 };
    expect(h.arrow(-1, empty)).toBe('c');
    expect(h.arrow(-1, { text: 'c', caret: 1 })).toBe('a\nb');
    expect([h.arrow(-1, { text: 'a\nb', caret: 3 }), h.arrow(1, { text: 'a\nb', caret: 1 })]).toEqual([null, null]);
    expect(h.arrow(1, { text: 'a\nb', caret: 3 })).toBe('c');
  });

  it('ends the walk once the field gains words by another hand', () => {
    const h = historyOf(() => ['first', 'second']);
    expect(h.arrow(-1, { text: '', caret: 0 })).toBe('second');
    const added = { text: 'second\nopen this page', caret: 0 };
    expect([h.arrow(-1, added), h.arrow(1, { ...added, caret: added.text.length })]).toEqual([null, null]);
  });

  it('leaves an arrow held with a modifier, or met while a word is composed, to the field', () => {
    let field = { text: '', caret: 0 };
    const c: Composer = { field: () => field, put: (text) => { field = { text, caret: text.length }; }, esc: () => ({ running: false, listOpen: false, askOpen: false }), stop: () => undefined, history: historyOf(() => ['first', 'second']) };
    expect([composerKey(c, { ...KEY, key: 'ArrowUp' }), field.text]).toEqual([true, 'second']);
    for (const held of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
      expect([composerKey(c, { ...KEY, ...held, key: 'ArrowUp' }), composerKey(c, { ...KEY, ...held, key: 'ArrowDown' }), field.text]).toEqual([false, false, 'second']);
    }
    expect([composerKey(c, { ...KEY, key: 'ArrowUp' }), field.text]).toEqual([true, 'first']);
  });

  it('moves inside a line that wraps before it walks: up only from the first row as drawn, down only from the last', () => {
    const h = historyOf(() => ['short', 'a long line that wraps']), long = 'a long line that wraps';
    expect(h.arrow(-1, { text: '', caret: 0 })).toBe(long);
    // A row above the caret: the arrow is the field's, and the walk still stands.
    expect([h.arrow(-1, { text: long, caret: long.length, above: true, below: false }), h.arrow(1, { text: long, caret: 0, above: false, below: true })]).toEqual([null, null]);
    expect(h.arrow(-1, { text: long, caret: 0, above: false, below: true })).toBe('short');
    expect(h.arrow(1, { text: 'short', caret: 5, above: false, below: false })).toBe(long);
    expect(h.arrow(1, { text: long, caret: long.length, above: true, below: false })).toBe('');
  });

  it('decides by the line breaks alone where the rows as drawn were not measured', () => {
    expect([onFirstRow({ text: 'one two', caret: 7 }), onLastRow({ text: 'one two', caret: 0 })]).toEqual([true, true]);
    expect([onFirstRow({ text: 'one two', caret: 7, above: true }), onLastRow({ text: 'one two', caret: 0, below: true })]).toEqual([false, false]);
    expect([onFirstRow({ text: 'a\nb', caret: 3, above: false }), onLastRow({ text: 'a\nb', caret: 0, below: false })]).toEqual([false, false]);
  });

  it('tells a drawn row above or below the caret only where one is surely there', () => {
    const none = { before: null, after: null };
    // One row, or the caret at an end: the field's own count says it, with nothing beside the caret measured.
    expect([rowsAround(4, 9, { rows: 1, ...none }), rowsAround(9, 9, { rows: 3, ...none }), rowsAround(0, 9, { rows: 3, ...none })]).toEqual([{ above: false, below: false }, { above: true, below: false }, { above: false, below: true }]);
    // Inside a line of three rows: by the rows of the characters beside the caret.
    expect([rowsAround(4, 30, { rows: 3, before: 1, after: 1 }), rowsAround(4, 30, { rows: 3, before: 0, after: 0 }), rowsAround(25, 30, { rows: 3, before: 2, after: 2 })]).toEqual([{ above: true, below: true }, { above: false, below: true }, { above: true, below: false }]);
    // At a soft wrap the caret may be drawn on either row, so neither counts against the walk.
    expect(rowsAround(10, 20, { rows: 2, before: 0, after: 1 })).toEqual({ above: false, below: false });
    // Nothing measured, or a count that is no count, says nothing.
    expect([rowsAround(4, 30, { rows: 3, ...none }), rowsAround(4, 30, null), rowsAround(9, 9, { rows: 0, ...none }), rowsAround(9, 9, { rows: Number.NaN, ...none })]).toEqual([{}, {}, {}, {}]);
  });
});
