// A task can be resumed while it lands. The landing sets the task's branch aside, and the resume cuts a checkout from
// that branch: the one that comes first finishes before the other looks.

/** The branches runs are taking up, each with how many, and those being set aside. */
const taken = new Map<string, number>(), leaving = new Map<string, Promise<boolean>>();
const keyOf = (repo: string, branch: string): string => `${repo}\0${branch}`;

/** `setAside`, unless a run is taking the branch up: false then, and a later sweep reads that row again.
 *  A landing and the sweep it starts set one branch aside once. */
export const unlessTaken = (repo: string, branch: string, setAside: () => Promise<boolean>): Promise<boolean> => {
  const key = keyOf(repo, branch), going = leaving.get(key);
  if (taken.has(key)) return Promise.resolve(false);
  if (going !== undefined) return going;
  const mine = setAside().finally(() => leaving.delete(key));
  leaving.set(key, mine);
  return mine;
};

/** `cut`, with the task's own branch, where it has one, staying until it settles. One being set aside goes first; `back` then puts it back. */
export const takingUp = async <T, R extends { readonly branch?: string | null }>(repo: string, row: R, { back, cut }: { readonly back: (row: R) => Promise<void>; readonly cut: () => Promise<T> }): Promise<T> => {
  const key = keyOf(repo, row.branch ?? '');
  taken.set(key, (taken.get(key) ?? 0) + 1);
  try {
    await leaving.get(key)?.catch(() => false);
    await back(row);
    return await cut();
  } finally {
    const left = (taken.get(key) ?? 1) - 1;
    if (left === 0) taken.delete(key);
    else taken.set(key, left);
  }
};
