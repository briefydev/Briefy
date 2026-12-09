import { endpointOf } from '../core/commands.js';
import { ROLES } from '../core/roles.js';
import { lineOf, type CommandSpec, type CommandForm } from './command-form.js';
import { CONNECTION_FLOWS } from './command-connections.js';
import { WORK_FLOWS } from './command-work.js';
import { choices, operation, pickField, readOperation, reasonField, textField } from './command-fields.js';

const memory = pickField('memory', 'Memory', 'memory', 'Search by words. The full fact and scope are shown before continuing.');
const ledger = pickField('item', 'Ledger item', 'ledger');
const repo = textField('repo', 'Repository', 'Choose one of your repositories.', { source: 'repo' });
const FLOWS: readonly CommandSpec[] = [
  ...WORK_FLOWS, ...CONNECTION_FLOWS,
  { name: '/why', title: 'Find a memory', operations: [operation('Read source and history', 'See where this memory came from and how it was used.', '/why {memory}', { fields: [memory], ...{ handoff: 'why' } })] },
  { name: '/forget', title: 'Forget a memory', operations: [operation('Forget memory', 'Remove this fact from memory for good. Grants are separate: revoke them in /memory.', '/forget {memory}', { fields: [memory] })] },
  { name: '/override', title: 'Override a rule once', operations: [operation('Allow next action once', 'Allow the next action this rule would refuse. Two consecutive overrides demote the rule. Your reason is kept.', '/override {memory} {reason}', { fields: [memory, reasonField] })] },
  { name: '/ledger', title: 'Conversation decisions', operations: [readOperation('Read open items', '/ledger'), readOperation('Read all items', '/ledger all'), operation('Strike item', 'Mark the selected item as struck. Keep its history.', '/ledger strike {item}', { fields: [ledger] }), operation('Correct item', 'Keep the old item in history and replace it with your words below.', '/ledger correct {item} {words}', { fields: [ledger, textField('words', 'Replacement', 'The complete corrected decision or fact.')] })] },
  { name: '/repo', title: 'Repositories', status: '/repo', operations: [operation('Switch repository', 'Move this session to the selected repository.', '/repo {repo}', { fields: [repo], ...{ handoff: 'repo' } }), operation('Add folder', 'Choose a folder to adopt using the folder picker.', '/repo add', { fields: [], ...{ handoff: 'add' } }), operation('Archive repository', 'Remove its sidebar row. Keep its folder and all saved work.', '/repo archive {repo}', { fields: [repo] }), operation('Remove saved repository data', 'Remove its row and the data Briefy holds for it. Your original folder stays.', '/repo remove {repo}', { fields: [repo] })] },
  { name: '/publish', title: 'Publish repository', operations: [operation('Create and push repository', 'Create this repository on GitHub using the signed-in gh account and push the current branch. Private is the default. Existing push checks still apply.', '/publish {name} {visibility}', { fields: [textField('name', 'Repository name', 'The GitHub repository name.', { token: true }), textField('visibility', 'Visibility', 'Leave private selected unless you want everyone to see this code.', { initial: '', optional: true, choices: [{ value: '', label: 'Private' }, { value: 'public', label: 'Public' }] })] })] },
  { name: '/record', title: 'Record app visits', status: '/record', operations: [operation('Start recording', 'Record visits to this app in your Chrome as reusable checks.', '/record {url}', { fields: [textField('url', 'App address', 'The app’s http or https address.', { token: true })] }), operation('Stop recording', 'Stop recording visits. Keep the recordings already saved.', '/record off')] },
  { name: '/replay', title: 'Replay recorded visits', operations: [operation('Run recorded visits', 'Compare page, route, console, and network results for the chosen visits. Leave the address empty to use the recorded app.', '/replay {url} {recording}', { fields: [textField('url', 'Target app address', 'Optional build address to test against. Choose this before choosing recordings.', { token: true, optional: true }), pickField('recording', 'Recordings', 'recording')], ...{ read: true } })] },
  { name: '/export', title: 'Export managed rules', operations: [operation('Write managed rules', 'Update Briefy’s managed sections in this checkout’s existing rules files, and its generated editor rule file. Review the exact destination files below.', '/export')] },
  { name: '/checks write', title: 'Declare detected checks', operations: [operation('Write and commit checks', 'Write the detected checks into this checkout’s .briefy.json and commit the declaration. Use /checks to review the commands first.', '/checks write')] },
  { name: '/role', title: 'Model role', operations: [operation('Choose model for role', 'Open the existing model picker for this role.', '/role {role}', { fields: [textField('role', 'Role', 'Choose who the model is for.', { choices: choices(...ROLES), initial: 'worker' })] }), operation('Use inherited model', 'Clear the explicit choice for this role and use its normal rule again.', '/role {role} clear', { fields: [textField('role', 'Role', 'Choose whose explicit model to clear.', { choices: choices(...ROLES), initial: 'worker' })] })] },
];

export const specFor = (line: string): CommandSpec | null => FLOWS.find((s) => s.name === line.trim()) ?? null;
export const operationFor = (line: string): { readonly spec: CommandSpec; readonly index: number } | null => {
  for (const spec of FLOWS) {
    const index = spec.operations.findIndex((op) => op.fields.length > 0 && op.line.split('{')[0]?.trim() === line.trim());
    if (index >= 0 && spec.name !== line.trim()) return { spec, index };
  }
  return null;
};
export const previewName = (f: CommandForm): string | null => {
  const line = lineOf(f);
  if (line.startsWith('/drive revoke')) return '/drive revoke';
  if (line === '/pause all' || line === '/kill all') return line;
  return ['/publish', '/export', '/drop', '/undo', '/checks write', '/replay', '/race'].includes(f.spec.name) ? f.spec.name : null;
};
export const guidedCommand = (name: string): boolean => name === '/use' || specFor(name) !== null;
export const readingCommand = (line: string): boolean => /^\/(?:trace|turns|failures|study|audit|decisions|relay)(?:\s|$)/u.test(line) || /^\/help\s+\S/u.test(line) || line === '/status details' || /^\/ledger(?:\s+all)?$/u.test(line) || /^\/review\s+(?!on$|off$|prs\b)\S/u.test(line) || /^\/drive\s+keys(?:\s|$)/u.test(line);
export const settingsTarget: Readonly<Record<string, string>> = { '/effort': 'effort', '/tests': 'tests', '/suggest': 'suggest', '/budget': 'goal', '/theme': 'theme', '/marks': 'marks', '/learn': 'learn', '/eye': 'eye', '/own-calls': 'own-calls', '/codex-login': 'native-codex', '/review': 'review' };
export const formError = (f: CommandForm): string | null => {
  if (f.spec.name === '/model add' && endpointOf([f.values['name'] ?? '', f.values['url'] ?? '', f.values['keyEnv'] ?? '']) === null) return 'Use a name without spaces or a colon, a valid http(s) URL, and an environment variable name for the key.';
  if (f.values['url'] && !/^https?:\/\/\S+$/u.test(f.values['url'])) return 'Enter a full http or https address.';
  return null;
};
