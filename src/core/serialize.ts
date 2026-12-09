// One at a time, per key (R7): a queue keyed by whatever must not run concurrently with itself.
//
// The case it exists for is a git merge. There is one working tree and git takes one index lock, so two merges
// racing is not a conflict to resolve but a corruption to avoid: the loser's `--abort` would clear the winner's
// `MERGE_HEAD` mid-merge, and its `HEAD^1..HEAD` file list would name the winner's files as its own. Typing
// `/merge` twice needed two keystrokes; disposition merges unattended, so the race became routine (R20 review).

/** In-flight work per key. A key with nothing running is absent, so the map does not grow with idle repos. */
const running = new Map<string, Promise<unknown>>();

/** Runs `work` after whatever is already queued for `key`, and never before it. A rejection upstream does not
 *  cancel what is waiting: the queue is about ordering, not about outcome, and each caller keeps its own result. */
export const oneAtATime = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const before = running.get(key);
  const mine = (async () => {
    await before?.catch(() => undefined);
    return work();
  })();
  running.set(key, mine);
  try {
    return await mine;
  } finally {
    if (running.get(key) === mine) running.delete(key);
  }
};
