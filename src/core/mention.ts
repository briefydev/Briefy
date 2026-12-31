// How a line names a file it hands over: `@` and the path, quoted where the path holds whitespace, the one form the
// installed CLI marked ✳ reads whole (it cuts a bare mention at its first space). Other CLIs read the quotes as words.
// A path that itself holds a `"` stays bare: no quote can hold it.

import { PICTURE_ENDS } from './files.js';

/** A path as a mention spells it after its `@`. */
export const quotedPath = (path: string): string => (/\s/u.test(path) && !path.includes('"') ? `"${path}"` : path);
/** A file mentioned in words. */
export const mentionOf = (path: string): string => `@${quotedPath(path)}`;
/** The path a mention's text names, its quotes taken off. */
export const unquoted = (text: string): string => (text.length > 1 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text);
/** What follows a mention's `@`: a quoted path, or one run without spaces. */
export const MENTIONED = String.raw`"[^"\n]*"|\S+`;

/** A quoted path: its closing quote is its end, whatever follows. */
const QUOTED = /^"[^"\n]*"/u;
const PICTURE_NAME = new RegExp(String.raw`${PICTURE_ENDS}$`, 'iu');
/** A picture's extension at the end of a run of words: before a space or their end. */
const ENDS_PICTURE = new RegExp(String.raw`${PICTURE_ENDS}(?=\s|$)`, 'giu');
/** The runs after a mention's `@` that may name a picture: a quoted one whole, else each ending in a picture's extension,
 *  shortest first, as a bare path with spaces in a line typed before the quotes holds it. */
export const pictureRuns = (rest: string): readonly string[] => {
  const quoted = QUOTED.exec(rest)?.[0];
  if (quoted !== undefined) return PICTURE_NAME.test(unquoted(quoted)) ? [quoted] : [];
  return [...rest.matchAll(ENDS_PICTURE)].map((m) => rest.slice(0, m.index + m[0].length));
};
