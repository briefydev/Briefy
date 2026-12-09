// One directory walker (R7): the repo scan counts with it, the raw worker lists with it.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from './result.js';

export type WalkOptions = { readonly skip: ReadonlySet<string>; readonly maxDepth: number; readonly limit: number };

export type Seen = { readonly path: string; readonly name: string; readonly depth: number; readonly isDirectory: boolean };

type At = { readonly dir: string; readonly depth: number };

/** One directory: what it holds is visited, and its own subdirectories are queued for the next level down.
 *  Returns how many files it added, so a level shares the budget out instead of one directory taking it all. */
const readLevel = async (at: At & { readonly room: number }, o: WalkOptions, visit: (e: Seen) => void, next: At[]): Promise<number> => {
  const entries = await tryCatch(() => readdir(at.dir, { withFileTypes: true }));
  if (!entries.ok) return 0;
  let files = 0;
  for (const e of entries.value) {
    if (files >= at.room) break;
    if (e.name.startsWith('.') || o.skip.has(e.name)) continue;
    const path = join(at.dir, e.name);
    const isDirectory = e.isDirectory();
    visit({ path, name: e.name, depth: at.depth, isDirectory });
    if (isDirectory && at.depth < o.maxDepth) next.push({ dir: path, depth: at.depth + 1 });
    else if (!isDirectory) files += 1;
  }
  return files;
};

/** Level by level, skipping named directories and dotfiles; stops after `limit` files. `visit` sees files and
 *  directories. Breadth first, because depth first let whichever directory `readdir` happened to hand over
 *  first eat the whole budget: on a repo with a large generated directory sorting before `src/`, the file list
 *  and `@` completion could not see a single source file, nor the ones in the repo root — and the screen
 *  reported the cut number as the repo's total (measured 2026-09-04 on this repo's own shape, R27). Shallow
 *  files are the ones a developer means, so they are the ones the budget buys. */
export const walkFiles = async (root: string, o: WalkOptions, visit: (e: Seen) => void): Promise<void> => {
  let files = 0;
  let level: readonly At[] = [{ dir: root, depth: 0 }];
  while (level.length > 0 && files < o.limit) {
    const next: At[] = [];
    // An equal share of what is left, per directory on this level: without it one directory holding thousands of
    // generated files took the whole budget for its level and nothing beside it was ever seen.
    const share = Math.max(1, Math.ceil((o.limit - files) / level.length));
    for (const at of level) {
      if (files >= o.limit) break;
      files += await readLevel({ ...at, room: Math.min(share, o.limit - files) }, o, visit, next);
    }
    level = next;
  }
};
