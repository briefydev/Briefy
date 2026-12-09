// The files a phone starts a project with (the owner, 2026-11-24). Every path is the phone's word, so all of them are
// read before anything is made, and each lands only inside the folder this call made: a folder is made one step at a
// time and never taken over, a file is opened only where nothing is and never through a link, and the folders above it
// are asked again, by device and inode, before a byte is written. What was written is remembered, so a start that fails
// takes back that and nothing else.
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rm, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { ProjectFile } from '../core/rpc.js';
import { codeOf } from './preview.js';

/** A folder or a file this call made, told from any other that takes its name later. */
export type Made = { readonly path: string; readonly dev: number; readonly ino: number };
/** One thing written: a file also by its size and when it was last written, so one edited since is someone's. */
type Written = Made & { readonly file: { readonly size: number; readonly mtimeMs: number } | null };

const FILES_MAX = 20;
const FILE_BYTES = 100_000;
const ALL_BYTES = 300_000;
const PARTS_MAX = 6;
const PART = /^[A-Za-z0-9_][A-Za-z0-9._ -]*$/u;
/** The only names with a leading dot, and only at the top: a `.git` or a hook folder is never one of them. */
const DOTTED: ReadonlySet<string> = new Set(['.gitignore', '.env.example', '.editorconfig']);
const NEW_FILE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
const FILE_MODE = 0o644;
const GIT_FOLDER = '.git';

const goodPart = (part: string): boolean => PART.test(part) && !part.endsWith('.') && !part.endsWith(' ');

const goodPath = (path: string): boolean => {
  const parts = path.split('/');
  return DOTTED.has(path) || (parts.length <= PARTS_MAX && parts.every(goodPart));
};

/** A path as a disk that folds case and spelling reads it. */
const folded = (path: string): string => path.normalize('NFC').toLowerCase();

/** The folders above a path, the top one first: `a/b/c` is in `a` and `a/b`. */
const foldersOf = (path: string): readonly string[] => {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

/** Whether two paths would meet on a disk: one file twice, a file that is also a folder, or one folder spelled two ways. */
const collides = (files: readonly ProjectFile[]): boolean => {
  const taken = new Set(files.map((f) => folded(f.path)));
  const folders = new Set(files.flatMap((f) => foldersOf(f.path)));
  const foldedFolders = new Set([...folders].map(folded));
  return taken.size < files.length || foldedFolders.size < folders.size || [...foldedFolders].some((f) => taken.has(f));
};

/** Why these files will not do, or null when every one may be written. A file is named by its place in the list: what
 *  it calls itself may be anything, and is not said back. */
export const refusedFiles = (files: readonly ProjectFile[]): string | null => {
  if (files.length > FILES_MAX) return `a project starts with ${String(FILES_MAX)} files at most`;
  const bad = files.findIndex((f) => !goodPath(f.path));
  if (bad >= 0) return `file ${String(bad + 1)} has a path a project cannot start with`;
  const sizes = files.map((f) => Buffer.byteLength(f.text, 'utf8'));
  const large = sizes.findIndex((size) => size > FILE_BYTES);
  if (large >= 0) return `file ${String(large + 1)} is over ${String(FILE_BYTES)} bytes`;
  if (sizes.reduce((sum, size) => sum + size, 0) > ALL_BYTES) return `the files are over ${String(ALL_BYTES)} bytes together`;
  return collides(files) ? 'two of the files have the same path, or one is also a folder' : null;
};

export const identity = async (path: string): Promise<Made> => {
  const at = await lstat(path);
  return { path, dev: at.dev, ino: at.ino };
};

/** Whether what is at the path still is what was made there, a folder still a folder and a file as it was written. */
const unchanged = async (made: Made, file: Written['file']): Promise<boolean> => {
  const read = await tryCatch(() => lstat(made.path));
  if (!read.ok || read.value.dev !== made.dev || read.value.ino !== made.ino) return false;
  return file === null ? read.value.isDirectory() : read.value.isFile() && read.value.size === file.size && read.value.mtimeMs === file.mtimeMs;
};

const allUnchanged = async (top: Made, written: readonly Written[]): Promise<boolean> =>
  (await Promise.all([unchanged(top, null), ...written.map((w) => unchanged(w, w.file))])).every(Boolean);

/** What this call made so far: `writeFiles` adds to it as it goes, so a failure part way still says what to take back. */
type Writing = { readonly top: Made; readonly written: Written[] };

const MOVED = 'moved';

/** The folders a file sits in, each made if this call has not made it yet. `mkdir` without `recursive` refuses one
 *  already there, so every folder in the answer is this call's own. */
const foldersMade = async (w: Writing, path: string): Promise<readonly Written[]> => {
  const chain: Written[] = [];
  for (const folder of foldersOf(path)) {
    const at = join(w.top.path, folder);
    const known = w.written.find((x) => x.path === at);
    if (known !== undefined) chain.push(known);
    else {
      if (!(await allUnchanged(w.top, chain))) throw new Error(MOVED);
      await mkdir(at);
      const made: Written = { ...(await identity(at)), file: null };
      w.written.push(made);
      chain.push(made);
    }
  }
  return chain;
};

/** The text written to the open file, and the file remembered as it was left, also when the disk refused part way. */
const fill = async (w: Writing, handle: FileHandle, o: { readonly path: string; readonly text: string; readonly chain: readonly Written[] }): Promise<void> => {
  try {
    const held = await handle.stat();
    const there = (await allUnchanged(w.top, o.chain)) && (await unchanged({ path: o.path, dev: held.dev, ino: held.ino }, held));
    if (!there) throw new Error(MOVED);
    await handle.writeFile(o.text, 'utf8');
  } finally {
    const left = await handle.stat();
    w.written.push({ path: o.path, dev: left.dev, ino: left.ino, file: { size: left.size, mtimeMs: left.mtimeMs } });
  }
};

const writeOne = async (w: Writing, f: ProjectFile): Promise<void> => {
  const chain = await foldersMade(w, f.path);
  if (!(await allUnchanged(w.top, chain))) throw new Error(MOVED);
  const path = join(w.top.path, f.path);
  const handle = await open(path, NEW_FILE, FILE_MODE);
  try {
    await fill(w, handle, { path, text: f.text, chain });
  } finally {
    await handle.close();
  }
};

/** Every file, in the folder this call made. `written` is filled as each lands and is what `takenAway` takes; an error
 *  is the disk's code, or '' when the folder is not as this call left it. */
export const writeFiles = async (w: Writing, files: readonly ProjectFile[]): Promise<Result<null, string>> => {
  const done = await tryCatch(async () => {
    for (const f of files) await writeOne(w, f);
    if (!(await allUnchanged(w.top, w.written))) throw new Error(MOVED);
  });
  return done.ok ? ok(null) : err(codeOf(done.error));
};

/** Whether the folder holds git's own folder and what was written, and nothing else at any depth. */
const onlyWritten = async (w: Writing): Promise<boolean> => {
  const ours = new Set([join(w.top.path, GIT_FOLDER), ...w.written.map((x) => x.path)]);
  const folders = [w.top, ...w.written.filter((x) => x.file === null)];
  const held = await Promise.all(folders.map(async (f) => (await readdir(f.path)).map((name) => join(f.path, name))));
  return held.flat().every((path) => ours.has(path));
};

const removeOne = async (x: Written): Promise<boolean> => {
  if (!(await unchanged(x, x.file))) return false;
  await (x.file === null ? rmdir(x.path) : unlink(x.path));
  return true;
};

/** The folder taken away again after a failed start, so the same name can be tried: true when it is gone. Only the one
 *  this call made, and only while it holds nothing but git's own folder and the files this call wrote, as it wrote them
 *  — never a file of anyone's. Each is asked again as it goes, and a folder something was put in meanwhile is refused. */
export const takenAway = async (w: Writing): Promise<boolean> => {
  const done = await tryCatch(async () => {
    if (!(await allUnchanged(w.top, w.written)) || !(await onlyWritten(w))) return false;
    await rm(join(w.top.path, GIT_FOLDER), { recursive: true, force: true });
    for (const x of [...w.written].reverse()) if (!(await removeOne(x))) return false;
    await rmdir(w.top.path);
    return true;
  });
  return done.ok && done.value;
};
