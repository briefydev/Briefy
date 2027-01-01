import { schedulePreviewResult } from '../core/command-options.js';
import { invalidField, lineOf, operationOf, selectOperation, type CommandForm, type CommandField } from '../ui/command-form.js';
import { formError, previewName } from '../ui/command-spec.js';
import { emptyEditor, reduceEditor } from '../ui/editor.js';
import { confirmOf } from '../ui/confirm.js';
import type { Session } from './session.js';
import { answerText, readCommand } from './command-read.js';
import { choicesForField } from './command-choices.js';
import { openLine } from './line-box.js';
import { openSwitch } from './switch-form.js';
import type { Result } from '../core/result.js';

export type CommandDeps = { readonly changed: () => void; readonly runLine: (line: string) => void; readonly review?: (taskId: string) => void };
export const currentForm = (s: Session, f: CommandForm, seq: number): CommandForm | null => s.state().attached_seq === seq && s.state().ui.commandForm?.id === f.id ? s.state().ui.commandForm ?? null : null;
export const commandFailed = (s: Session, f: CommandForm, error: unknown): void => {
  const at = s.state().ui.commandForm;
  if (at?.id === f.id) s.patch({ commandForm: { ...at, busy: false, message: String(error), bad: true } });
};
/** `/undo` with no turn to put back: what it covers, and what takes back the rest (`core/undo.ts lastUndo`). */
const NOTHING_TO_UNDO = '/undo puts back files an agent CLI changed in its own tab (/drive), and none has here yet. ^Z takes back the newest change instead: the chat’s own edits, or a merge, as a revert commit.';
const choicesMessage = (result: Awaited<ReturnType<typeof choicesForField>>, sourced: { readonly source?: string }, f: CommandForm): string => {
  if (!result.ok) return result.error;
  if (result.value.length > 0 || sourced.source === undefined) return '';
  return f.spec.name === '/undo' ? NOTHING_TO_UNDO : 'No choices are available here yet.';
};
const editText = (field: CommandField, f: CommandForm): string => field.source === undefined && field.choices === undefined ? f.values[field.key] ?? '' : '';
export const editCommand = async (s: Session, f: CommandForm, index: number): Promise<void> => {
  const field = operationOf(f)?.fields[index];
  if (field === undefined) return;
  const seq = s.state().attached_seq;
  const text = editText(field, f);
  s.patch({ commandForm: { ...f, editing: field.key, editor: reduceEditor(emptyEditor(), { type: 'set', text }), choices: [], at: -1, busy: true, message: '', bad: false }, modalScroll: 0 });
  const result = await choicesForField(s, field, f);
  const at = currentForm(s, f, seq);
  if (at?.editing !== field.key || at.values['task'] !== f.values['task']) return;
  const choices = result.ok ? result.value : [];
  s.patch({ commandForm: { ...at, busy: false, choices, known: { ...at.known, [field.key]: choices }, at: choices.length > 0 ? 0 : -1, message: choicesMessage(result, field, f), bad: !result.ok } });
};
const confirmTask = (s: Session, f: CommandForm, kind: 'merge' | 'pr' | 'kill' | 'remove'): void => {
  const taskId = f.values['task'] ?? '';
  const asks = { kind: kind === 'kill' ? 'stop' as const : kind, taskId };
  const act = kind === 'kill' || kind === 'remove' ? { kind: 'call' as const, method: `task.${kind}`, taskId, asks } : { kind: 'line' as const, text: lineOf(f), shown: lineOf(f), finish: false, asks };
  s.patch({ confirm: confirmOf(act, { tasks: s.state().tree.tasks, auto: s.state().ui.profile === 'full-auto' }) });
};
const isConfirmation = (kind: string | undefined): kind is 'merge' | 'pr' | 'kill' | 'remove' => kind !== undefined && ['merge', 'pr', 'kill', 'remove'].includes(kind);
const nestedHandoff = (s: Session, d: CommandDeps, f: CommandForm): boolean => {
  const kind = operationOf(f)?.handoff;
  const taskId = f.values['task'] ?? '';
  if (kind === 'switch') { openSwitch(s, taskId, d.changed); return true; }
  if (kind === 'rename' || kind === 'tell' || kind === 'into') { openLine(s, { kind, taskId }); return true; }
  if (isConfirmation(kind)) { confirmTask(s, f, kind); return true; }
  return false;
};
const handoff = (s: Session, d: CommandDeps, f: CommandForm): boolean => {
  const kind = operationOf(f)?.handoff;
  if (kind === undefined) return false;
  s.patch({ modalScroll: 0 });
  if (nestedHandoff(s, d, f)) return true;
  s.patch({ commandForm: null });
  if (kind === 'review' && d.review !== undefined) d.review(f.values['task'] ?? '');
  else d.runLine(lineOf(f));
  return true;
};
const scheduleForm = (f: CommandForm): boolean => f.spec.name === '/every' && operationOf(f)?.line === '/every {when} {brief}';
const needsPreview = (f: CommandForm): boolean => (previewName(f) !== null || scheduleForm(f)) && (f.preview?.line !== lineOf(f) || !f.preview.valid);
const previewResult = (result: Result<unknown, string>, line: string): NonNullable<CommandForm['preview']> => {
  if (!result.ok) return { line, text: result.error, valid: false };
  const parsed = schedulePreviewResult.safeParse(result.value);
  return parsed.success ? { line, ...parsed.data } : { line, text: 'Could not read the action preview.', valid: false };
};
export const refreshCommand = async (s: Session, f: CommandForm): Promise<void> => {
  const schedule = scheduleForm(f);
  const name = previewName(f);
  if (!schedule && name === null) return;
  const seq = s.state().attached_seq;
  const result = schedule ? await s.props.client.call('schedule.preview', { when: f.values['when'] ?? '' }) : await s.props.client.call('command.preview', { name, values: f.values });
  const at = currentForm(s, f, seq);
  if (at === null || lineOf(at) !== lineOf(f)) return;
  s.patch({ commandForm: { ...at, preview: previewResult(result, lineOf(f)) } });
};
const perform = async (s: Session, f: CommandForm): Promise<void> => {
  const seq = s.state().attached_seq;
  s.patch({ commandForm: { ...f, busy: true, message: 'Working…', bad: false } });
  const result = operationOf(f)?.call === 'grant.revoke' ? await s.props.client.call('grant.revoke', { id: Number(f.values['id']) }) : await s.props.client.call('turn.run', { input: lineOf(f) });
  const at = currentForm(s, f, seq);
  if (at === null) return;
  const message = result.ok ? answerText(result.value) : result.error;
  if (lineOf(f) === '/linear connect' && message.startsWith('linear: connected as ')) { await editCommand(s, selectOperation(at, 1), 0); return; }
  s.patch({ commandForm: { ...at, busy: false, completed: result.ok, message, bad: !result.ok } });
};
export const submitCommand = async (s: Session, d: CommandDeps, f: CommandForm): Promise<void> => {
  if (f.completed === true) return;
  const invalid = invalidField(f) ?? formError(f);
  if (invalid !== null) { s.patch({ commandForm: { ...f, message: invalid, bad: true } }); return; }
  if (needsPreview(f)) { await refreshCommand(s, f); return; }
  if (handoff(s, d, f)) return;
  if (operationOf(f)?.read === true) { readCommand(s, lineOf(f), d.changed); return; }
  const line = lineOf(f);
  if (line === '/chatgpt sign in' || /^\/role\s+\w+$/u.test(line)) { s.patch({ commandForm: null }); d.runLine(line); return; }
  await perform(s, f);
};
