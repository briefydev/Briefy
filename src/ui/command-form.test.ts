import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { NO_KEYS, routeKey, type Command, type Ui } from './keymap.js';
import { commandForm, invalidField, lineOf, selectOperation, type CommandForm } from './command-form.js';
import { specFor } from './command-spec.js';
import { reduceEditor } from './editor.js';
import { commandDialog } from './screens/command-dialog.js';
import { headRowsOf } from './screens/dialog-rows.js';
import { searchedPicker } from './picker-search.js';
import { frontList } from '../evals/frame-fixture.js';
import { topModal } from './modal-stack.js';

const form = (name: string): CommandForm => {
  const spec = specFor(name);
  if (spec === null) throw new Error(`Missing flow ${name}`);
  return commandForm(spec, 1);
};
const patchOf = (commands: readonly Command[]): Partial<Ui> => commands.reduce<Partial<Ui>>((ui, c) => c.type === 'patch' ? { ...ui, ...c.patch } : ui, {});
const press = (f: CommandForm, input: string, keys: Partial<typeof NO_KEYS> = {}) => routeKey(keyContext({ input, key: { ...NO_KEYS, ...keys }, ui: { ...keyContext().ui, commandForm: f } }));
const edited = (f: CommandForm, input: string, keys: Partial<typeof NO_KEYS> = {}): CommandForm => {
  const next = patchOf(press(f, input, keys)).commandForm;
  if (next === undefined || next === null) throw new Error('The field did not keep its form');
  return next;
};

describe('guided command choices', () => {
  it('requires actual known choices before it can build an actionable task request', () => {
    const f = { ...form('/undo'), values: { task: '7', turn: '2' } };
    expect(invalidField(f)).toContain('current list');
    const chosen = { ...f, known: { task: [{ value: '7', label: 'Fix layout' }], turn: [{ value: '2', label: 'Change padding' }] } };
    expect(invalidField(chosen)).toBeNull();
    expect(lineOf(chosen)).toBe('/undo 7 2');
  });
  it('clears a turn selection when its task changes, so undo cannot target another task’s turn', () => {
    const f = { ...form('/undo'), editing: 'task', values: { task: '7', turn: '2' }, known: { turn: [{ value: '2', label: 'Old turn' }] }, choices: [{ value: '9', label: 'New task' }] };
    const next = patchOf(press(f, '', { return: true })).commandForm;
    expect(next?.values).toEqual({ task: '9', turn: '', finding: '' });
    expect(next?.known['turn']).toEqual([]);
    expect(next === null || next === undefined ? '' : invalidField(next)).not.toBeNull();
  });
  it('keeps a selected target when leaving an empty search and preserves multiline free text', () => {
    const f = { ...form('/undo'), editing: 'task', values: { task: '7' }, editor: reduceEditor(form('/undo').editor, { type: 'set', text: 'no match' }) };
    expect(patchOf(press(f, '', { escape: true })).commandForm?.values['task']).toBe('7');
    const draft = { ...form('/race'), editing: 'brief', editor: reduceEditor(form('/race').editor, { type: 'set', text: 'First line' }) };
    expect(patchOf(press(draft, '', { return: true, shift: true })).commandForm?.editor.text).toBe('First line\n');
  });
  it.each(['return', 'escape'] as const)('keeps a long pasted brief whole on %s, including its indentation', (key) => {
    const text = Array.from({ length: 25 }, (_, i) => `Requirement ${String(i)}\n    preserve this indentation`).join('\n');
    const f = { ...form('/race'), editing: 'brief', editor: reduceEditor(form('/race').editor, { type: 'insert', text }) };
    expect(f.editor.text).toContain('[Pasted text');
    const next = patchOf(press(f, '', { [key]: true })).commandForm;
    expect(next?.values['brief']).toBe(text);
    expect(next === null || next === undefined ? '' : lineOf(next)).toBe(`/race ${text}`);
  });
  it('moves the cursor through free text and gives it editing hints instead of an empty choice list', () => {
    const f = { ...form('/race'), editing: 'brief', editor: reduceEditor(form('/race').editor, { type: 'set', text: 'first\nsecond' }) };
    const next = patchOf(press(f, '', { upArrow: true })).commandForm;
    expect(next?.editor.cursor).toBe(5);
    const dialog = commandDialog(f, 70);
    expect(dialog.inputCursor).toBe(f.editor.cursor);
    expect(dialog.cells.flat().map((c) => c.text).join('')).not.toContain('No matching choices');
    expect(dialog.keys).toContainEqual({ key: 'shift+enter', word: 'new line' });
  });
  it('edits from Home and End, deletes forwards, and keeps Backspace and Undo distinct', () => {
    const base = selectOperation(form('/every'), 1);
    let f: CommandForm = { ...base, editing: 'when', editor: reduceEditor(base.editor, { type: 'set', text: 'day 09:00' }) };
    f = edited(f, '', { home: true });
    expect(f.editor.cursor).toBe(0);
    for (let i = 0; i < 4; i += 1) f = edited(f, '', { rightArrow: true });
    f = edited(f, '', { delete: true });
    expect(f.editor).toMatchObject({ text: 'day 9:00', cursor: 4 });
    f = edited(f, '', { end: true });
    expect(f.editor.cursor).toBe(8);
    f = edited(f, '', { backspace: true });
    expect(f.editor.text).toBe('day 9:0');
    f = edited(f, '_', { ctrl: true });
    expect(f.editor.text).toBe('day 9:00');
  });
  it.each([70, 24])('draws the selected text at width %s and replaces only that text', (width) => {
    const base = form('/race');
    let f: CommandForm = { ...base, editing: 'brief', editor: reduceEditor(base.editor, { type: 'set', text: 'first\nsecond line crosses a wrap' }) };
    f = edited(f, '', { home: true, shift: true });
    const dialog = commandDialog(f, width);
    const selected = headRowsOf(dialog, width).filter((row) => row.at.kind === 'input').flatMap((row) => row.cells).filter((cell) => cell.paint?.inverse).map((cell) => cell.text).join('');
    expect(selected).toBe('second line crosses a wrap');
    f = edited(f, 'replacement');
    expect(f.editor.text).toBe('first\nreplacement');
    f = edited(f, '', { home: true });
    f = edited(f, '', { end: true, shift: true });
    expect(commandDialog(f, width).inputSelection).toEqual({ from: 6, to: 17 });
    expect(edited(f, '', { return: true }).values['brief']).toBe('first\nreplacement');
  });
  it('preserves optional private visibility and cannot silently select a made-up source value', () => {
    const f = { ...form('/publish'), values: { name: 'demo', visibility: '' } };
    expect(invalidField(f)).toBeNull();
    expect(lineOf(f)).toBe('/publish demo');
  });
  it('keeps full errors and named actions in the dialog model at a narrow width', () => {
    const message = 'The connection failed. '.repeat(12) + 'Exact final reason';
    const dialog = commandDialog({ ...form('/context'), message, bad: true }, 42);
    const text = dialog.cells.flat().map((c) => c.text).join('');
    expect(text.replace(/\s+/gu, ' ')).toContain('Exact final reason');
    expect(dialog.keys).toContainEqual({ key: 'esc', word: 'back' });
    expect(dialog.keys).toContainEqual({ key: 'pgup/pgdn', word: 'read' });
  });
  it('a secret card and a nested model picker each take precedence over the parent form', () => {
    const c = keyContext({ question: { questionId: 'secret', text: 'Key', options: [], kind: 'question', secret: true } });
    expect(topModal({ ...c, ui: { ...c.ui, commandForm: form('/key') } })).toBe('card');
    expect(topModal({ ...c, question: null, fronts: frontList(), ui: { ...c.ui, commandForm: form('/switch'), picking: true } })).toBe('picker');
  });
  it('filtering model routes keeps original model indexes and payment labels', () => {
    const base = frontList();
    const fronts = [0, 1, 2].map((i) => ({ id: `fixture:${String(i)}`, model: `Model ${String(i)}`, short: '', mark: '', quota: 'api' as const, paid: 'API usage', priced: true, selected: i === 0 }));
    const result = searchedPicker({ ...base, fronts }, 'Model 2 API');
    expect(result.indexes).toEqual([2]);
    expect(result.list.fronts[0]?.paid).toBe('API usage');
    const c = keyContext({ fronts: { ...base, fronts }, input: '\r', key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, picking: true, pickQuery: 'Model 2 API' } });
    expect(routeKey(c)).toContainEqual({ type: 'pick', index: 2, role: 'front' });
    const search = { ...c, input: '/Model 2 API', key: NO_KEYS, ui: { ...c.ui, pickQuery: null } };
    expect(routeKey(search)).toContainEqual({ type: 'patch', patch: { pickQuery: 'Model 2 API', pick: -1 } });
  });
  it('a schedule removal selects a saved schedule instead of asking for its number', () => {
    const f = selectOperation(form('/every'), 2);
    expect(invalidField(f)).toContain('schedule');
    expect(f.spec.operations[2]?.fields[0]?.source).toBe('schedule');
  });
  it('pins the actual task ID and removes its pin with the same command grammar', () => {
    const f = { ...selectOperation(form('/pin'), 1), values: { task: '17', model: 'worker-a' } };
    expect(lineOf(f)).toBe('/pin 17 worker-a');
    expect(lineOf({ ...selectOperation(f, 3), values: { task: '17' } })).toBe('/pin 17');
  });
});
