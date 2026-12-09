// Pictures in a line (2026-09-24): a screenshot dropped on the composer lands as `@<path>`, and the front sends the
// picture itself with the turn — on every family, since both session providers take images on the user's message
// (`providers/types.ts lastUserImages`). It had counted on the vendor CLI reading the mention, and that CLI's
// reading of `@` stops at the first space: every macOS screenshot is named
// "Screenshot 2026-09-23 at 11.26.01 PM.png", so the owner's never arrived ("I can't read images — that path is a
// PNG"), and a codex front never read one at all. Here a mention is taken the way the drop wrote it, spaces and
// all: the shortest run after the `@` that ends in an image's extension and is a file. The model reads
// `[image: <name>]` where the mention stood, so nothing tries to open the path a second time.
import { spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fromHome } from '../core/repo.js';
import type { Image } from '../providers/types.js';

/** An image's extension, at the end of a run of the line — before a space or the line's end. */
const ENDS_IMAGE = /\.(png|jpe?g)(?=\s|$)/giu;
/** Past this a picture is made smaller before it is sent: the vendors refuse one of five megabytes. */
const MAX_BYTES = 4_500_000;
/** The longest side a picture made smaller keeps: a screen's words still read at it. */
const MAX_SIDE = 2000;
/** At most this many pictures ride one line. */
const MAX_IMAGES = 4;
/** At most this many lookups for one line: a mention read, and each run of it looked up on disk. A dropped picture
 *  takes two. A line of hundreds of `@…png` is a paste, not pictures: looked up whole, it cost the square of its
 *  mentions, and its turn never reached the model (2026-10-01). */
const MAX_LOOKUPS = 16;

/** One line's lookups, spent one at a time: false once none are left. */
const lookups = (n: number): (() => boolean) => {
  let left = n;
  return () => (left -= 1) >= 0;
};

export type Pictured = { readonly text: string; readonly images: readonly Image[] };

const mediaOf = (path: string): Image['mediaType'] => (/\.png$/iu.test(path) ? 'image/png' : 'image/jpeg');

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
};

/** The picture's bytes as a vendor takes them: as they are, or — too big — a JPEG made smaller by macOS's own
 *  `sips`; null where it is too big and cannot be made smaller here. */
const bytesOf = async (path: string): Promise<Image | null> => {
  const bytes = await readFile(path);
  if (bytes.length <= MAX_BYTES) return { mediaType: mediaOf(path), data: bytes.toString('base64') };
  if (process.platform !== 'darwin') return null;
  const out = join(tmpdir(), `briefy-${String(process.pid)}-${basename(path)}.jpg`);
  const made = spawnSync('sips', ['-s', 'format', 'jpeg', '-Z', String(MAX_SIDE), path, '--out', out], { encoding: 'utf8' });
  if (made.status !== 0) return null;
  const small = await readFile(out);
  return small.length <= MAX_BYTES ? { mediaType: 'image/jpeg', data: small.toString('base64') } : null;
};

/** The file a mention at `at` names, spaces and all: the shortest run after the `@` ending in an image's
 *  extension that is a file — `cwd`-relative where it is not absolute — and where the run ends; null for none, or
 *  once the line's lookups are spent. */
const mentioned = async (line: string, at: number, cwd: string, spend: () => boolean): Promise<{ readonly path: string; readonly end: number } | null> => {
  if (!spend()) return null;
  const rest = line.slice(at + 1);
  for (const m of rest.matchAll(ENDS_IMAGE)) {
    if (!spend()) return null;
    const run = rest.slice(0, m.index + m[0].length);
    // A mention under home is spelled `~/…` (`ui/drop.ts`, `sent-pictures.ts`).
    const named = fromHome(run, homedir());
    const path = isAbsolute(named) ? named : join(cwd, named);
    if (await isFile(path)) return { path, end: at + 1 + run.length };
  }
  return null;
};

/** The line with each image it mentions read, and named in its place. A line with none comes back as it is. */
export const pictured = async (line: string, cwd: string): Promise<Pictured> => {
  if (!line.includes('@')) return { text: line, images: [] };
  const images: Image[] = [];
  const spend = lookups(MAX_LOOKUPS);
  let text = '';
  let from = 0;
  for (let at = line.indexOf('@'); at !== -1 && images.length < MAX_IMAGES; at = line.indexOf('@', from)) {
    const startsWord = at === 0 || /\s/u.test(line[at - 1] ?? '');
    const found = startsWord ? await mentioned(line, at, cwd, spend) : null;
    const image = found === null ? null : await bytesOf(found.path).catch(() => null);
    if (found === null || image === null) {
      text += line.slice(from, at + 1);
      from = at + 1;
      continue;
    }
    images.push(image);
    text += `${line.slice(from, at)}[image: ${basename(found.path)}]`;
    from = found.end;
  }
  return { text: text + line.slice(from), images };
};
