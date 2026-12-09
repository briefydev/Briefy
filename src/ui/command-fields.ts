import type { ChoiceSource, CommandChoice, CommandField, CommandOperation } from './command-form.js';

export const choices = (...values: readonly string[]): readonly CommandChoice[] => values.map((value) => ({ value, label: value }));
export const textField = (key: string, label: string, hint: string, extra: Partial<CommandField> = {}): CommandField => ({ key, label, hint, ...extra });
export const pickField = (key: string, label: string, source: ChoiceSource, hint = 'Search the list, then press Enter.'): CommandField => textField(key, label, hint, { source, token: true });
export const taskField = (source: ChoiceSource = 'task'): CommandField => pickField('task', 'Task', source);
export const reasonField = textField('reason', 'Reason', 'Explain why this should change. Your reason is kept with the decision.');
export const operation = (title: string, detail: string, line: string, extra: Partial<CommandOperation> = {}): CommandOperation => ({ title, detail, line, fields: [], ...extra });
export const readOperation = (title: string, line: string, detail = 'Open the full result in a reading tab.'): CommandOperation => operation(title, detail, line, { fields: [], ...{ read: true } });
export const targetOperation = (name: string, title: string, detail: string, extra: Partial<CommandOperation> = {}): CommandOperation => operation(title, detail, `${name} {task}`, { fields: [taskField()], ...extra });
