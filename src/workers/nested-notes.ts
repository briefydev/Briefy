// **The instruction files of the sub-folders a worker goes into.** The CLI reads them itself where the project's settings
// are on, and a worker's are off (`claude-home.ts INSTRUCTIONS_ONLY`), so only the top one reached it. Measured on 2.1.357
// with a stand-in model. A hook hands them over after the call that went there, as the CLI does: the outer folder first,
// each once.
import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { within } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { ownPart, regularText } from './rules-files.js';

/** The first of these a folder holds is its instructions. */
const NAMES = ['CLAUDE.md', 'AGENTS.md'] as const;
/** The CLI's tools that name one file they read or change. */
const ON_FILES = 'Read|Edit|MultiEdit|Write|NotebookEdit';
/** Past 10,000 characters the CLI shows a hook's words as a short preview: a longer file is named, to be read. */
const HOOK_CHARS = 9000;

const pathIn = (input: unknown): string | null => {
  const path = isObject(input) ? input['file_path'] ?? input['notebook_path'] : null;
  return typeof path === 'string' && path !== '' ? path : null;
};

/** Every folder below `root` on the way to `file`, outermost first; none for a file elsewhere. */
const foldersTo = (root: string, file: string): readonly string[] => {
  const way = relative(root, dirname(file));
  if (way === '' || way.startsWith('..') || isAbsolute(way)) return [];
  return way.split(sep).map((_, i, parts) => join(root, ...parts.slice(0, i + 1)));
};

/** A folder's instructions, or null. The daemon reads them, outside the worker's sandbox: a folder that is a link out of
 *  the checkout is not followed, as `regularText` follows no file that is one. */
const notesOf = async (root: string, folder: string): Promise<{ readonly file: string; readonly text: string } | null> => {
  const real = await tryCatch(async () => within(await realpath(folder), await realpath(root)));
  if (!real.ok || !real.value) return null;
  for (const name of NAMES) {
    const file = join(folder, name), text = ownPart(regularText(file) ?? '');
    if (text !== '') return { file, text };
  }
  return null;
};

/** The hooks that tell a worker in `cwd` of them. A sub-agent is told for itself, and all are told again once the CLI has
 *  shortened the conversation, which may have dropped them. */
export const nestedNotes = (cwd: string): Pick<NonNullable<Options['hooks']>, 'PostToolUse' | 'PreCompact'> => {
  const told = new Set<string>();
  const tell: HookCallback = async (input) => {
    const path = input.hook_event_name === 'PostToolUse' ? pathIn(input.tool_input) : null;
    if (path === null) return {};
    const agent = 'agent_id' in input ? input.agent_id ?? '' : '';
    const fresh = foldersTo(cwd, resolve(cwd, path)).filter((folder) => !told.has(`${agent}:${folder}`));
    for (const folder of fresh) told.add(`${agent}:${folder}`);
    const notes = (await Promise.all(fresh.map((folder) => notesOf(cwd, folder)))).filter((n) => n !== null);
    if (notes.length === 0) return {};
    let room = HOOK_CHARS;
    const said = notes.map(({ file, text }) => {
      room -= text.length;
      return room >= 0 ? `Contents of ${file} (project instructions for this folder):\n\n${text}` : `${file} holds project instructions for this folder, too long to show here: read it before you go on.`;
    });
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: said.join('\n\n') } };
  };
  const forget: HookCallback = () => { told.clear(); return Promise.resolve({}); };
  return { PostToolUse: [{ matcher: ON_FILES, hooks: [tell] }], PreCompact: [{ hooks: [forget] }] };
};
