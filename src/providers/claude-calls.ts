// **The CLI's own calls, in Briefy's words**: what a call is on every path, how the chat pane draws it, and how it is
// named while the model is still writing it. Apart from the whole harness (`claude-own.ts`) because a worker's stream
// reader names its calls here too (`workers/claude-stream.ts`), and a worker module must load without the chat's
// harness: that one opens Briefy's door (`harness/own-door.ts`), which loads the daemon's side and, through it,
// `workers/index.ts` — while the worker module that asked is still half loaded.
import { join } from 'node:path';
import { bracesOf } from '../core/hosts.js';
import { forWord, isObject } from '../core/schema.js';
import { changeLines, ownNaming, type Naming } from './calling.js';
import { shownPath, type OwnCall } from './types.js';

/** Briefy's own server: its calls go through Briefy's dispatcher, which asks and shows them itself. */
const OURS = 'mcp__briefy__';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const leftOn = (input: Readonly<Record<string, unknown>>): { readonly background?: true } => (input['run_in_background'] === true ? { background: true } : {});

type Input = Readonly<Record<string, unknown>>;
const readOf = (input: Input): OwnCall => ({ kind: 'read', path: text(input['file_path']) || text(input['path']) || '.' });
/** The files a search is held to, split as the CLI splits its `glob`: at blanks, and at commas outside a brace group. One it
 *  leaves out (`!`) is not read. */
export const filesOf = (glob: string): readonly string[] =>
  glob.split(/\s+/u).flatMap((part) => (part.includes('{') && part.includes('}') ? bracesOf(part) : part.split(','))).filter((file) => file !== '' && !file.startsWith('!'));
/** A search of files' text. One that lists names alone (`Glob`) shows nothing in them, so its pattern is no read. */
const searchOf = (input: Input): OwnCall => {
  const path = text(input['path']) || '.', files = filesOf(text(input['glob'])).map((file) => join(path, file));
  return { kind: 'read', path, ...(files.length === 0 ? {} : { files }) };
};
const editOf = (input: Input): OwnCall => ({ kind: 'edit', path: text(input['file_path']), change: input });
const CALLS: Readonly<Record<string, (input: Input) => OwnCall>> = {
  Bash: (input) => ({ kind: 'shell', command: text(input['command']), ...leftOn(input) }),
  // A watch runs its command past its answer, each line of it read as it comes; one on a socket runs none.
  Monitor: (input) => (typeof input['command'] === 'string' ? { kind: 'shell', command: input['command'], background: true } : { kind: 'other', name: 'Monitor', input }),
  Agent: (input) => ({ kind: 'other', name: 'agent', input }),
  Read: readOf, Grep: searchOf, Glob: readOf,
  Edit: editOf, Write: editOf,
  NotebookEdit: (input) => ({ kind: 'edit', path: text(input['notebook_path']) }),
};

/** A call as every path says it (`OwnCall`): a read, an edit, a command, or any other tool by name. */
export const ownCallOf = (tool: string, input: Input): OwnCall => forWord(CALLS, tool, () => ({ kind: 'other', name: tool, input }))(input);

/** The calls drawn by what they were given, under Briefy's word for each. */
type Drawn = (input: Input) => { readonly name: string; readonly input: unknown };
const DRAWN: ReadonlyMap<string, Drawn> = new Map(Object.entries<Drawn>({
  Grep: (input) => ({ name: 'search', input: { pattern: text(input['pattern']) } }),
  Glob: (input) => ({ name: 'list_files', input: { dir: text(input['pattern']) } }),
  WebFetch: (input) => ({ name: 'web', input: { url: text(input['url']) } }),
  WebSearch: (input) => ({ name: 'web', input: { query: text(input['query']) } }),
  // Each is its own card, and no row beside it.
  AskUserQuestion: (input) => ({ name: 'ask_user', input }),
  ExitPlanMode: (input) => ({ name: 'ask_user', input }),
  EnterPlanMode: () => ({ name: 'plan', input: {} }),
  Agent: (input) => ({ name: 'agent', input: { description: text(input['description']) } }),
}));

/** A call as the chat pane draws it, in Briefy's words (R18: the screen never spells the vendor's), or null for a
 *  call not worth a row (a deferred tool's schema) and for Briefy's own, which its dispatcher draws. */
export const shownOf = (tool: string, input: Readonly<Record<string, unknown>>, cwd: string): { readonly name: string; readonly input: unknown } | null => {
  if (tool.startsWith(OURS) || tool === 'ToolSearch') return null;
  const drawn = DRAWN.get(tool)?.(input);
  if (drawn !== undefined) return drawn;
  const call = ownCallOf(tool, input);
  if (call.kind === 'shell') return { name: 'shell', input: { command: call.command, ...(tool === 'Monitor' || call.background === true ? { background: true } : {}) } };
  if (call.kind === 'edit') return { name: 'edit', input: { path: shownPath(cwd, call.path) } };
  if (call.kind === 'read') return { name: 'read_file', input: { path: shownPath(cwd, call.path) } };
  return { name: tool.toLowerCase(), input };
};

/** The field each of the CLI's tools is named by, and the one a change of its own writes its text into. */
const NAMED_BY: ReadonlyMap<string, string> = new Map(Object.entries({ Read: 'file_path', Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path', Grep: 'pattern', Glob: 'pattern', Bash: 'command', WebFetch: 'url', WebSearch: 'query', Agent: 'description', Monitor: 'command' }));
const CHANGES: ReadonlyMap<string, string> = new Map(Object.entries({ Edit: 'new_string', Write: 'content', NotebookEdit: 'new_source' }));

/** The field whose lines a worker's row counts while a call is written: a change's text, a command's — a long script
 *  takes minutes to write, and its lines are all the stream says meanwhile — and any other tool's open field. */
const WRITES: ReadonlyMap<string, string> = new Map([...CHANGES, ['Bash', 'command'], ['Monitor', 'command']]);

const texts = (v: unknown): Readonly<Record<string, string>> => (isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {});

/** **A call being written, named as its row will be** (task row 100): Briefy's own by their names, the CLI's own as
 *  `shownOf` names them once the field that names them is whole — `/Users/vi…` half-written is no file — and the lines
 *  of a change written so far. */
export const writtenAs: Naming = (tool, f, cwd) => {
  if (tool.startsWith(OURS)) return ownNaming(tool.slice(OURS.length), f, cwd);
  const shown = shownOf(tool, f.whole, cwd);
  if (shown === null) return null;
  const by = NAMED_BY.get(tool);
  return { name: shown.name, input: by === undefined || f.whole[by] !== undefined ? texts(shown.input) : {}, lines: changeLines(f, CHANGES.get(tool)) };
};

/** **A worker's call being written, named as its pane will name the call** (the owner, 2026-10-23): the CLI's own tool
 *  name — the pane reads `Write`, `Bash` as it reads the call that follows (`worker-calls.ts`), so the words do not jump
 *  when it lands — and only the field that names it, once that field is whole; the lines written so far. */
export const cliNaming: Naming = (tool, f) => {
  const by = NAMED_BY.get(tool);
  const whole = by === undefined ? undefined : f.whole[by];
  return { name: tool, input: by === undefined || whole === undefined ? {} : { [by]: whole }, lines: changeLines(f, WRITES.get(tool) ?? f.open?.key) };
};
