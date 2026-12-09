// Reading JSON that came from somewhere else (R7): the daemon's answers, a saved report, a config file. One
// place, because "try, catch, null" written twice is the same bug waiting in two files.
export const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** An unknown object's own fields, without a cast: `Object.entries` is the parser R9 asks for instead of `as`. */
export const fields = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v)) : {});

/** Whether a record holds the same value in every field the second one has: a memo's key, compared to the one it was
 *  made for. */
export const sameFields = (was: object | null, now: object): boolean => {
  if (was === null) return false;
  const old = fields(was);
  return Object.entries(now).every(([k, v]) => old[k] === v);
};

/** Whether two plain values hold the same data all the way down: arrays by index, records by own field, the rest
 *  by identity. Reads in place, so a comparison made every second leaves nothing to collect (S167). */
export const sameData = (was: unknown, now: unknown): boolean => {
  if (was === now) return true;
  if (typeof was !== 'object' || typeof now !== 'object' || was === null || now === null) return false;
  if (Array.isArray(was) || Array.isArray(now)) return Array.isArray(was) && Array.isArray(now) && sameItems(was, now);
  return sameKeys(was, now);
};
const sameItems = (was: readonly unknown[], now: readonly unknown[]): boolean => was.length === now.length && was.every((v, i) => sameData(v, now[i]));
const sameKeys = (was: object, now: object): boolean => {
  const keys = Object.keys(now);
  return keys.length === Object.keys(was).length && keys.every((k) => Object.hasOwn(was, k) && sameData(Reflect.get(was, k), Reflect.get(now, k)));
};

/** The object in whatever a model answered — fenced, prefaced, or bare (the arbiter, the one-call review): the
 *  first `{` to the last `}`, parsed. Null when there is none. */
export const objectIn = (text: string): unknown => {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  return from < 0 || to < from ? null : parsed(text.slice(from, to + 1));
};
