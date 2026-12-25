// One at a time, per key (R7): a queue keyed by whatever must not run concurrently with itself.
//
// The case it exists for is a git merge. There is one working tree and git takes one index lock, so two merges
// racing is not a conflict to resolve but a corruption to avoid: the loser's `--abort` would clear the winner's
// `MERGE_HEAD` mid-merge, and its `HEAD^1..HEAD` file list would name the winner's files as its own. Typing
// `/merge` twice needed two keystrokes; disposition merges unattended, so the race became routine (R20 review).

/** **One run at a time, and what is asked meanwhile joins it.** `run` reads what was asked `now`, and `takes` it once it uses
 *  it; until then `join` may add what is asked next. Anything else is run after it. The first is begun at once. */
export type AskedRun<I> = { readonly now: () => I; readonly takes: () => I; readonly taken: () => boolean };
export const joined = <I, R>(run: (asked: AskedRun<I>) => Promise<R>, join: (waiting: I, next: I) => I | null): ((input: I) => Promise<R>) => {
  let going: { input: I; taken: boolean; readonly done: Promise<R> } | null = null;
  const begin = (input: I): Promise<R> => {
    const { promise, resolve, reject } = Promise.withResolvers<R>(), mine = { input, taken: false, done: promise };
    going = mine;
    run({ now: () => mine.input, takes: () => { mine.taken = true; return mine.input; }, taken: () => mine.taken }).finally(() => { going = null; }).then(resolve, reject);
    return promise;
  };
  const ask = (input: I): Promise<R> => {
    if (going === null) return begin(input);
    const both = going.taken ? null : join(going.input, input);
    if (both === null) return going.done.then(() => ask(input), () => ask(input));
    going.input = both;
    return going.done;
  };
  return ask;
};

/** In-flight work per key. A key with nothing running is absent, so the map does not grow with idle repos. */
const running = new Map<string, Promise<unknown>>();

/** **A turn on `key`, held until given back** — for work that is not one promise, a stream's whole run. `taken`
 *  resolves, after whatever is queued for `key`, to the function that gives the turn back; `busy` is whether
 *  something held or awaited the key when it was asked, so a waiter can say it waits. */
export const turnOf = (key: string): { readonly busy: boolean; readonly taken: Promise<() => void> } => {
  const before = running.get(key);
  let giveBack = (): void => undefined;
  const given = new Promise<void>((resolve) => { giveBack = resolve; });
  const held = (async () => {
    await before?.catch(() => undefined);
    await given;
  })();
  running.set(key, held);
  void held.finally(() => { if (running.get(key) === held) running.delete(key); });
  return { busy: before !== undefined, taken: (async () => { await before?.catch(() => undefined); return giveBack; })() };
};

/** Runs `work` after whatever is already queued for `key`, and never before it. A rejection upstream does not
 *  cancel what is waiting: the queue is about ordering, not about outcome, and each caller keeps its own result.
 *  It chains on the same map as `turnOf` but not through its `taken`, whose extra hop would start work on a free
 *  key later than the caller's next tick. */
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
