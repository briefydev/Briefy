// One file of the repo for the files screen (§0e 13.8): text bounded to what a preview can show, or a PNG with
// its size and bytes so the terminal can draw it inline where it admits to images and as braille where it does
// not. Never outside the repo (`inside`), never more than a screenful of bytes.
import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { sep } from 'node:path';
import { inside } from '../core/files.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { openWritten } from '../workers/jail-written.js';

export type Preview = {
  readonly path: string;
  readonly bytes: number;
  readonly text: string;
  readonly lines: number;
  readonly truncated: boolean;
  /** Present for a PNG small enough to send: the terminal draws it, or the client renders it as braille. */
  readonly image: { readonly width: number; readonly height: number; readonly base64: string } | null;
};

const TEXT_LINES = 400;
const TEXT_BYTES = 64_000;
const IMAGE_BYTES = 2_000_000;
const PNG_MAGIC = '89504e470d0a1a0a';
const MAGIC_BYTES = 8;
const IHDR_WIDTH_AT = 16;
const IHDR_HEIGHT_AT = 20;

const isPng = (bytes: Buffer): boolean => bytes.subarray(0, MAGIC_BYTES).toString('hex') === PNG_MAGIC;

const imageOf = (bytes: Buffer): Preview['image'] => (isPng(bytes) && bytes.length <= IMAGE_BYTES ? { width: bytes.readUInt32BE(IHDR_WIDTH_AT), height: bytes.readUInt32BE(IHDR_HEIGHT_AT), base64: bytes.toString('base64') } : null);

/** A path that is not there, as the OS says so. Anything else `realpath` refused is said as what it was: bun's
 *  `realpath` opens the file, so a file the daemon may not read failed here as "no such file" — on bun only, where
 *  node read on to "permission denied" (the suite under bun, 2026-09-26). */
const GONE: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);
export const codeOf = (e: Error): string => ('code' in e && typeof e.code === 'string' ? e.code : '');

/** The real file behind a repo-relative path, or why there is none: lexically inside is not inside — a symlink in
 *  the repo pointing out of it resolves elsewhere (R20 review). */
export const realInside = async (root: string, path: string): Promise<Result<string, string>> => {
  const full = inside(root, path);
  if (!full.ok) return full;
  const real = await tryCatch(async () => [await realpath(full.value), await realpath(root)]);
  if (!real.ok) return err(GONE.has(codeOf(real.error)) ? `no such file: ${path}` : `${path} could not be read: ${refusalOf(real.error.message)}`);
  const [file = '', top = ''] = real.value;
  return file === top || file.startsWith(`${top}${sep}`) ? ok(file) : err(`${path} points outside the repo`);
};

const textPreview = (path: string, head: Buffer, bytes: number): Preview => {
  const text = head.toString('utf8');
  const all = text.split('\n');
  const kept = all.slice(0, TEXT_LINES).join('\n').slice(0, TEXT_BYTES);
  return { path, bytes, text: kept, lines: all.length, truncated: kept.length < text.length || bytes > head.length, image: null };
};

/** Why a path is not something to read, in the words a reader can act on. A preview is bounded in bytes and it
 *  must be bounded in *seconds* too: `open()` on a named pipe, a socket or a device waits for a peer that may
 *  never come — and it waits on a libuv worker thread. Four of them and every filesystem-backed method in the
 *  daemon is gone for the life of the process, with no error and no answer: `repo.read`, `repo.files`,
 *  `sessions.list`, `/export`. Five arrow presses on the files screen did it, and the daemon then ignored
 *  SIGTERM (measured 2026-09-04, R27). Only a regular file is ever opened. */
const notRegular = (s: Stats): string =>
  s.isDirectory() ? 'is a directory' : s.isFIFO() ? 'is a named pipe, not a file to read' : s.isSocket() ? 'is a socket, not a file to read' : s.isBlockDevice() || s.isCharacterDevice() ? 'is a device, not a file to read' : 'is not a regular file';

/** At most one screenful, read once. The whole file used to be read to find out whether it was a PNG and then
 *  read *again* for its text: a 300 MB file in the repo took the daemon from 47 MB of resident memory to
 *  933 MB, and past about half a gigabyte it failed on the buffer limit instead (R27). */
const HEAD_BYTES = IMAGE_BYTES + 1;

const readHead = async (file: string, bytes: number): Promise<Result<Buffer, string>> =>
  tryCatch(async () => {
    const handle = await openWritten(file);
    try {
      const want = Math.min(bytes, HEAD_BYTES);
      const buffer = Buffer.alloc(want);
      const { bytesRead } = await handle.read(buffer, 0, want, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }).then((r) => (r.ok ? ok(r.value) : err(r.error.message)));

/** What the OS refused, without the code and without the absolute path it names. `readHead` answered with the
 *  node Error verbatim — `EACCES: permission denied, open '/private/var/folders/…/denied.ts'` — so a file the
 *  daemon may not open put a raw errno and the daemon's own internal path in front of a person, which is the one
 *  thing every other answer in this file already gets right (R17, bugs.md 2026-09-05). */
const REFUSAL = /^[A-Z]+:\s*([^,]+)/u;
const refusalOf = (message: string): string => REFUSAL.exec(message)?.[1] ?? 'it could not be opened';

export const readPreview = async (root: string, path: string): Promise<Result<Preview, string>> => {
  const file = await realInside(root, path);
  if (!file.ok) return file;
  const size = await tryCatch(() => stat(file.value));
  if (!size.ok) return err(`no such file: ${path}`);
  if (!size.value.isFile()) return err(`${path} ${notRegular(size.value)}`);
  const head = await readHead(file.value, size.value.size);
  if (!head.ok) return err(`${path} could not be read: ${refusalOf(head.error)}`);
  const image = imageOf(head.value);
  return ok(image === null ? textPreview(path, head.value, size.value.size) : { path, bytes: size.value.size, text: '', lines: 0, truncated: false, image });
};
