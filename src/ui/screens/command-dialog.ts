import { choicesOf, fieldOf, lineOf, operationOf, type CommandForm } from '../command-form.js';
import type { Modal } from './cockpit.js';
import { BLANK, options, quiet, type Option } from './dialog.js';
import { rangeOf } from '../editor.js';

const itemsOf = (f: CommandForm): readonly Option[] => {
  const op = operationOf(f);
  if (f.editing !== null) return choicesOf(f).map((x) => ({ label: x.label, description: x.description ?? '', current: x.value === f.values[f.editing ?? ''] }));
  if (op === undefined) return f.spec.operations.map((x) => ({ label: x.title, description: x.detail }));
  return [...op.fields.map((x) => {
    const chosen = (x.choices ?? f.known[x.key])?.find((c) => c.value === f.values[x.key]);
    return { label: `${x.label}: ${chosen?.label ?? f.values[x.key] ?? ''}`, description: chosen?.description ?? x.hint };
  }), { label: f.busy ? 'Working…' : f.completed === true ? 'Response received · Esc goes back' : op.title, description: lineOf(f) }];
};
export const commandDialog = (f: CommandForm, room: number): Modal => {
  const op = operationOf(f);
  const field = fieldOf(f);
  const intro = field?.hint ?? op?.detail ?? 'Choose what you want to do.';
  const preview = f.preview?.line === lineOf(f) ? f.preview.text : '';
  const head = [...quiet(intro, { room, kind: 'opened' }), ...(preview === '' ? [] : quiet(preview, { room, kind: 'opened' })), BLANK];
  const drawn = options(itemsOf(f), { bar: f.at, room, kind: 'opened' });
  const empty = emptyChoices(f, drawn.length, room);
  const message = messageRows(f, room);
  const before = head.length;
  return {
    id: 'command', kind: 'opened', title: `${f.spec.title}${field === undefined ? '' : ` · ${field.label}`}`,
    cells: [...head, ...drawn.flat(), ...empty, ...message],
    picks: [...head.map(() => null), ...drawn.flatMap((lines, i) => lines.map(() => i)), ...empty.map(() => null), ...message.map(() => null)],
    at: before + drawn.slice(0, Math.max(0, f.at)).reduce((n, lines) => n + lines.length, 0),
    ...fieldInput(f),
    keys: keysOf(f),
  };
};
const keysOf = (f: CommandForm): NonNullable<Modal['keys']> => {
  const field = fieldOf(f);
  const free = field !== undefined && field.source === undefined && field.choices === undefined;
  return [{ key: '↵', word: enterWord(f) }, { key: '↑↓', word: free ? 'move cursor' : 'move' }, ...(free ? [{ key: 'shift+enter', word: 'new line' }] : []), { key: 'pgup/pgdn', word: 'read' }, { key: 'esc', word: 'back' }];
};

const enterWord = (f: CommandForm): string => fieldOf(f) !== undefined ? 'keep field' : operationOf(f) === undefined ? 'open' : 'choose / continue';
const emptyChoices = (f: CommandForm, count: number, room: number): Modal['cells'] => {
  const field = fieldOf(f);
  if (field === undefined || (field.source === undefined && field.choices === undefined) || count > 0) return [];
  return quiet(f.busy ? 'Loading choices…' : 'No matching choices. Change the search or press Esc to go back.', { room, kind: 'opened' });
};

const messageRows = (f: CommandForm, room: number): Modal['cells'] => f.message === '' ? [] : [BLANK, ...quiet(`${f.bad ? 'Could not continue: ' : ''}${f.message}`, { room, kind: 'opened' })];

const fieldInput = (f: CommandForm): Partial<Modal> => {
  const field = fieldOf(f);
  return field === undefined ? {} : { input: f.editor.text, inputCursor: f.editor.cursor, inputSelection: rangeOf(f.editor), placeholder: field.source === undefined ? field.label : `Search ${field.label.toLowerCase()}`, inputMark: '› ' };
};
