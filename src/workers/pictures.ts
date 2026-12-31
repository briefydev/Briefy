// A task's attached pictures as a worker is shown them (`memory/task-pictures.ts` says which): the bytes read once, from
// Briefy's own copy, checked by what they are and not by the file's name, each one that cannot go said with why. Nothing
// is resized: one past a limit goes as the path the text already names.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { FRONT } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { pictureFacts, type PictureKind } from '../core/picture-kind.js';
import { tryCatch } from '../core/result.js';
import { taskPictures, type Attached } from '../memory/task-pictures.js';
import { CLOSED } from './daemon-git.js';

/** A picture a worker is shown: its path in the text, its kind and its bytes in base64. */
type Picture = { readonly shown: string; readonly kind: PictureKind; readonly data: string };
/** One that goes as its path alone, and why. */
type AsFile = { readonly shown: string; readonly why: string };
export type Pictures = { readonly pictures: readonly Picture[]; readonly asFiles: readonly AsFile[] };
export const NO_PICTURES: Pictures = { pictures: [], asFiles: [] };

/** The vendors refuse one of five megabytes as sent; Briefy's own picture reader keeps under it too (`providers/picture.ts`). */
const MOST_BYTES = 4_500_000;
/** The longest side the Messages API takes (its vision guide: 8000×8000). */
const MOST_SIDE = 8000;
const GIT_MS = 10_000;

const TOO_BIG = 'over 4.5 MB';
const TOO_WIDE = `over ${String(MOST_SIDE)} pixels on a side`;
const NOT_ONE = 'not a still PNG, JPEG or WebP';
const UNREAD = 'its file could not be read';
const TOO_MANY = `more than ${String(FRONT.picturesLine)} pictures in one message`;

/** A drop's bytes: a regular file directly in Briefy's drops, no link followed, its size and bytes from one open. */
const dropBytes = async (path: string): Promise<Buffer | string> => {
  const read = await tryCatch(async () => {
    const drops = await realpath(join(paths.home, 'drops'));
    if ((await realpath(dirname(path))) !== drops) return UNREAD;
    const at = join(drops, basename(path)), seen = await lstat(at);
    if (!seen.isFile() || seen.isSymbolicLink()) return UNREAD;
    const file = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = await file.stat();
      return size > MOST_BYTES ? TOO_BIG : await file.readFile();
    } finally { await file.close(); }
  });
  return read.ok ? read.value : UNREAD;
};

/** A copy's bytes as the commit that kept it holds them: what an agent wrote since in the checkout is never read. Its size
 *  is git's own word, asked first. */
const copyBytes = async (folder: string, commit: string, at: string): Promise<Buffer | string> => {
  const git = (args: readonly string[]): Promise<Buffer> => promisify(execFile)('git', ['-C', folder, ...CLOSED, 'cat-file', ...args, `${commit}:${at}`], { encoding: 'buffer', maxBuffer: MOST_BYTES + 1, timeout: GIT_MS }).then((r) => r.stdout);
  const size = await tryCatch(async () => Number((await git(['-s'])).toString().trim()));
  if (!size.ok || !Number.isSafeInteger(size.value)) return UNREAD;
  if (size.value > MOST_BYTES) return TOO_BIG;
  const read = await tryCatch(() => git(['blob']));
  return read.ok ? read.value : UNREAD;
};

const pictureOf = async (a: Attached): Promise<Picture | AsFile> => {
  const bytes = 'drop' in a.from ? await dropBytes(a.from.drop) : await copyBytes(a.from.folder, a.from.commit, a.from.at);
  if (typeof bytes === 'string') return { shown: a.shown, why: bytes };
  if (bytes.length > MOST_BYTES) return { shown: a.shown, why: TOO_BIG };
  const facts = pictureFacts(bytes);
  if (facts === null) return { shown: a.shown, why: NOT_ONE };
  if (Math.max(facts.width, facts.height) > MOST_SIDE) return { shown: a.shown, why: TOO_WIDE };
  return { shown: a.shown, kind: facts.kind, data: bytes.toString('base64') };
};

/** The attached pictures read and checked, the first `picturesLine` of them; each other one as its path, with why. */
const readPictures = async (attached: readonly Attached[]): Promise<Pictures> => {
  const read = await Promise.all(attached.slice(0, FRONT.picturesLine).map(pictureOf));
  return {
    pictures: read.filter((p): p is Picture => 'data' in p),
    asFiles: [...read.filter((p): p is AsFile => 'why' in p), ...attached.slice(FRONT.picturesLine).map((a) => ({ shown: a.shown, why: TOO_MANY }))],
  };
};

/** The reader of one task's pictures, as a send takes it: nothing is read until a send may show them. */
export const picturesFor = (store: Parameters<typeof taskPictures>[0], taskId: string): (() => Promise<Pictures>) => () => readPictures(taskPictures(store, taskId));
