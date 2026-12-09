// The folders `+ add a folder` offers (plan.md 31.2a). No name prompt and no picker screen: the seeds are git
// repos beside the ones you already have, because that is where the next one nearly always is, and the row that
// asks for them is a rail stop reusing the completion popup the composer already draws.
//
// Two outcomes are the dock card you already have: a folder already added just attaches, and one that is not a
// git repo offers `git init here?`. Both are told by what this returns, so the client never has to guess.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt } from '../core/result.js';

export type Folder = {
  readonly path: string;
  readonly name: string;
  /** It has a `.git`, so `⏎` adopts it; without one the card offers to `git init` there. */
  readonly repo: boolean;
  /** The daemon already knows it: `⏎` just attaches, and the row says so before you press anything. */
  readonly added: boolean;
};

/** How many the popup can usefully show; past this the path completer is the faster way in. */
const LIMIT = 60;

const dirsIn = (at: string): readonly string[] => {
  const read = attempt(() => readdirSync(at, { withFileTypes: true }));
  return read.ok ? read.value.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => join(at, e.name)) : [];
};

/** Every folder beside a repo the daemon knows, the git ones first and the ones it already has marked. */
export const foldersNear = (repos: readonly string[]): readonly Folder[] => {
  const known = new Set(repos);
  const parents = [...new Set(repos.filter((r) => r !== '').map((r) => dirname(r)))];
  const seen = new Set<string>();
  const out: Folder[] = [];
  for (const path of parents.flatMap(dirsIn)) {
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, name: path.slice(dirname(path).length + 1), repo: existsSync(join(path, '.git')), added: known.has(path) });
  }
  // A git repo you have not added yet is the answer nine times in ten, so it sorts first; then the rest by name.
  return [...out].sort((a, b) => Number(b.repo) - Number(a.repo) || Number(a.added) - Number(b.added) || a.name.localeCompare(b.name)).slice(0, LIMIT);
};
