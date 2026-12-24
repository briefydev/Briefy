// Which keys of a dialog act at once, and which wait to see whether a line begins with them.
import { describe, expect, it } from 'vitest';
import { frontList, paneInputOf, turnEvents, workerStarted } from '../evals/frame-fixture.js';
import { keyContext } from '../evals/kit.js';
import { isWord, letterAtDialog } from './dialog-letters.js';
import type { KeyContext, Ui } from './keymap.js';

const TASK = '58';
const at = 1_757_000_000_000;
const worker = { taskId: TASK, workerId: 'w-58', at };
const { edit, said } = turnEvents(worker);
const { watched } = paneInputOf({ events: [...workerStarted(worker), ...edit('e1', 'src/a.ts'), said('Added it.')], taskId: TASK, at, to: 120 });

const waits = (ui: Partial<Ui>, input: string, over: Partial<KeyContext> = {}): boolean | null =>
  letterAtDialog(keyContext({ input, watched, fronts: frontList(), ...over, ui: { ...keyContext().ui, ...ui } }))?.waits ?? null;

describe('a dialog’s own keys', () => {
  it.each([
    ['the timeline’s fork', { timeline: { taskId: TASK, at: 0 } }, 'f'],
    ['a model’s number', { picking: true }, '2'],
    ['the usage card’s status', { usage: { taskId: null } }, 's'],
  ] as const)('wait where they do more than turn a page: %s', (_name, ui, key) => {
    expect(waits(ui, key)).toBe(true);
  });

  it.each([
    ['a page of the usage card', { usage: { taskId: null } }, 'd'],
    ['a mode’s number', { dial: true }, '2'],
  ] as const)('act at once where they only change what is drawn: %s', (_name, ui, key) => {
    expect(waits(ui, key)).toBe(false);
  });

  it.each([
    ['a letter it has no use for', { usage: { taskId: null } }, 'x'],
    ['the picker’s search', { picking: true }, '/'],
    ['a letter of that search', { picking: true, pickQuery: 'b' }, '2'],
    ['no dialog', {}, 'd'],
  ] as const)('are not %s', (_name, ui, key) => {
    expect(waits(ui, key)).toBeNull();
  });
});

it('reads different letters as a word, and never numbers or one key pressed again', () => {
  expect(['mad', 'dw', 'dd', 'd', '23', ''].map(isWord)).toEqual([true, true, false, false, false, false]);
});
