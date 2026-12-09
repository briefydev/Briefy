import { commandForm } from './command-form.js';
import { specFor } from './command-spec.js';
import { memoryIdOf, memoryRef } from '../memory/rules.js';
import type { Command, KeyContext } from './keymap.js';
import type { MemoryView, Row0 } from './screens/memory-screen.js';

const memoryChoice = (memory: MemoryView, selected: Row0): { readonly title: string; readonly label: string; readonly hint: string; readonly detail: string; readonly line: string; readonly call?: 'grant.revoke' } => {
  if (selected.kind === 'grant') return grantChoice(memory, selected);
  const kept = memory.kept.find((m) => m.id === selected.id);
  return { title: 'Forget memory', label: kept?.text ?? '', hint: `${kept?.source ?? ''} · ${kept?.note ?? ''}`, detail: 'Remove this fact from memory for good. Permissions already granted are separate.', line: '/forget {id}' };
};
const grantChoice = (memory: MemoryView, selected: Row0): ReturnType<typeof memoryChoice> => {
    const grant = memory.grants.find((g) => g.id === selected.id);
    return { title: 'Revoke grant', label: `${grant?.tool ?? ''} · ${grant?.target ?? ''}`, hint: grant?.state ?? '', detail: 'Remove this permission. A future action needs permission again.', line: 'Revoke grant #{id}', call: 'grant.revoke' };
};
export const memoryAction = (c: KeyContext, memory: MemoryView, selected: Row0): Command[] => {
  const { label, hint, ...operation } = memoryChoice(memory, selected);
  const value = selected.kind === 'memory' ? memoryRef(selected.id) : String(selected.id);
  const form = commandForm({ name: '/memory', title: operation.title, operations: [{ ...operation, fields: [{ key: 'id', label: 'Selected item', hint, initial: value, choices: [{ value, label }] }] }] }, c.now);
  return [{ type: 'patch', patch: { commandReturn: c.ui.screen === null ? null : { screen: c.ui.screen, surface: c.ui.surface }, screen: null, surface: null, commandForm: { ...form, at: 1 }, modalScroll: 0 } }];
};

export const whyAction = (c: KeyContext): Command[] | null => {
  const view = c.ui.screen;
  if (view?.kind !== 'why') return null;
  // The screen's count is the row's id as `memoryRef` says it (`m17`): the form takes it as it is.
  const id = view.why.count;
  if (memoryIdOf(id) === null || !['o', 'd', '/override', '/forget'].includes(c.input)) return null;
  const spec = specFor(c.input === 'o' || c.input === '/override' ? '/override' : '/forget');
  if (spec === null) return null;
  const form = commandForm(spec, c.now);
  return [{ type: 'patch', patch: { commandReturn: { screen: view, surface: c.ui.surface }, screen: null, surface: null, commandForm: { ...form, values: { ...form.values, memory: id }, known: { memory: [{ value: id, label: view.why.statement, description: view.why.born.note }] }, at: 1 }, modalScroll: 0 } }];
};
