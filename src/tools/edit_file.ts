// The chat's own small edit, where its model has no harness of its own: in a checkout or not, the dial decides it as
// the native routes' edits (`dispatch.ts undoable`, the owner, 2026-11-30, D1/D2), and ^Z puts it back.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { keepNow } from '../harness/own-door.js';
import type { UndoableEdit } from '../harness/dispatch.js';
import { editPermission, freeEdit, inFolder } from './own.js';
import { defineTool, toolOk, type ToolContext } from './types.js';

/** The file inside the folder, or why it is not one this tool may change. */
const placeOf = async (cwd: string, path: string): Promise<Result<string, string>> => {
  const at = resolve(cwd, path);
  const rel = relative(cwd, at);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return err(`${path} is outside this folder: edit_file changes files in it only`);
  if (rel.split(sep).includes('.git')) return err('git’s own files are not edit_file’s: use git');
  return (await inFolder(cwd, path)) ? { ok: true, value: at } : err(`${path} leads outside this folder: edit_file changes files in it only`);
};

/** How many times `piece` stands in `text`. */
const timesIn = (text: string, piece: string): number => text.split(piece).length - 1;

type Change = { readonly path: string; readonly old: string; readonly new: string };

/** The file's text with the change made, or why it cannot be: a new file that is there already, a piece of text that
 *  does not stand in the file once. */
const changed = (at: string, input: Change): Result<string, string> => {
  if (input.old === '') return existsSync(at) ? err(`${input.path} is there already: name the text to replace in \`old\``) : toolOk(input.new);
  const was = attempt(() => readFileSync(at, 'utf8'));
  if (!was.ok) return err(`${input.path} could not be read: ${was.error.message}`);
  const times = timesIn(was.value, input.old);
  if (times === 1) return toolOk(was.value.replace(input.old, () => input.new));
  return err(times === 0 ? `\`old\` does not stand in ${input.path}: read it again and copy the text exactly` : `\`old\` stands ${String(times)} times in ${input.path}: give more of the text around it, so it names one place`);
};

/** The change made, in a line, or why it was not. */
const change = async (input: Change, ctx: Pick<ToolContext, 'cwd' | 'bus' | 'turnId' | 'run'>): Promise<Result<string, string>> => {
  const place = await placeOf(ctx.cwd, input.path);
  if (!place.ok) return place;
  const after = changed(place.value, input);
  if (!after.ok) return after;
  const copy = keepNow(place.value);
  const written = attempt(() => {
    mkdirSync(dirname(place.value), { recursive: true });
    writeFileSync(place.value, after.value);
  });
  if (!written.ok) return err(`${input.path} was not changed: ${written.error.message}`);
  if (copy !== undefined) ctx.bus.emit({ type: 'chat.edited', turnId: ctx.turnId, run: ctx.run, path: place.value, id: copy.id, kept: copy.kept });
  return toolOk(copy?.kept === null ? `made ${input.path}` : `changed ${input.path}`);
};

export const editFile: UndoableEdit = { ...defineTool({
  name: 'edit_file',
  description: `One small change to a file in this folder, as the user. \`old\` is the exact text it replaces, which must stand in the file once; \`new\` is what goes in its place. \`old\` empty makes a new file holding \`new\`. The dial decides it like any write, and ^Z puts it back. NOT for: a file outside this folder · git’s own files (git).`,
  schema: z.object({ path: z.string().min(1), old: z.string(), new: z.string() }),
  permission: 'write',
  permissionOf: (i, place) => editPermission(i.path, place),
  cost: 'io',
  asked: (i) => `change ${i.path}?`,
  shown: (i) => ({ file_path: i.path, old_string: i.old, new_string: i.new }),
  handler: (input, ctx) => change(input, ctx),
}), undoable: (raw, cwd) => freeEdit(cwd, typeof raw === 'object' && raw !== null && 'path' in raw && typeof raw.path === 'string' ? raw.path : '') };
