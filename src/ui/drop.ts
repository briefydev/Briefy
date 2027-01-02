// A file dropped on the terminal (pain: "file drag and drop should work too"). Terminals do not agree on how a
// drop arrives: most *type* the path with shell escaping and no markers, some send it as a bracketed paste, and
// Finder escapes spaces and punctuation. This turns whatever arrived into the files it names — or says it named
// none, so the text stays what the developer typed. Pure: existence is asked, never read here.
import { constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { PICTURE_ENDS } from '../core/files.js';
import { firstFreeSync } from '../core/free-name.js';
import { mentionOf } from '../core/mention.js';
import { canonicalPath, underHome } from '../core/repo.js';
import type { Result } from '../core/result.js';
import { reduceEditor, type Editor } from './editor.js';

/** `\<c>` is how a terminal escapes a space or a bracket in a dropped path; a dropped path has no other escapes. */
const unescape = (text: string): string => text.replace(/\\(.)/gu, '$1');

/** Split on spaces that are not escaped, so `/a/my file.txt` stays one candidate and `/a /b` becomes two. */
const candidates = (text: string): readonly string[] =>
  text
    .trim()
    .split(/(?<!\\)\s+/u)
    .filter((part) => part !== '');

const FILE_URL = 'file://';

/** One candidate as a path: a `file://` URL, a quoted path, or an escaped one. */
const asPath = (raw: string): string => {
  const bare = raw.replace(/^['"]|['"]$/gu, '');
  return bare.startsWith(FILE_URL) ? decodeURIComponent(bare.slice(FILE_URL.length)) : unescape(bare);
};

export type Dropped = {
  /** The files the text named, in order. Empty when the text was not a drop. */
  readonly paths: readonly string[];
};

/** What a drop or paste named. `exists` decides — it is the only way to tell "two paths" from "one with a space",
 *  and the only way to know a pasted sentence is not a filename. Every candidate must exist, or this was text. */
export const dropped = (text: string, exists: (path: string) => boolean): Dropped => {
  if (text.trim() === '' || text.includes('\n')) return { paths: [] };
  const parts = candidates(text);
  const paths = parts.map(asPath);
  const all = paths.length > 0 && paths.every((p) => p.startsWith('/') && exists(p));
  if (all) return { paths };
  // A single path with unescaped spaces ("/Users/me/my file.txt" typed by a terminal that escapes nothing).
  const whole = asPath(text.trim());
  return whole.startsWith('/') && exists(whole) ? { paths: [whole] } : { paths: [] };
};

/** How a dropped file enters the draft: the mention the front already understands, one per file, written the
 *  short way when it is inside the repo — which needs both spellings of /tmp to be the same place — and under home as
 *  `~/…` (Track 1 step 6): the line reaches the model, the store and the phone, and a home's own path names its owner.
 *  `cwd` '' is a folder where a project starts (home, Downloads: `dropFrom`): every file there is spelled from home, so
 *  the daemon finds it to copy into the project it makes (`harness/project-files.ts`). */
export const mentionsFor = (paths: readonly string[], cwd: string, home = homedir()): string => {
  const root = cwd === '' ? null : `${canonicalPath(cwd)}/`;
  const inside = (p: string): string => (root !== null && canonicalPath(p).startsWith(root) ? canonicalPath(p).slice(root.length) : underHome(p, home));
  return `${paths.map((p) => mentionOf(inside(p))).join(' ')} `;
};

/** **The folder a drop is spelled from** (`mentionsFor`'s `cwd`): the one this client stands in, so a file inside it keeps
 *  its short name — or '' where it is no project and work asked for there starts one (`starts`: `core/refuse-init.ts
 *  startsProject`), so every file is spelled from home, to be copied into the project Briefy makes. A folder git has never
 *  seen that would become a repo itself is not such a place: its own files stay spelled as they are (the review of
 *  2026-11-29 — they were spelled from home, and the brief named `~/code/site/notes.md` for the repo's own `notes.md`). */
export const dropFrom = (attached: { readonly repo: string; readonly folder: string }, starts: (folder: string) => boolean): string =>
  attached.repo === '' && starts(attached.folder) ? '' : attached.folder;

/** A picture in a folder that empties itself: a screenshot's floating thumbnail dragged in is a file under the temp
 *  folder that macOS takes away seconds later — before the line is sent. */
const PASSING = /^\/(private\/)?(var\/folders|tmp)\//u;
const PICTURE = new RegExp(`${PICTURE_ENDS}$`, 'iu');

/** A file kept under the home's drops by `take`, named for `tail` with the time first: two kept in one millisecond each
 *  get a name of their own, never the other's (`free-name.ts`). */
const inDrops = (home: string, tail: string, take: (at: string) => unknown): Result<string, Error> => {
  const dir = join(home, 'drops'), stamp = String(Date.now());
  mkdirSync(dir, { recursive: true });
  return firstFreeSync((n) => join(dir, `${stamp}${n === 0 ? '' : `-${String(n)}`}-${tail}`), take);
};

/** A passing picture copied under the home at the drop, and the copy's path; anything else, its own path. */
export const keepDropped = (home: string) => (path: string): string => {
  if (!PASSING.test(path) || !PICTURE.test(path)) return path;
  try {
    const kept = inDrops(home, basename(path), (at) => { copyFileSync(path, at, constants.COPYFILE_EXCL); });
    return kept.ok ? kept.value : path;
  } catch {
    return path;
  }
};

/** A paste past this is kept as a file and mentioned, as a picture is: whole in the line, it went into every request
 *  after it (2026-12-13: a picture pasted as 7.5 million characters froze the screen and then filled the chat). */
const LARGE = 100_000;
/** How a picture's bytes open when a terminal pastes them percent-encoded. */
const PNG_PASTED = '%C2%89PNG';
const PNG_MARK = '\u0089PNG';
/** A very large paste written under the home's drops, and its path; null for any other, or where it could not be kept. */
export const keepLarge = (home: string) => (text: string): string | null => {
  if (text.length <= LARGE) return null;
  try {
    const raw = text.startsWith(PNG_PASTED) ? decodeURIComponent(text.trim()) : text;
    const picture = raw.startsWith(PNG_MARK);
    const kept = inDrops(home, `paste.${picture ? 'png' : 'txt'}`, (at) => { writeFileSync(at, raw, { flag: 'wx', encoding: picture ? 'latin1' : 'utf8' }); });
    return kept.ok ? kept.value : null;
  } catch {
    return null;
  }
};

/** A picture pasted off the clipboard, written under the home's drops for this account alone, and its path. */
export const keepPasted = (home: string, png: Buffer): string => {
  const kept = inDrops(home, 'paste.png', (at) => { writeFileSync(at, png, { flag: 'wx', mode: 0o600 }); });
  if (!kept.ok) throw kept.error;
  return kept.value;
};

/** A drop with the daemon on another machine (`briefy --host`): the file is here and whatever reads a mention is
 *  there, so no mention is made — it would name a file that machine does not have, or has as something else. The
 *  text stays as it arrived (false: not taken), and a drop that named files here says so. */
export const dropElsewhere = (text: string, o: { readonly exists: (path: string) => boolean; readonly say: (text: string) => void; readonly target: string }): false => {
  const { paths } = dropped(text, o.exists);
  const one = paths.length === 1;
  if (paths.length > 0) o.say(`${one ? 'that file is' : `those ${String(paths.length)} files are`} on this machine, and Briefy’s background service runs on ${o.target} — copy ${one ? 'it' : 'them'} there (scp) and mention the path there`);
  return false;
};

/** The App's half, made pure enough to live here: whatever arrived becomes mentions in the draft, or nothing. */
export const dropInserter =
  (o: { readonly update: (f: (e: Editor) => Editor) => void; readonly repo: string; readonly exists: (path: string) => boolean; readonly keep?: (path: string) => string; /** Where a very large paste was kept (`keepLarge`). */ readonly large?: (text: string) => string | null }) =>
  (text: string): boolean => {
    const big = o.large?.(text) ?? null;
    const paths = big === null ? dropped(text, o.exists).paths : [big];
    if (paths.length === 0) return false;
    o.update((e) => reduceEditor(e, { type: 'insert', text: mentionsFor(paths.map(o.keep ?? ((p) => p)), o.repo) }));
    return true;
  };
