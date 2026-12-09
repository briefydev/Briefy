// Task row 66: the rules a worker's name keeps, read by the daemon's `/rename`, the client's `^A ,` and the row menu.
import { describe, expect, it } from 'vitest';
import { NAME_CHARS, nameOf, nameRefusal, namedTask, namesWork, renameFill, sameName, suggestedName, UNTITLED, untitled } from './task-name.js';

describe('a name you can type back', () => {
  it('is one word: spaces become one dash, what cannot be seen goes, no dash doubled or at an end', () => {
    expect(nameOf('  eth   check ')).toBe('eth-check');
    expect(nameOf('a -- b')).toBe('a-b');
    // An escape and a zero-width space are not part of any name: no sequence reaches the screen through one.
    expect(nameOf('eth​check\u001b[31m')).toBe('ethcheck[31m');
    expect(nameOf('​')).toBe('');
  });

  it('is refused when it is empty, too long, a number Briefy uses, a word a task slot reads, or taken here', () => {
    expect(nameRefusal('', null)).toContain('nothing is left');
    expect(nameRefusal('x'.repeat(NAME_CHARS + 1), null)).toBe(`a name is at most ${String(NAME_CHARS)} characters — ${'x'.repeat(NAME_CHARS + 1)} has ${String(NAME_CHARS + 1)}`);
    for (const handle of ['142', '#9', 'g2']) expect(nameRefusal(handle, null)).toContain('reads as a task');
    expect(nameRefusal('ALL', null)).toContain('already means something');
    expect(nameRefusal('eth', '142')).toBe('#142 here already goes by eth');
    expect(nameRefusal('eth-check', null)).toBe('');
    expect(nameRefusal('x'.repeat(NAME_CHARS), null)).toBe('');
  });

  it('is found whatever its case, and a number is never read as one', () => {
    expect(namedTask([{ id: '5', name: 'ETH-check' }, { id: '6', name: '' }], 'eth-check')).toBe('5');
    expect(namedTask([{ id: '5', name: '6' }], '6')).toBeNull();
    expect(namedTask([{ id: '6', name: '' }], '')).toBeNull();
    expect([sameName('', ''), sameName('A', 'a')]).toEqual([false, true]);
  });
});

describe('a name to take, for free', () => {
  it('is the line’s words the way a branch is named, as many whole words as fit', () => {
    expect(suggestedName('fix the flaky timer test')).toBe('fix-flaky-timer-test');
    expect(suggestedName('check if devonline lisbon accepted my profile')).toBe('check-if-devonline');
    expect(suggestedName('Implement the todo list component rendering all todos')).toBe('implement-todo-list');
  });

  it('is none for a greeting, an empty line, or an agent no prompt has named', () => {
    expect([suggestedName('hi'), suggestedName(''), suggestedName(`Aider${UNTITLED}`), suggestedName('room · aider')]).toEqual(['', '', '', '']);
    expect([untitled(`Aider${UNTITLED}`), untitled('room · aider'), untitled('fix it')]).toEqual([true, true, false]);
  });

  // The owner's board: six of sixteen agents were titled by a greeting. One word names no work.
  it('waits for a line of two words or more to name an agent', () => {
    expect([namesWork('hi'), namesWork(' Hello '), namesWork('introduce yourself')]).toEqual([false, false, true]);
  });
});

describe('the rename box ^A , and the row menu open', () => {
  it('carries the name, else the suggestion, else room to type one', () => {
    // The rename box opens on these (task row 113): its own name, else one to take, else nothing.
    expect(renameFill({ name: 'eth', brief: 'x y' })).toBe('eth');
    expect(renameFill({ name: '', brief: 'fix the flaky timer test' })).toBe('fix-flaky-timer-test');
    expect(renameFill({ name: '', brief: 'hi' })).toBe('');
    expect(renameFill(undefined)).toBe('');
  });
});
