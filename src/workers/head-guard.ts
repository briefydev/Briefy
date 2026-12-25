// **A worker never moves its HEAD** (proof runs 10 and 11, 2026-09-26). A worker's checkout is detached on purpose: it
// commits where HEAD is, and Briefy moves the task's branch to those commits from outside (`workers/head.ts`). A
// conflict fix told to merge origin/main checked the PR's branch out by name — the jail allows that, since it writes
// only the worktree's own HEAD — and then every commit was refused, because that branch's ref is not one a worker may
// write; the leash paused the task after three. The brief and the rules file already said so, and both runs did it
// anyway: words are not a guard. So the move itself is refused, before it runs, with the way out in the refusal.
//
// Read as git reads it: `git checkout` moves HEAD only with one argument that is not a path, or with a flag that
// makes or leaves a branch; with `--`, or a tree-ish and paths, it restores files and HEAD stays. A command aimed at
// another repository — `cd /tmp/x`, `git -C /tmp/x` — is that repository's business, not this checkout's.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { Forbid } from './adapter.js';
import { ENV_ASSIGN, gitVerbAt, inlineProgramOf, oneSpaced, stagesOf, unwrapped } from '../core/shell-line.js';
import { commandsOf, literal } from '../core/shell-pieces.js';
import { askedAfter, commandOf } from './tool-calls.js';

export const HEAD_REFUSAL =
  'this checkout’s HEAD is detached on purpose, and Briefy moves the task’s branch to your commits: never switch, check out or create a branch, and never move HEAD — commit where HEAD is. To take another branch in, `git merge <ref>` here; to restore a file, `git checkout -- <path>` or `git restore <path>`';

/** `git checkout` flags that make, leave or detach a branch, whatever follows them. */
const MOVES: ReadonlySet<string> = new Set(['-b', '-B', '--orphan', '--detach', '-']);
/** …and the ones that make it a file operation: hunks, or paths read from a file. */
const FILES = /^(?:-p|--patch|--pathspec-from-file(?:=.*)?)$/u;
/** A word the shell reads as a redirect, not an argument git is handed: `2>&1`, `>out`, `<in`. */
const REDIRECT = /^\d*[<>&]/u;
/** A directory the line cannot settle — a variable, a substitution — is taken to be somewhere else. */
const UNSETTLED = /[$`]/u;

const bare = (word: string): string => word.replace(/^["']|["']$/gu, '');
const withoutAssignments = (words: readonly string[]): readonly string[] => words.slice(Math.max(0, words.findIndex((w) => !ENV_ASSIGN.test(w))));
/** A stage's words from the program it runs, quotes off, assignments before it dropped. */
const programWords = (stage: string): readonly string[] => withoutAssignments(unwrapped(withoutAssignments(stage.trim().split(/\s+/u)))).map(bare);

const inside = (root: string, dir: string): boolean => dir === root || dir.startsWith(root + sep);
/** Where a word sends a command from `dir`, or `null` when the line cannot say. */
const dirOf = (dir: string, word: string): string | null => {
  if (UNSETTLED.test(word)) return null;
  if (word === '~' || word.startsWith('~/')) return join(homedir(), word.slice(1));
  return isAbsolute(word) ? resolve(word) : resolve(dir, word);
};

/** Where a stage that is a `cd` goes from `dir`, its quotes read. */
const cdFrom = (dir: string, stage: string): string | null => {
  const words = commandsOf(stage)[0]?.words ?? [], to = words[words.findIndex((w) => w.said === 'cd') + 1];
  return to !== undefined && literal(stage, to) ? resolve(dir, to.said) : dirOf(dir, to?.said ?? '~');
};

/** Git's own `-C <dir>` options, applied in order; `null` once one cannot be read. */
const gitDir = (dir: string, words: readonly string[], verbAt: number): string | null => {
  let at: string | null = dir;
  for (let i = 1; i < verbAt && at !== null; i += 1) if (words[i] === '-C') at = dirOf(at, words[i + 1] ?? '');
  return at;
};

/** A `git checkout` that moves HEAD: a flag that does, or one argument that names no path from `dir`. */
const checkoutMoves = (dir: string, args: readonly string[]): boolean => {
  if (args.includes('--') || args.some((a) => FILES.test(a))) return false;
  if (args.some((a) => MOVES.has(a))) return true;
  const named = args.filter((a) => !a.startsWith('-') && !REDIRECT.test(a));
  const [only = ''] = named;
  return named.length === 1 && only !== '.' && !/[*?[]/u.test(only) && !existsSync(join(dir, only));
};

/** Does one stage, run from `dir`, move this checkout's HEAD. */
const stageMoves = (root: string, dir: string, words: readonly string[]): boolean => {
  if (words[0] === 'gh') return words[1] === 'pr' && words[2] === 'checkout';
  if (words[0] !== 'git') return false;
  const verbAt = gitVerbAt(words);
  const at = gitDir(dir, words, verbAt);
  if (at === null || !inside(root, at)) return false;
  const verb = words[verbAt] ?? '';
  return verb === 'switch' || (verb === 'checkout' && checkoutMoves(at, words.slice(verbAt + 1)));
};

/** Every stage of a command, the directory each runs from followed through its `cd`s, and a shell's `-c` read as a
 *  line of its own. A `cd` the line cannot settle leaves the rest of the line to somewhere else. */
const lineMoves = (root: string, command: string, from: string): boolean => {
  let dir: string | null = from;
  for (const stage of stagesOf(oneSpaced(command))) {
    const words = programWords(stage);
    const inline = inlineProgramOf(stage);
    if (dir !== null && inline !== null && lineMoves(root, inline, dir)) return true;
    if (words[0] === 'cd' && dir !== null) dir = cdFrom(dir, stage);
    else if (dir !== null && stageMoves(root, dir, words)) return true;
  }
  return false;
};

/** A worker's `forbid` with the HEAD guard behind it: the `forbid` it wraps answers first, then this checkout's HEAD — read
 *  off every route's shell call (`tool-calls.ts commandOf`). */
export const keepingHead = (root: string, forbid: Forbid): Forbid =>
  askedAfter(forbid, (tool, input) => {
    const command = commandOf(tool, input);
    return command !== null && lineMoves(resolve(root), command, resolve(root)) ? HEAD_REFUSAL : null;
  });
