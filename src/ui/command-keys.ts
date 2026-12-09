import { choicesOf, fieldOf, operationOf, type CommandForm } from './command-form.js';
import { expandPastes, reduceEditor } from './editor.js';
import type { Command, KeyContext } from './keymap.js';
import { fieldEdit, patch } from './keymap-cmd.js';
import { wideIn } from './screens/cockpit-dialog.js';
import { fieldWidth } from './screens/dialog-rows.js';

const changed = (f: CommandForm, p: Partial<CommandForm>): Command[] => [patch({ commandForm: { ...f, ...p, scrolling: false }, modalScroll: 0 })];
const freeField = (f: CommandForm): boolean => {
  const field = fieldOf(f);
  return field?.source === undefined && field?.choices === undefined;
};
const fieldBack = (f: CommandForm): Command[] => {
  const free = freeField(f);
  return changed(f, { editing: null, busy: false, at: Math.max(0, operationOf(f)?.fields.findIndex((x) => x.key === f.editing) ?? 0), ...(free && f.editing !== null ? { values: { ...f.values, [f.editing]: expandPastes(f.editor) } } : {}) });
};
const back = (c: KeyContext, f: CommandForm): Command[] => {
  if (f.editing !== null) return fieldBack(f);
  if (f.operation !== null && f.spec.operations.length > 1) return changed(f, { operation: null, at: f.operation, message: '', bad: false });
  const parent = c.ui.commandReturn ?? null;
  return [patch({ commandForm: null, modalScroll: 0, ...(parent === null ? {} : { ...parent, commandReturn: null }) })];
};
const editing = (c: KeyContext, f: CommandForm): Command[] => {
  const choices = choicesOf(f);
  const moved = moveChoice(c, f, choices.length);
  if (moved !== null) return moved;
  if (c.key.return && !c.key.shift) return acceptField(f, choices);
  const action = c.key.return && c.key.shift ? { type: 'newline' as const } : fieldEdit(c.input, c.key);
  return action === null ? [] : changed(f, { editor: reduceEditor(f.editor, action, { cols: fieldWidth(wideIn(c.dialogCols ?? c.columns)) }), at: 0 });
};
const moveChoice = (c: KeyContext, f: CommandForm, count: number): Command[] | null => {
  if (freeField(f) || (!c.key.upArrow && !c.key.downArrow)) return null;
  return changed(f, { at: Math.max(-1, Math.min(count - 1, f.at + (c.key.upArrow ? -1 : 1))) });
};
const acceptField = (f: CommandForm, choices: ReturnType<typeof choicesOf>): Command[] => {
    const value = choices[f.at]?.value ?? expandPastes(f.editor);
    const at = operationOf(f)?.fields.findIndex((x) => x.key === f.editing) ?? 0;
    return [...changed(f, { ...fieldValues(f, value), completed: false, editing: null, at: at + 1 }), { type: 'command-ui', action: { kind: 'refresh' } }];
};
const fieldValues = (f: CommandForm, value: string): Partial<CommandForm> => {
  const key = f.editing ?? '';
  const dependent = key === 'task' ? ['turn', 'finding'] : key === 'url' ? ['recording'] : [];
  const cleared = Object.fromEntries(dependent.map((name) => [name, '']));
  const unknown = Object.fromEntries(dependent.map((name) => [name, []]));
  return { values: { ...f.values, ...cleared, [key]: value }, known: { ...f.known, ...unknown } };
};
export const commandKey = (c: KeyContext): Command[] => {
  const f = c.ui.commandForm;
  if (f === undefined || f === null) return [];
  if (c.key.escape) return back(c, f);
  if (f.busy) return [];
  if (c.key.pageDown || c.key.pageUp) return [{ type: 'scroll-modal', by: c.key.pageUp ? -1 : 1, unit: 'pages' }];
  if (f.editing !== null) return editing(c, f);
  return formKey(c, f);
};
const formKey = (c: KeyContext, f: CommandForm): Command[] => {
  const op = operationOf(f);
  const count = op === undefined ? f.spec.operations.length : op.fields.length + 1;
  if (c.key.upArrow || c.key.downArrow || c.key.tab) return changed(f, { at: (f.at + (c.key.upArrow || c.key.shift ? -1 : 1) + count) % count });
  if (!c.key.return) return [];
  return [{ type: 'command-ui', action: { kind: op === undefined ? 'choose' : f.at < op.fields.length ? 'edit' : 'submit', index: f.at } }];
};
