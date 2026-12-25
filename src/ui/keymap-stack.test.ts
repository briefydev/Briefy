// The keys go to the dialog that is **drawn** — the top of the same stack the frame draws the top of (R7, R29).
// The owner's "hanging UI" (16Sept_Problems.md row 13, 2026-09-16): a re-attach re-opened the first-run picker
// under a card that had just arrived; the frame drew the card and the router asked the picker, so every letter
// and Space typed at the card died in `pickerKey`, and Enter chose a model on a dialog nobody could see.
import { keysCall } from '../core/rpc.js';
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { frontList } from '../evals/frame-fixture.js';
import { cardAsks, cardHere, typingIn } from './card-home.js';
import { commandForm, type CommandForm } from './command-form.js';
import { focusOf } from './derive.js';
import { emptyEditor, reduceEditor } from './editor.js';
import { routeKey, type Command, type KeyContext } from './keymap.js';
import { viewShown } from './modal-stack.js';
import type { NewPick } from './new-form.js';
import { PLAN_DEMO } from './screens/plan.js';
import type { Question } from './state.js';
import { MEMORY_DEMO } from './screens/opened-demo.js';

/** `#1 is asking … Type your answer`: a worker's question that takes words, as the owner saw it. */
const ASK: Question = { questionId: 'q-1', taskId: '1', text: 'Which file holds the config?', options: [], kind: 'question' };
/** What the daemon says before any front has been chosen: the list the first-run picker draws. */
const FIRST_RUN = frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: false });
const ENTER = { ...NO_KEYS, return: true };

/** The first-run picker open, and the card drawn over it — the keys are the card's while the draft is empty. */
const overPicker = (over: Partial<KeyContext> = {}): KeyContext => keyContext({ ui: { ...keyContext().ui, picking: true }, fronts: FIRST_RUN, question: ASK, focus: 'card', ...over });

describe('a card drawn over the first-run picker', () => {
  it('a letter reaches the composer — the picker underneath is not asked', () => {
    expect(routeKey(overPicker({ input: 'h' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'h' } });
  });

  it('Space addresses the card, as its legend says', () => {
    expect(routeKey(overPicker({ input: ' ' }))).toContainEqual({ type: 'patch', patch: { answering: ASK.questionId, choice: 0 } });
  });

  it('Enter on the addressed card sends the answer, never the picker’s choice', () => {
    const typed = reduceEditor(emptyEditor(), { type: 'insert', text: 'src/config.ts' });
    const c = overPicker({ key: ENTER, focus: 'input', editor: typed });
    const sent = routeKey({ ...c, ui: { ...c.ui, answering: ASK.questionId } });
    expect(sent).toEqual([{ type: 'submit' }]);
    expect(sent.some((x) => x.type === 'pick')).toBe(false);
  });

  it('the picker gets the keys back when the card goes', () => {
    expect(routeKey(overPicker({ key: ENTER, focus: 'input', question: null }))).toEqual([{ type: 'pick', index: 0, role: 'front' }]);
  });
});

// Walk 7, 2026-11-29: the first line in a new folder was typed at "Choose who answers"; its letters died and Enter chose.
describe('a line typed at the first-run picker', () => {
  const atPicker = (over: Partial<KeyContext> = {}): KeyContext => keyContext({ ui: { ...keyContext().ui, picking: true }, fronts: FIRST_RUN, focus: 'input', ...over });
  const drafted = reduceEditor(emptyEditor(), { type: 'insert', text: 'add a stats' });
  it('goes to the draft letter by letter, a digit and Backspace too once it has begun', () => {
    expect(routeKey(atPicker({ input: 'a' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'a' } });
    expect(routeKey(atPicker({ input: '2', editor: drafted }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: '2' } });
    expect(routeKey(atPicker({ key: { ...NO_KEYS, backspace: true }, editor: drafted })).some((x) => x.type === 'edit')).toBe(true);
  });
  it('leaves a digit before any letter, the arrows and Enter to the picker', () => {
    expect(routeKey(atPicker({ input: '1' }))).toEqual([{ type: 'pick', index: 0, role: 'front' }]);
    expect(routeKey(atPicker({ key: ENTER, editor: drafted }))).toEqual([{ type: 'pick', index: 0, role: 'front' }]);
  });
});

/** Your own CLI in a room, holding the keys — and what is open over it. */
const inRoom = (over: Partial<KeyContext> = {}, ui: Partial<KeyContext['ui']> = {}): KeyContext => {
  const base = keyContext();
  return { ...base, focus: 'pty', attachedScreen: true, ...over, ui: { ...base.ui, attached: '110', focus: 'pty', ...ui } };
};
const ESC = { ...NO_KEYS, escape: true };
const CTRL = { ...NO_KEYS, ctrl: true };
const intoRoom = (sent: readonly unknown[]): boolean => sent.some((c) => typeof c === 'object' && c !== null && 'method' in c && c.method === 'task.keys');

describe('a dialog you open over the room you are in (the owner, 2026-10-01: "modal is not getting preference in room")', () => {
  it('the + box takes a letter, and the CLI under it gets none', () => {
    const sent = routeKey(inRoom({ input: 'e' }, { newTask: '' }));
    expect(sent).toMatchObject([{ type: 'patch', patch: { newTask: 'e', newDraft: { text: 'e', cursor: 1 } } }]);
    expect(intoRoom(sent)).toBe(false);
  });

  it('Esc closes the box and nothing else: the room keeps the keys and hears nothing', () => {
    const sent = routeKey(inRoom({ key: ESC, named: 'escape' }, { newTask: 'half a line' }));
    expect(sent).toContainEqual({ type: 'patch', patch: { newTask: null } });
    expect(sent.some((c) => c.type === 'patch' && ('focus' in c.patch || 'attached' in c.patch))).toBe(false);
    expect(intoRoom(sent)).toBe(false);
  });

  it('with nothing open over it, Esc is the CLI\'s own, as the owner asked (2026-09-26)', () => {
    expect(routeKey(inRoom({ key: ESC, named: 'escape' }))).toContainEqual({ type: 'call', method: 'task.keys', params: keysCall('110', '\u001b') });
  });

  it('Esc never throws away a view that waits unseen behind the room', () => {
    const sent = routeKey(inRoom({ key: ESC, named: 'escape' }, { newTask: '', screen: { kind: 'memory', memory: MEMORY_DEMO } }));
    expect(sent).toContainEqual({ type: 'patch', patch: { newTask: null } });
    expect(sent.some((c) => c.type === 'patch' && 'screen' in c.patch)).toBe(false);
  });

  it('^Q still leaves the room while the box is up', () => {
    expect(routeKey(inRoom({ input: 'q', key: CTRL }, { newTask: '' }))).toContainEqual({ type: 'call', method: 'task.detach', params: { taskId: '110' } });
  });

  it('Enter files the box and leaves the room the ^Q way, so your next line is never the room\'s prompt', () => {
    const sent = routeKey(inRoom({ key: ENTER }, { newTask: 'add a test' }));
    expect(sent).toContainEqual({ type: 'call', method: 'task.detach', params: { taskId: '110' } });
    expect(sent).toContainEqual({ type: 'file-task', text: 'add a test' });
  });

  it('the dial opened over the room closes on Esc, where before no key could reach it', () => {
    expect(routeKey(inRoom({ key: ESC, named: 'escape' }, { dial: true }))).toContainEqual({ type: 'patch', patch: { dial: false, dialPick: null } });
  });
});

describe('the + box over the composer takes its keys before the chords under it', () => {
  const box = (over: Partial<KeyContext>): KeyContext => keyContext({ ...over, ui: { ...keyContext().ui, newTask: 'abc' } });

  it('^C clears it, as its legend says — it never arms a quit', () => {
    expect(routeKey(box({ input: 'c', key: CTRL }))).toMatchObject([{ type: 'patch', patch: { newTask: '', newDraft: { text: '', cursor: 0 } } }]);
  });

  it('⇧⇥ moves no permission dial unseen under it', () => {
    const sent = routeKey(box({ input: '', key: { ...NO_KEYS, shift: true, tab: true } }));
    expect(sent.some((c) => c.type === 'call' && c.method === 'profile.set')).toBe(false);
  });

  it('^A arms no prefix under it, so ^A a cannot attach beneath it', () => {
    const sent = routeKey(box({ input: 'a', key: CTRL }));
    expect(sent.some((c) => c.type === 'patch' && 'prefix' in c.patch)).toBe(false);
  });
});

/** A permission ask that arrives unasked: a digit and Enter answer it, `y` `n` `a` move its bar. */
const PERMISSION: Question = { questionId: 'q-2', taskId: '1', text: 'run npm test?', options: ['allow', 'always', 'deny'], kind: 'permission' };
/** One key with that card pending, through the session's own readings: which card is drawn here, and whose the keys are. */
const arriving = (ui: Partial<KeyContext['ui']>, input: string, key: Partial<KeyContext['key']> = {}): Command[] => {
  const base = keyContext();
  // On the Briefy tab, where every card opens.
  const now = { ...base.ui, cockpit: { ...base.ui.cockpit, front: true }, ...ui };
  const question = cardHere([PERMISSION], now);
  return routeKey({ ...base, input, key: { ...NO_KEYS, ...key }, ui: now, question, focus: focusOf(now, { question, login: null }, base.editor) });
};
const answers = (sent: readonly Command[]): boolean => sent.some((c) => c.type === 'call' && c.method === 'question.answer');
/** `/tell`-like form, its one field holding these words. */
const formTyping = (text: string): CommandForm => ({
  ...commandForm({ name: '/note', title: 'Note', operations: [{ title: 'Note', detail: '', line: '/note {words}', fields: [{ key: 'words', label: 'Words', hint: '' }] }] }, 1),
  editing: 'words', editor: reduceEditor(emptyEditor(), { type: 'set', text }),
});

describe('a card that arrives while you type in a box you opened', () => {
  it.each(['a', 'y', 'n', 'k', '1', ' '])('%j is a letter of the + box’s line, and answers nothing', (input) => {
    const sent = arriving({ newTask: 'add' }, input);
    expect(answers(sent)).toBe(false);
    expect(sent).toMatchObject([{ type: 'patch', patch: { newTask: `add${input}` } }]);
  });

  it('Enter files the line you typed, never the answer the card has its bar on', () => {
    const sent = arriving({ newTask: 'add a test' }, '', { return: true });
    expect(answers(sent)).toBe(false);
    expect(sent).toContainEqual({ type: 'file-task', text: 'add a test' });
  });

  it('a letter is a letter of a command form’s field', () => {
    const sent = arriving({ commandForm: formTyping('use the v') }, 'a');
    expect(answers(sent)).toBe(false);
    expect(sent).toMatchObject([{ type: 'patch', patch: { commandForm: { editor: { text: 'use the va' } } } }]);
  });

  it('a view that arrives meanwhile waits under the box too', () => {
    expect(arriving({ newTask: 'add', screen: { kind: 'memory', memory: MEMORY_DEMO } }, 'a')).toMatchObject([{ type: 'patch', patch: { newTask: 'adda' } }]);
  });

  it.each([
    ['an empty + box', { newTask: '' }],
    ['a form with nothing typed', { commandForm: formTyping('') }],
    ['no box', {}],
  ])('still answers over %s: a card outranks a dialog with no words in it', (_name, ui) => {
    expect(arriving(ui, 'a')).toEqual([{ type: 'patch', patch: { choice: 1 } }]);
    expect(arriving(ui, '2')).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-2', answer: 'always' }, said: '#1 · allowed, and remembered' });
  });
});

describe('what waits under a box being typed in', () => {
  const PLAN: Question = { questionId: 'q-3', text: 'the plan', options: ['go', 'no'], kind: 'plan' };
  const PICK: NewPick = { on: 'task', offers: [], model: 0, effort: 0 };
  const view = { kind: 'memory', memory: MEMORY_DEMO } as const;

  it('is not thrown away by the Esc that is the box’s', () => {
    const sent = arriving({ newTask: 'add', screen: view }, '', { escape: true });
    expect(sent.some((c) => c.type === 'patch' && 'screen' in c.patch)).toBe(false);
    expect(sent.some((c) => c.type === 'patch' && c.patch.newTask === null)).toBe(true);
  });

  it('is never Briefy’s own ask for a key: that card has the keys, and a task’s secret still waits', () => {
    const key: Question = { questionId: 'key-1', text: 'Paste your key', options: [], kind: 'question', secret: true };
    const ui = { ...keyContext().ui, cockpit: { ...keyContext().ui.cockpit, front: true }, newTask: 'fix the login' };
    expect(cardHere([PERMISSION, key], ui)).toEqual(key);
    expect(cardAsks([key], ui, { breakpoint: false })).toBeNull();
    expect(cardHere([PERMISSION, { ...key, taskId: '1' }], ui)).toBeNull();
    // A card summoned and put away, or the oldest one, is not drawn in its place; hidden, it stops none of the others.
    expect(cardHere([PERMISSION, key], { ...ui, summoned: 'q-2', cardHidden: 'q-2' })).toEqual(key);
    expect(cardHere([PERMISSION, key], { ...ui, newTask: null })).toEqual(key);
    // Not over one being answered in words, until that is answered or put away.
    expect(cardHere([PERMISSION, key], { ...ui, newTask: null, answering: 'q-2' })).toEqual(PERMISSION);
    expect(cardHere([PERMISSION, key], { ...ui, newTask: null, answering: 'q-2', cardHidden: 'q-2' })).toEqual(key);
    expect(cardHere([PERMISSION, key], { ...ui, newTask: null, cardHidden: 'key-1' })).toEqual(PERMISSION);
  });

  it('is opened by the leave chord alone, and then answers', () => {
    const base = keyContext(), ui = { ...base.ui, cockpit: { ...base.ui.cockpit, front: true }, newTask: 'add' };
    const asks = cardAsks([PERMISSION], { ...ui }, { breakpoint: false });
    expect(asks).toEqual(PERMISSION);
    const opened = routeKey({ ...base, input: 'q', key: { ...NO_KEYS, ctrl: true }, ui, asks, question: null, focus: focusOf(ui, { question: null, login: null }, base.editor) });
    expect(opened.some((c) => c.type === 'patch' && c.patch.summoned === 'q-2')).toBe(true);
    const up = { ...ui, summoned: 'q-2' };
    expect([cardHere([PERMISSION], up), cardAsks([PERMISSION], up, { breakpoint: false })]).toEqual([PERMISSION, null]);
  });

  it('a summoned plan card opens its plan over the box', () => {
    const base = keyContext(), screen: typeof base.ui.screen = { kind: 'plan', plan: PLAN_DEMO };
    const shown = (summoned: string | null): boolean => viewShown({ ui: { ...base.ui, newTask: 'add', screen, summoned }, question: PLAN }) !== null;
    expect([shown(null), shown('q-3')]).toEqual([false, true]);
  });

  it.each<readonly [string, Partial<NewPick>]>([['a key', { key: 'sk' }], ['a filter', { panel: { filter: 'op', at: 0 } }]])('waits for %s typed in the box as for its line', (_name, part) => {
    expect(typingIn({ newTask: '', newPick: { ...PICK, ...part } })).toBe(true);
    expect(typingIn({ newTask: null, newPick: { ...PICK, ...part } })).toBe(false);
  });
});

it.each(['input', 'pty', 'help', 'repos', 'files', 'card'] as const)('F2 opens the existing new-task form from %s', (focus) => {
  const c = keyContext({ focus, named: 'f2' });
  expect(routeKey(c)).toEqual([{ type: 'open-new-task' }]);
  expect(routeKey({ ...c, ui: { ...c.ui, settings: { tab: 0, row: 0, search: null, input: null } } })).toEqual([{ type: 'open-new-task' }]);
});

it('F2 opens over a held terminal and modified F2 keeps belonging to that terminal', () => {
  expect(routeKey(inRoom({ named: 'f2' }))).toEqual([{ type: 'open-new-task' }]);
  expect(routeKey(inRoom({ named: 'f2', key: { ...NO_KEYS, shift: true } }))).toEqual([
    { type: 'call', method: 'task.keys', params: keysCall('110', '\u001b[1;2Q') },
  ]);
});
