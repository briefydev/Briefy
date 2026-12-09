// A task's diff read into hunks on a thread beside the daemon's loop (`diff-hub.ts` is the daemon's half). git
// writes the diff from a process of its own, so it never held the loop; reading what it wrote did — up to 16 MB of
// it split into lines, every line tested against the `@@` header, and every hunk of it matched against the one you
// were taking back — and every client and worker waited on the loop meanwhile. Pure text in, plain data out: the
// task's row, its checkout and git stay with the daemon, which alone holds them.
//
// Your own checkout is read here too: its files (`repo.files`, up to 2000 of them walked, each directory's entries
// handled and the list sorted) and its state (`repo.state`, four git processes started and their output read). The
// daemon keeps the repo's turn at git while the state is read (`diff-hub.ts stateOff`), so git here never runs
// beside a command of its own.
import { listFiles } from '../core/files.js';
import { hunksOf, takeBack, type Hunk, type Taken, type WantedHunk } from '../core/hunks.js';
import type { Result } from '../core/result.js';
import { within } from '../core/changes.js';
import { repoState, type RepoState } from '../core/repo-state.js';
import { serveThread, type Failed } from './thread-serve.js';

/** What the daemon asks, under the key `k` its answer comes back with: a diff's hunks — of only the whole files that
 *  fit `cut` characters, when there is one — or the hunk it wants taken back; a checkout's files, at most `limit`;
 *  or a checkout's state. */
export type ToThread = { readonly k: number } & (
  | { readonly t: 'hunks'; readonly diff: string; readonly cut: number | null }
  | { readonly t: 'take'; readonly diff: string; readonly want: WantedHunk }
  | { readonly t: 'files'; readonly root: string; readonly limit: number }
  | { readonly t: 'state'; readonly repo: string }
);

/** The answer to the question `k`: the hunks, the hunk to take back — null once it is not in the diff — the files,
 *  the state, or why a read of the checkout failed. */
export type FromThread = { readonly k: number } & (
  | { readonly t: 'hunks'; readonly hunks: readonly Hunk[] }
  | { readonly t: 'take'; readonly taken: Taken | null }
  | { readonly t: 'files'; readonly files: readonly string[] }
  | { readonly t: 'state'; readonly state: Result<RepoState, string> }
) | Failed;

const answer = (m: ToThread): FromThread | Promise<FromThread> => {
  switch (m.t) {
    case 'hunks':
      return { k: m.k, t: 'hunks', hunks: hunksOf(m.cut === null ? m.diff : within(m.diff, m.cut).text) };
    case 'take':
      return { k: m.k, t: 'take', taken: takeBack(m.diff, m.want) };
    case 'files':
      return listFiles(m.root, m.root, m.limit).then((files) => ({ k: m.k, t: 'files', files }));
    case 'state':
      return repoState(m.repo).then((state) => ({ k: m.k, t: 'state', state }));
    default:
      // Nothing else is asked of it: a message it cannot read stops the thread, which fails every answer it owes.
      throw new Error('it was asked something it does not read');
  }
};

// A read of the checkout that fails fails only its own question, with why; the thread goes on answering the rest.
serveThread(answer);
