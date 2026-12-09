// What is in a folder, for the in-TUI browser (§C11). The one place the client reads a directory itself, and it
// is here rather than in `ui/` because everything under `ui/` is a pure function from state to rows.
//
// It reads the filesystem rather than asking the daemon on purpose: `folders.list` answers "folders near a repo
// you already have", which is the right corpus for completing a path and the wrong one for browsing to a folder
// that does not exist yet. The browser is the fallback for a machine with no folder dialog, and a fallback that
// could not reach the whole disk would not be one.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { branchOf } from '../core/repo.js';
import { attempt } from '../core/result.js';
import type { Browse, Entry } from '../ui/browse.js';

/** How many entries are read before the browser stops looking: a folder with a hundred thousand files in it is
 *  not something to draw, and a list you have to scroll past that is not one you would use. */
const MAX_ENTRIES = 2000;

const entriesIn = (path: string): readonly Entry[] => {
  const read = attempt(() => readdirSync(path, { withFileTypes: true }));
  if (!read.ok) return [];
  return read.value.slice(0, MAX_ENTRIES).map((d) => {
    const dir = d.isDirectory();
    return { name: d.name, dir, branch: dir ? branchOf(join(path, d.name)) : '' };
  });
};

/** The browser opened at a folder, with what is in it. A path that cannot be read comes back empty rather than
 *  throwing: a permission error is a folder with nothing in it as far as this dialog is concerned. */
export const browseAt = (path: string, was?: Browse): Browse => ({
  path,
  entries: entriesIn(path),
  index: 0,
  query: '',
  filtering: false,
  hidden: was?.hidden ?? false,
});

/** One level up. The root's parent is the root, so `←` on `/` is not a way out of the dialog. */
export const parentOf = (path: string): string => dirname(path);
