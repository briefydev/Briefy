// A key is typed inside its own card (task row 125): the card draws the field — the ask, where to get one, the dots —
// the composer under it draws none of it, Enter sends it without a trace in the history, and Esc takes the half-typed
// line away with the card.
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { placeholderOf } from '../derive.js';
import { emptyEditor, reduceEditor, submitSecret } from '../editor.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import { keyContext } from '../../evals/kit.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { secretCard } from './secret-card.js';
import type { Question } from '../state.js';

const KEY_CARD: Question = { questionId: 'k1', text: 'Paste your API key\nFrom example.com → API keys · stays on this machine', options: [], kind: 'question', secret: true };

/** The frame's rows as text, with a key typed into the card's line. */
const drawn = (typed: string): readonly string[] => {
  const f = wideFrame({ question: KEY_CARD, editor: { ...wideFrame().editor, text: typed, cursor: typed.length } });
  return cockpitScreen(cockpitFrom(f)).rows.map((r) => r.cells.map((c) => c.text).join(''));
};

describe('a key card', () => {
  it('holds its own field: the ask, where to get one, and one dot per character', () => {
    const rows = drawn('sk-test-0123456789');
    expect(rows.some((r) => r.includes('Paste your API key'))).toBe(true);
    expect(rows.some((r) => r.includes('From example.com → API keys · stays on this machine'))).toBe(true);
    expect(rows.filter((r) => r.includes('•'.repeat(18))).length).toBe(1);
    expect(rows.some((r) => r.includes('sk-test'))).toBe(false);
  });

  // 2026-11-27 (the owner: "extremely smooth with links for someone who is creating api key from here"): the page that
  // makes the key is an address, drawn as a link — never the words of a path of menus to click through.
  it('draws the page that makes the key as a link, whole on one row, and links nothing in a card that names no address', () => {
    const page = 'https://keys.example.com/settings/keys';
    const card: Question = { ...KEY_CARD, text: `Paste your API key\nMake one at ${page} · stays on this machine` };
    const built = (q: Question): readonly (readonly [string, string | undefined, string])[] => secretCard(q, { typed: '', title: '', room: 70 }).cells.flat().map((cell) => [cell.text, cell.link, cell.ink]);
    expect(built(card).filter(([, link]) => link !== undefined)).toEqual([[page, page, 'accent']]);
    // The mark that ends its sentence is no part of the address.
    for (const after of [';', ').', ',']) expect(built({ ...card, text: `Not kept\npaste the key from ${page}${after} then save` }).filter(([, link]) => link !== undefined), after).toEqual([[page, page, 'accent']]);
    expect(built(KEY_CARD).some(([, link]) => link !== undefined)).toBe(false);
    // On the screen: the whole address on one row, in the link's ink, where a terminal finds it to open.
    const onScreen = cockpitScreen(cockpitFrom(wideFrame({ question: card }))).rows.flatMap((r) => r.cells).filter((cell) => cell.text.includes('https://'));
    expect(onScreen.map((cell) => [cell.text, cell.ink])).toEqual([[page, 'accent']]);
  });

  it('says where to type while it is empty, and the composer points at it', () => {
    const rows = drawn('');
    expect(rows.some((r) => r.includes('paste it here'))).toBe(true);
    expect(rows.some((r) => r.includes('Type your answer, then Enter'))).toBe(false);
    expect(placeholderOf(keyContext().ui, { busy: false, focus: 'card', card: KEY_CARD })).toBe('Type in the card above');
  });

  it('is sent without a trace in the history', () => {
    const typed = reduceEditor(emptyEditor(), { type: 'insert', text: 'sk-test-0123456789' });
    const sent = submitSecret(typed);
    expect(sent.text).toBe('sk-test-0123456789');
    expect(sent.editor.text).toBe('');
    expect(sent.editor.history).toEqual([]);
  });

  it('takes the half-typed line away and cancels when Esc goes back, even after focus returned to input', () => {
    const c = keyContext({ key: { ...NO_KEYS, escape: true }, focus: 'input', question: KEY_CARD, editor: { ...emptyEditor(), text: 'sk-tes', cursor: 6 } });
    expect(routeKey(c)).toContainEqual({ type: 'edit', action: { type: 'clear' } });
    expect(routeKey(c)).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'k1', answer: '' } });
  });

  it('Enter saves the field with the board selected behind it', () => {
    const c = keyContext({ key: { ...NO_KEYS, return: true }, focus: 'input', question: KEY_CARD, editor: { ...emptyEditor(), text: 'sk-test', cursor: 7 } });
    expect(routeKey({ ...c, ui: { ...c.ui, selected: '164', focus: 'input' } })).toEqual([{ type: 'submit' }]);
    expect(drawn('sk-test').some((row) => row.includes('Save') && row.includes('Back'))).toBe(true);
  });
});
