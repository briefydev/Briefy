// The chat's own small edit, where its model has no harness of its own: in a checkout or not, the dial decides it as
// the native routes' edits (`dispatch.ts undoable`), and ^Z puts it back.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { writeWhole } from '../core/paths.js';
import { attempt, err, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { keepNow } from '../harness/own-door.js';
import { codeOf } from '../harness/preview.js';
import type { UndoableEdit } from '../harness/dispatch.js';
import { editPermission, freeEdit, inFolder } from './own.js';
import { defineTool, keptUnder, toolOk, type ToolContext } from './types.js';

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

type Piece = { readonly old: string; readonly new: string };
type Change = Piece & { readonly path: string; readonly more: readonly Piece[] };

/** `text` with one piece of it replaced, or why that piece names no one place. */
const replaced = (path: string, text: string, piece: Piece): Result<string, string> => {
  if (piece.old === '') return err('`old` is empty: name the text to replace');
  const times = timesIn(text, piece.old);
  if (times === 1) return toolOk(text.replace(piece.old, () => piece.new));
  return err(times === 0 ? `\`old\` does not stand in ${path}: read it again and copy the text exactly` : `\`old\` stands ${String(times)} times in ${path}: give more of the text around it, so it names one place`);
};

/** The file's text with every change made, or why it cannot be: a new file that is there already, a piece of text that
 *  does not stand in the file once. */
const changed = (at: string, input: Change): Result<string, string> => {
  if (input.old === '' && input.more.length > 0) return err('a new file takes its whole text in `new`: leave `more` out');
  if (input.old === '') return existsSync(at) ? err(`${input.path} is there already: name the text to replace in \`old\``) : toolOk(input.new);
  const was = attempt(() => readFileSync(at, 'utf8'));
  if (!was.ok) return err(`${input.path} could not be read: ${was.error.message}`);
  let text: Result<string, string> = toolOk(was.value);
  for (const [i, piece] of [input, ...input.more].entries()) {
    if (text.ok) text = replaced(input.path, text.value, piece);
    if (!text.ok) return i === 0 ? text : err(`nothing was changed — more[${String(i - 1)}]: ${text.error}`);
  }
  return text;
};

/** What a folder says that takes no new file, or a file that cannot be renamed onto (one mounted by itself). */
const NOT_BESIDE: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EBUSY']);

/** The file's new text on the disk: replaced whole, so a stop midway leaves it as it was. Written in place where a
 *  replacement would lose something: a file with another name or another owner, or one nothing can be put beside. */
const put = async (at: string, text: string): Promise<Result<void, Error>> => {
  const is = await tryCatch(() => stat(at));
  if (is.ok && is.value.nlink === 1 && is.value.uid === process.getuid?.()) {
    const whole = await tryCatch(() => writeWhole(at, text));
    if (whole.ok || !NOT_BESIDE.has(codeOf(whole.error))) return whole;
  }
  return tryCatch(async () => {
    await mkdir(dirname(at), { recursive: true });
    await writeFile(at, text);
  });
};

/** The change made, in a line, or why it was not. */
const change = async (input: Change, ctx: Pick<ToolContext, 'cwd' | 'bus' | 'turnId' | 'run' | 'ownCommand'>): Promise<Result<string, string>> => {
  const place = await placeOf(ctx.cwd, input.path);
  if (!place.ok) return place;
  const after = changed(place.value, input);
  if (!after.ok) return after;
  const copy = keepNow(place.value);
  const written = await put(place.value, after.value);
  if (!written.ok) return err(`${input.path} was not changed: ${written.error.message}`);
  if (copy !== undefined) ctx.bus.emit({ type: 'chat.edited', turnId: keptUnder(ctx), run: ctx.run, path: place.value, id: copy.id, kept: copy.kept, ...(ctx.ownCommand === undefined ? {} : { cliOwn: true }) });
  return toolOk(copy?.kept === null ? `made ${input.path}` : `changed ${input.path}`);
};

export const editFile: UndoableEdit = { ...defineTool({
  name: 'edit_file',
  description: `One small change to a file in this folder, as the user. \`old\` is the exact text it replaces, which must stand in the file once; \`new\` is what goes in its place. \`old\` empty makes a new file holding \`new\`. The dial decides it like any write, and ^Z puts it back. NOT for: a file outside this folder · git’s own files (git).`,
  schema: z.object({ path: z.string().min(1), old: z.string(), new: z.string(), more: z.array(z.object({ old: z.string().min(1), new: z.string() })).default([]).describe('further changes to the same file, made in order with the first: all of them or none') }),
  permission: 'write',
  permissionOf: (i, place) => editPermission(i.path, place),
  cost: 'io',
  asked: (i) => `change ${i.path}?`,
  shown: (i) => (i.more.length === 0 ? { file_path: i.path, old_string: i.old, new_string: i.new } : { file_path: i.path, edits: [i, ...i.more].map((e) => ({ old_string: e.old, new_string: e.new })) }),
  // A turn's calls run side by side: two changes read and written at once would lose the first.
  handler: (input, ctx) => oneAtATime('edit_file', () => change(input, ctx)),
}), undoable: (raw, cwd) => freeEdit(cwd, typeof raw === 'object' && raw !== null && 'path' in raw && typeof raw.path === 'string' ? raw.path : '') };
