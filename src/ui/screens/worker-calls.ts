// A worker's call as its pane row holds it: the verb, what it is done to, and — for a Codex command or change — what
// the CLI's own reading of it says (`providers/command-actions.ts`), so a read-and-search pass is a read and not a
// block of shell, and a change names its file and its lines.
import type { Stamped } from '../../core/events.js';
import { isObject } from '../../core/schema.js';
import { list, onlyReads, actionsOf } from '../../providers/command-actions.js';
import { inBackground, namedIn, targetOf } from '../../workers/describe.js';
import { editOf } from './edit-diff.js';
import type { Seen } from './live-worker.js';

/** The tool's own name is not the verb a reader wants: `read_file` is `read`, `Bash` is `bash`. Every name a
 *  worker adapter emits is here, so none reaches the five-column cut: a `command` drew as `comma`. */
const VERBS: Readonly<Record<string, string>> = {
  Read: 'read', read_file: 'read', Write: 'write', write_file: 'write', Edit: 'edit', edit_file: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', file_change: 'edit',
  Bash: 'bash', shell: 'bash', run_command: 'bash', command: 'bash', Grep: 'grep', search: 'grep', Glob: 'list', list_files: 'list', LS: 'list',
  WebFetch: 'fetch', WebSearch: 'find', web_search: 'find', Task: 'agent', TodoWrite: 'plan',
};
const VERB_CHARS = 5;

const verbOf = (name: string): string => VERBS[name] ?? (name.startsWith('mcp:') ? 'mcp' : name.toLowerCase().slice(0, VERB_CHARS));

type Called = Seen & { readonly taskId: string };
type Said = Pick<Seen, 'verb' | 'subject' | 'fact' | 'command' | 'actions'>;

/** A Codex change: the one file it touched, or how many, and the lines it put in and took out where its reader counted
 *  them (`native-heard.ts`; the SDK's change says only its paths). */
const changeOf = (input: unknown): Said => {
  const changes = list(Array.isArray(input) ? input : isObject(input) ? input['changes'] : []);
  const paths = [...new Set(changes.map((c) => c['path']).filter((p): p is string => typeof p === 'string' && p !== ''))];
  const subject = paths.length === 1 ? targetOf(paths[0]) : paths.length === 0 ? '' : `${String(paths.length)} files`;
  const counted = changes.length > 0 && changes.every((c) => typeof c['added'] === 'number' && typeof c['removed'] === 'number');
  const sum = (key: string): number => changes.reduce((n, c) => n + Number(c[key]), 0);
  return { verb: 'edit', subject, fact: counted ? { kind: 'delta', added: sum('added'), removed: sum('removed') } : { kind: 'none' } };
};

/** A command: a read where every part of it only reads, lists or searches — no block, no bytes to open — and else the
 *  command, its parts read where the CLI read them and its original bytes kept for disclosure. */
const commandOf = (verb: string, input: unknown): Said => {
  const actions = isObject(input) ? actionsOf(input) : [];
  const parts = actions.length === 0 ? {} : { actions };
  if (onlyReads(actions)) return { verb: 'read', subject: targetOf(input), fact: { kind: 'none' }, ...parts };
  return { verb, subject: targetOf(input), fact: { kind: 'none' }, ...parts, ...(verb === 'bash' ? { command: namedIn(input)[0] ?? '' } : {}) };
};

/** A call: the verb, its normalized subject, the command's original bytes, and — for an
 *  edit — the change it made, whose counts are the row's fact (Phase 2, #1). */
export const called = (e: Extract<Stamped, { type: 'worker.tool' }>): Called => {
  const change = editOf(e.name, e.input);
  const base = { taskId: e.taskId, at: e.at, id: e.id, ...(e.parent === null ? {} : { parent: e.parent }), ...(inBackground(e.input) ? { background: true as const } : {}) };
  if (change !== null) return { ...base, verb: verbOf(e.name), subject: change.file, fact: { kind: 'delta', added: change.added, removed: change.removed }, edit: change };
  return { ...base, ...(e.name === 'file_change' ? changeOf(e.input) : commandOf(verbOf(e.name), e.input)) };
};
