// The letters a dialog uses are kept for the line they turn out to begin, and only while they are one word.
import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { NO_KEYS, type Command, type Ui } from './keymap.js';
import { createWholeWord, WORD_MS } from './whole-word.js';

const inserted = (commands: readonly Command[]): readonly string[] => commands.flatMap((c) => (c.type === 'edit' && c.action.type === 'insert' ? [c.action.text] : []));
const USAGE: Partial<Ui> = { usage: { taskId: null } };

/** The keys of a line at a dialog, `gap` apart: what each put in the composer. */
const typedAt = (dialog: Partial<Ui>, line: string, gap: number): readonly (readonly string[])[] => {
  let now = -gap;
  const route = createWholeWord((input, key) => keyContext({ input, key, now, ui: { ...keyContext().ui, ...dialog } }));
  return Array.from(line).map((input) => {
    now += gap;
    const commands: Command[] = [];
    route({ input, key: NO_KEYS, named: '' }, (c) => { commands.push(c); });
    return inserted(commands);
  });
};

describe('a line that starts with a dialog’s own key', () => {
  it.each([
    ['the usage card', USAGE, 'do', [[], ['do']]],
    ['the usage card, two of its keys first', USAGE, 'dwe', [[], [], ['dwe']]],
    ['the usage card, a blank next', USAGE, 'd ', [[], ['d ']]],
    ['the mode dial', { dial: true }, '2 ', [[], ['2 ']]],
  ] as const)('is whole at %s', (_name, dialog, line, lands) => {
    expect(typedAt(dialog, line, WORD_MS - 1)).toEqual(lands);
  });

  it('leaves out a key pressed on its own before it', () => {
    expect(typedAt(USAGE, 'do', WORD_MS)).toEqual([[], ['o']]);
  });

  it('acts on the key at once, with nothing held back', () => {
    const commands: Command[] = [];
    createWholeWord((input, key) => keyContext({ input, key, ui: { ...keyContext().ui, ...USAGE } }))({ input: 'd', key: NO_KEYS, named: '' }, (c) => { commands.push(c); });
    expect(commands).toEqual([{ type: 'patch', patch: { usage: { taskId: null, page: 'details' }, modalScroll: 0 } }]);
  });
});
