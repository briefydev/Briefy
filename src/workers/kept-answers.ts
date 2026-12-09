// A checkout's heavy answers, kept per repo (`diff-hub.ts`): its files and its state are read once and given again
// while git's own files say nothing moved and the answer is young. Each repo keeps its own, by the question's inputs
// (a list of 2 files is not a list of 2000). A read is kept the moment it starts, so asks that meet it share it; one
// that fails is let go, so the next ask reads again. `forget` lets a repo's answers go at once — and a read that was
// already out when it did is never kept after: it lands in the answers that were let go, not the ones there now.
// Pending and completed reads occupy the same bounded map; eviction leaves existing callers' promises intact.
import type { Result } from '../core/result.js';

/** `out`: the read is still out; set once it settles. */
type Kept<T> = { readonly stamp: string; readonly at: number; readonly answer: Promise<Result<T, string>>; out: boolean };

const DEFAULT_MOST = 64;

/** One ask of a shelf: `key`'s answer in `repo` under `stamp`, `read` where it has none to give. */
type Taken<T> = (repo: string, key: string, stamp: string, read: () => Promise<Result<T, string>>) => Promise<Result<T, string>>;

export type Shelf<T> = {
  /** `key`'s answer in `repo`: the one kept while `stamp` is the one it was read under and it is younger than
   *  `freshMs`, else `read`'s, kept from now. */
  readonly kept: Taken<T>;
  /** As `kept`, but while the read of what moved is out the last good answer is handed back at once (stale while it
   *  is read again): for an asker that asks again soon, never one that asks once. */
  readonly fresher: Taken<T>;
  /** Every answer kept for `repo`, let go: the next ask of each reads again. */
  readonly forget: (repo: string) => void;
};

/** Keep at most `most` questions per repo (64 by default), evicting the oldest read first. A production file list
 *  has a key per requested limit; the cap bounds that variety without restricting which limits callers may ask for. */
export const shelf = <T>(o: { readonly freshMs: number; readonly most?: number; readonly now?: () => number }): Shelf<T> => {
  const now = o.now ?? Date.now;
  const most = o.most ?? DEFAULT_MOST;
  const repos = new Map<string, Map<string, Kept<T>>>();
  /** **The last good answer of each key**, for an ask that may be handed it while a newer read is out (`stale`). */
  const good = new Map<string, Map<string, Result<T, string>>>();
  const of = <V>(all: Map<string, Map<string, V>>, repo: string): Map<string, V> => {
    const one = all.get(repo) ?? new Map<string, V>();
    all.set(repo, one);
    return one;
  };
  /** A kept read still answers `stamp`: out for it now, or read under it inside `freshMs`. */
  const answers = (hit: Kept<T> | undefined, stamp: string, at: number): hit is Kept<T> => hit?.stamp === stamp && at >= hit.at && (hit.out || at - hit.at < o.freshMs);
  /** `mine` kept from now: the oldest read past `most` let go, and `mine`'s own place too should it fail. */
  const keep = (keys: Map<string, Kept<T>>, goods: Map<string, Result<T, string>>, key: string, mine: Kept<T>): void => {
    keys.delete(key);
    keys.set(key, mine);
    const oldest = keys.keys().next();
    if (keys.size > most && oldest.done !== true) {
      keys.delete(oldest.value);
      goods.delete(oldest.value);
    }
    // Only this read's own place is let go: a newer read kept since, or a repo forgotten meanwhile, is left as it is.
    const letGo = (): void => {
      mine.out = false;
      if (keys.get(key) === mine) keys.delete(key);
    };
    mine.answer.then((r) => {
      mine.out = false;
      if (!r.ok) letGo();
      else if (keys.get(key) === mine) goods.set(key, r);
    }, letGo);
  };
  type Ask = { readonly repo: string; readonly key: string; readonly stamp: string; readonly read: () => Promise<Result<T, string>>; readonly stale: boolean };
  const take = ({ repo, key, stamp, read, stale }: Ask): Promise<Result<T, string>> => {
    const keys = of(repos, repo);
    const goods = of(good, repo);
    // `stale` (2026-10-23, Cursor's and Claude Code's way): what was last read is handed back at once while the read
    // of what moved is out — a worker switched to drew its diff a second late, from ~17 git processes, on every switch.
    const last = stale ? goods.get(key) : undefined;
    const hit = keys.get(key);
    const at = now();
    if (answers(hit, stamp, at)) return hit.out && last !== undefined ? Promise.resolve(last) : hit.answer;
    const mine: Kept<T> = { stamp, at, answer: Promise.resolve().then(read), out: true };
    keep(keys, goods, key, mine);
    return last === undefined ? mine.answer : Promise.resolve(last);
  };
  return {
    kept: (repo, key, stamp, read) => take({ repo, key, stamp, read, stale: false }),
    fresher: (repo, key, stamp, read) => take({ repo, key, stamp, read, stale: true }),
    forget: (repo) => {
      repos.delete(repo);
      good.delete(repo);
    },
  };
};
