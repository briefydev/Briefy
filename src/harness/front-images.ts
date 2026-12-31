// Pictures in a line: a file dropped on the composer lands as `@<path>` (`core/mentions.ts` reads it), and the front sends
// the picture itself with the turn, on every family. The model reads `[image: <name>]` in its place.
import { basename } from 'node:path';
import { FRONT } from '../core/budgets.js';
import { lookups, MAX_LOOKUPS, mentioned, startsWord } from '../core/mentions.js';
import type { Image } from '../providers/types.js';
import { pictureAt } from '../providers/picture.js';

export type Pictured = { readonly text: string; readonly images: readonly Image[] };

/** The line with each image it mentions read, and named in its place. A line with none comes back as it is. */
export const pictured = async (line: string, cwd: string): Promise<Pictured> => {
  if (!line.includes('@')) return { text: line, images: [] };
  const images: Image[] = [];
  const spend = lookups(MAX_LOOKUPS);
  let text = '';
  let from = 0;
  for (let at = line.indexOf('@'); at !== -1 && images.length < FRONT.picturesLine; at = line.indexOf('@', from)) {
    const found = startsWord(line, at) ? await mentioned(line, at, cwd, spend) : null;
    const image = found === null ? null : await pictureAt(found.path).catch(() => null);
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
