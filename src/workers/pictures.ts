// A task's attached files as a worker is shown them (`memory/task-pictures.ts` says which): each read once, from Briefy's
// own copy, and told a picture by its bytes. A file that is no picture is left to the text, as it was, and said nothing
// of. A picture that cannot go (a GIF, a HEIC, an animated or broken one, one past a limit) goes as the path the text
// already names, said with why. Nothing is resized.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { FRONT } from '../core/budgets.js';
import { isPicture } from '../core/files.js';
import { paths } from '../core/paths.js';
import { pictureFacts, type PictureKind } from '../core/picture-kind.js';
import { tryCatch } from '../core/result.js';
import { taskPictures, type Attached } from '../memory/task-pictures.js';
import { daemonGit } from './daemon-git.js';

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
/** What git may write for one blob, as its base64 grows it by a third. */
const BLOB_BUFFER = 6_500_000;
/** How pictures no vendor surely takes begin: a GIF, and the `ftyp` box of an iPhone's HEIC. */
const OTHER_PICTURES = [{ at: 0, start: Buffer.from('GIF8') }, { at: 4, start: Buffer.from('ftyp') }] as const;

const TOO_BIG = 'over 4.5 MB';
const TOO_WIDE = `over ${String(MOST_SIDE)} pixels on a side`;
const NOT_ONE = 'not a still PNG, JPEG or WebP';
const UNREAD = 'its file could not be read';
const TOO_MANY = `more than ${String(FRONT.picturesLine)} pictures in one message`;

/** What a file came to: its bytes, or why they were not read. */
type Read = Buffer | { readonly why: string };

/** A drop's bytes: a regular file directly in Briefy's drops, no link followed, its size and bytes from one open. */
const dropBytes = async (path: string): Promise<Read> => {
  const read = await tryCatch(async (): Promise<Read> => {
    const drops = await realpath(join(paths.home, 'drops'));
    if ((await realpath(dirname(path))) !== drops) return { why: UNREAD };
    const at = join(drops, basename(path)), seen = await lstat(at);
    if (!seen.isFile() || seen.isSymbolicLink()) return { why: UNREAD };
    const file = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = await file.stat();
      return size > MOST_BYTES ? { why: TOO_BIG } : await file.readFile();
    } finally { await file.close(); }
  });
  return read.ok ? read.value : { why: UNREAD };
};

/** A copy's bytes as the commit that kept it holds them: what an agent wrote since in the checkout is never read, and no
 *  filter of the repo's runs. Its size is git's own word, asked first. */
const copyBytes = async (folder: string, commit: string, at: string): Promise<Read> => {
  const ref = `${commit}:${at}`;
  const size = await daemonGit(folder, ['cat-file', '-s', ref], { timeout: GIT_MS });
  const bytes = size.ok ? Number(size.value) : Number.NaN;
  if (!Number.isSafeInteger(bytes)) return { why: UNREAD };
  if (bytes > MOST_BYTES) return { why: TOO_BIG };
  const blob = await daemonGit(folder, ['cat-file', 'blob', ref], { raw: true, encoding: 'base64', maxBuffer: BLOB_BUFFER, timeout: GIT_MS });
  return blob.ok ? Buffer.from(blob.value, 'base64') : { why: UNREAD };
};

const looksLikePicture = (bytes: Buffer): boolean => OTHER_PICTURES.some(({ at, start }) => bytes.subarray(at, at + start.length).equals(start));

/** A file as a worker is shown it: a picture, a picture that goes as its path with why, or null for no picture at all. */
const pictureOf = async (a: Attached): Promise<Picture | AsFile | null> => {
  const bytes = 'drop' in a.from ? await dropBytes(a.from.drop) : await copyBytes(a.from.folder, a.from.commit, a.from.at);
  // Unread, only the name can say it was a picture.
  if (!Buffer.isBuffer(bytes)) return isPicture(a.shown) ? { shown: a.shown, why: bytes.why } : null;
  const facts = pictureFacts(bytes);
  if (facts === null) return isPicture(a.shown) || looksLikePicture(bytes) ? { shown: a.shown, why: NOT_ONE } : null;
  if (Math.max(facts.width, facts.height) > MOST_SIDE) return { shown: a.shown, why: TOO_WIDE };
  return { shown: a.shown, kind: facts.kind, data: bytes.toString('base64') };
};

/** The attached files read: the first `picturesLine` pictures go, each other picture as its path with why. */
const readPictures = async (attached: readonly Attached[]): Promise<Pictures> => {
  const read = (await Promise.all(attached.map(pictureOf))).filter((p) => p !== null);
  const going = read.filter((p): p is Picture => 'data' in p);
  return {
    pictures: going.slice(0, FRONT.picturesLine),
    asFiles: [...read.filter((p): p is AsFile => 'why' in p), ...going.slice(FRONT.picturesLine).map((p) => ({ shown: p.shown, why: TOO_MANY }))],
  };
};

/** The reader of one task's pictures, as a send takes it: nothing is read until a send may show them. */
export const picturesFor = (store: Parameters<typeof taskPictures>[0], taskId: string): (() => Promise<Pictures>) => async () => readPictures(await taskPictures(store, taskId));
