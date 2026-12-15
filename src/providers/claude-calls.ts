// **The CLI's own calls, in Briefy's words**: what a call is on every path, how the chat pane draws it, and how it is
// named while the model is still writing it. Apart from the whole harness (`claude-own.ts`) because a worker's stream
// reader names its calls here too (`workers/claude-stream.ts`), and a worker module must load without the chat's
// harness: that one runs the folder's tests (`claude-checked.ts`), which loads the daemon's side and, through it,
// `workers/index.ts` — while the worker module that asked is still half loaded.
import { isObject } from '../core/schema.js';
import { changeLines, ownNaming, type Naming } from './calling.js';
import { shownPath, type OwnCall } from './types.js';

/** Briefy's own server: its calls go through Briefy's dispatcher, which asks and shows them itself. */
const OURS = 'mcp__briefy__';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const leftOn = (input: Readonly<Record<string, unknown>>): { readonly background?: true } => (input['run_in_background'] === true ? { background: true } : {});

/** A call as every path says it (`OwnCall`): a read, an edit, a command, or any other tool by name. */
export const ownCallOf = (tool: string, input: Readonly<Record<string, unknown>>): OwnCall => {
  switch (tool) {
    case 'Bash':
      return { kind: 'shell', command: text(input['command']), ...leftOn(input) };
    case 'Read':
    case 'Grep':
    case 'Glob':
      return { kind: 'read', path: text(input['file_path']) || text(input['path']) || '.' };
    case 'Edit':
    case 'Write':
      return { kind: 'edit', path: text(input['file_path']), change: input };
    case 'NotebookEdit':
      return { kind: 'edit', path: text(input['notebook_path']) };
    default:
      return { kind: 'other', name: tool, input };
  }
};

/** A call as the chat pane draws it, in Briefy's words (R18: the screen never spells the vendor's), or null for a
 *  call not worth a row (a deferred tool's schema) and for Briefy's own, which its dispatcher draws. */
export const shownOf = (tool: string, input: Readonly<Record<string, unknown>>, cwd: string): { readonly name: string; readonly input: unknown } | null => {
  if (tool.startsWith(OURS) || tool === 'ToolSearch') return null;
  const call = ownCallOf(tool, input);
  if (call.kind === 'shell') return { name: 'shell', input: { command: call.command } };
  if (call.kind === 'edit') return { name: 'edit', input: { path: shownPath(cwd, call.path) } };
  if (tool === 'Grep') return { name: 'search', input: { pattern: text(input['pattern']) } };
  if (tool === 'Glob') return { name: 'list_files', input: { dir: text(input['pattern']) } };
  if (call.kind === 'read') return { name: 'read_file', input: { path: shownPath(cwd, call.path) } };
  if (tool === 'WebFetch') return { name: 'web', input: { url: text(input['url']) } };
  if (tool === 'WebSearch') return { name: 'web', input: { query: text(input['query']) } };
  return { name: tool.toLowerCase(), input };
};

/** The field each of the CLI's tools is named by, and the one a change of its own writes its text into. */
const NAMED_BY: Readonly<Record<string, string>> = { Read: 'file_path', Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path', Grep: 'pattern', Glob: 'pattern', Bash: 'command', WebFetch: 'url', WebSearch: 'query' };
const CHANGES: Readonly<Record<string, string>> = { Edit: 'new_string', Write: 'content', NotebookEdit: 'new_source' };

const texts = (v: unknown): Readonly<Record<string, string>> => (isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {});

/** **A call being written, named as its row will be** (task row 100): Briefy's own by their names, the CLI's own as
 *  `shownOf` names them once the field that names them is whole — `/Users/vi…` half-written is no file — and the lines
 *  of a change written so far. */
export const writtenAs: Naming = (tool, f, cwd) => {
  if (tool.startsWith(OURS)) return ownNaming(tool.slice(OURS.length), f, cwd);
  const shown = shownOf(tool, f.whole, cwd);
  if (shown === null) return null;
  const by = NAMED_BY[tool];
  return { name: shown.name, input: by === undefined || f.whole[by] !== undefined ? texts(shown.input) : {}, lines: changeLines(f, CHANGES[tool]) };
};

/** **A worker's call being written, named as its pane will name the call** (the owner, 2026-10-23): the CLI's own tool
 *  name — the pane reads `Write`, `Bash` as it reads the call that follows (`worker-calls.ts`), so the words do not jump
 *  when it lands — and only the field that names it, once that field is whole; the lines of a change written so far. */
export const cliNaming: Naming = (tool, f) => {
  const by = NAMED_BY[tool];
  const whole = by === undefined ? undefined : f.whole[by];
  return { name: tool, input: by === undefined || whole === undefined ? {} : { [by]: whole }, lines: changeLines(f, CHANGES[tool]) };
};
