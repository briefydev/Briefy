// The files a line mentions: a file dropped on the composer lands as `@<path>` (`ui/drop.ts`), and is taken the way the
// drop wrote it, spaces and all: a CLI's own reading of `@` stops at the first space, and every macOS screenshot has
// some in its name. A mention ends at a picture's extension before a space or the line's end.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { PICTURE_ENDS } from './files.js';
import { fromHome } from './repo.js';

/** An image's extension, at the end of a run of the line — before a space or the line's end. */
const ENDS_IMAGE = new RegExp(String.raw`${PICTURE_ENDS}(?=\s|$)`, 'giu');
/** Lookups on disk for one line, two for a dropped picture: a paste of hundreds of `@…png` cost the square of them. */
export const MAX_LOOKUPS = 16;

/** One line's lookups, spent one at a time: false once none are left. */
export const lookups = (n: number): (() => boolean) => {
  let left = n;
  return () => (left -= 1) >= 0;
};

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
};

/** Whether the `@` at `at` begins a word. */
export const startsWord = (line: string, at: number): boolean => at === 0 || /\s/u.test(line[at - 1] ?? '');

/** The file a mention at `at` names, spaces and all: the shortest run after the `@` ending in an image's
 *  extension that is a file — `cwd`-relative where it is not absolute — and where the run ends; null for none, or
 *  once the line's lookups are spent. */
export const mentioned = async (line: string, at: number, cwd: string, spend: () => boolean): Promise<{ readonly path: string; readonly end: number } | null> => {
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

/** Every picture file a line mentions, each once, in the order it first comes: where it is, and how the line spells it. */
export const mentionedFiles = async (line: string, cwd: string): Promise<readonly { readonly path: string; readonly spelled: string }[]> => {
  const found: { readonly path: string; readonly spelled: string }[] = [], spend = lookups(MAX_LOOKUPS);
  for (let at = line.indexOf('@'); at !== -1; at = line.indexOf('@', at + 1)) {
    const one = startsWord(line, at) ? await mentioned(line, at, cwd, spend) : null;
    if (one !== null && !found.some((f) => f.path === one.path)) found.push({ path: one.path, spelled: line.slice(at + 1, one.end) });
  }
  return found;
};
