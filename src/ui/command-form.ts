import type { Ui } from './keymap.js';

import { emptyEditor, type Editor } from './editor.js';
import type { CommandChoice } from '../core/command-options.js';
export type { CommandChoice } from '../core/command-options.js';

export type ChoiceSource = 'task' | 'room' | 'queued' | 'ready' | 'repo' | 'cli' | 'model' | 'memory' | 'schedule' | 'team' | 'site' | 'server' | 'vendor' | 'turn' | 'finding' | 'recording' | 'chat' | 'goal';
export type CommandField = {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  readonly optional?: boolean;
  readonly token?: boolean;
  readonly source?: ChoiceSource;
  readonly choices?: readonly CommandChoice[];
  readonly initial?: string;
};
export type CommandOperation = {
  readonly title: string;
  readonly detail: string;
  readonly line: string;
  readonly fields: readonly CommandField[];
  readonly read?: boolean;
  readonly call?: 'grant.revoke';
  readonly handoff?: 'switch' | 'rename' | 'tell' | 'into' | 'merge' | 'pr' | 'kill' | 'remove' | 'diff' | 'report' | 'why' | 'repo' | 'add' | 'review' | 'bring';
};
export type CommandSpec = { readonly name: string; readonly title: string; readonly operations: readonly CommandOperation[]; readonly status?: string; /** The operation the bare command means on a task's own tab, where one of several is. */ readonly onTask?: number };
export type CommandForm = {
  readonly id: number;
  readonly spec: CommandSpec;
  readonly operation: number | null;
  readonly at: number;
  readonly values: Readonly<Record<string, string>>;
  readonly known: Readonly<Record<string, readonly CommandChoice[]>>;
  readonly completed?: boolean;
  readonly scrolling?: boolean;
  readonly preview?: { readonly line: string; readonly text: string; readonly valid: boolean };
  readonly editing: string | null;
  readonly editor: Editor;
  readonly choices: readonly CommandChoice[];
  readonly busy: boolean;
  readonly message: string;
  readonly bad: boolean;
};
export type CommandAction = { readonly kind: 'choose' | 'submit' | 'edit' | 'refresh' | 'details' | 'read-view'; readonly index?: number };
export const operationOf = (f: CommandForm): CommandOperation | undefined => f.operation === null ? undefined : f.spec.operations[f.operation];
export const fieldOf = (f: CommandForm): CommandField | undefined => operationOf(f)?.fields.find((x) => x.key === f.editing);
export const choicesOf = (f: CommandForm): readonly CommandChoice[] => {
  const q = f.editor.text.toLowerCase();
  return f.choices.filter((x) => `${x.label} ${x.description ?? ''} ${x.value}`.toLowerCase().includes(q));
};
export const selectOperation = (f: CommandForm, index: number): CommandForm => ({
  ...f, operation: index, at: 0, editing: null, editor: emptyEditor(), message: '', bad: false, completed: false, scrolling: false,
  values: Object.fromEntries((f.spec.operations[index]?.fields ?? []).map((x) => [x.key, f.values[x.key] ?? x.initial ?? ''])),
});
export const commandForm = (spec: CommandSpec, id: number): CommandForm => {
  const f: CommandForm = { id, spec, operation: null, at: 0, values: {}, known: {}, editing: null, editor: emptyEditor(), choices: [], busy: false, message: '', bad: false };
  return spec.operations.length === 1 ? selectOperation(f, 0) : f;
};
export const lineOf = (f: CommandForm): string => (operationOf(f)?.line ?? '').split(' ').map((part) => part.replace(/\{(\w+)\}/gu, (_, key: string) => (f.values[key] ?? '').trim())).filter((part) => part !== '').join(' ');
const fieldError = (x: CommandField, f: CommandForm): string | null => {
    const value = (f.values[x.key] ?? '').trim();
    if (value === '' && x.optional !== true) return `Choose or enter ${x.label.toLowerCase()}.`;
    if (x.token === true && /\s/u.test(value)) return `${x.label} must be one word, without spaces.`;
    return choiceError(x, value, f);
};
const choiceError = (x: CommandField, value: string, f: CommandForm): string | null => {
    if (x.choices !== undefined && value !== '' && !x.choices.some((c) => c.value === value)) return `Choose ${x.label.toLowerCase()} from the list.`;
    if (x.source !== undefined && value !== '' && !f.known[x.key]?.some((c) => c.value === value)) return `Choose ${x.label.toLowerCase()} from the current list.`;
  return null;
};
export const invalidField = (f: CommandForm): string | null => (operationOf(f)?.fields ?? []).map((x) => fieldError(x, f)).find((error) => error !== null) ?? null;

export type CommandUi = {
  readonly commandForm?: CommandForm | null;
  readonly commandReads?: Readonly<Record<string, { readonly title: string; readonly text: string; readonly pending?: boolean; readonly backTab?: string; readonly backSettings?: NonNullable<Ui['settings']>; readonly backForm?: CommandForm; readonly backView?: { readonly screen: NonNullable<Ui['screen']>; readonly surface: Ui['surface'] }; readonly backDraft?: string }>>;
  readonly dialPick?: Ui['profile'] | null;
  readonly pickQuery?: string | null;
  readonly memoryReturn?: { readonly screen: NonNullable<Ui['screen']>; readonly surface: Ui['surface'] } | null;
  readonly commandReturn?: { readonly screen: NonNullable<Ui['screen']>; readonly surface: Ui['surface'] } | null;
};
