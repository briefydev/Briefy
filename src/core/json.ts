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

/** Every balanced `{…}` in the text, as [start, end] in the order each closes. Inside a brace a JSON string's braces
 *  do not count; outside every brace a quote is prose's, so a quoted word in a sentence never swallows the object after it. */
const braced = (text: string): (readonly [number, number])[] => {
  const spans: (readonly [number, number])[] = [], open: number[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '\\') i += 1;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = open.length > 0;
    else if (ch === '{') open.push(i);
    else if (ch === '}') {
      const from = open.pop();
      if (from !== undefined) spans.push([from, i]);
    }
  }
  return spans;
};

/** **Each object in whatever a model answered**, wherever it starts — fenced, after a sentence, between two — in the
 *  order it starts: the outermost `{…}` that parses, else the ones inside it. One pass over the text, then a parse of
 *  each candidate, so a long answer full of braces stays linear in its scan. */
export function* objectsIn(text: string): Generator {
  let through = -1;
  for (const [from, to] of braced(text).sort((a, b) => a[0] - b[0])) {
    if (to <= through) continue;
    const value = parsed(text.slice(from, to + 1));
    if (value === null) continue;
    through = to;
    yield value;
  }
}

/** The first object in whatever a model answered (the arbiter, the one-call review): `objectsIn`'s first. Null when
 *  there is none. */
export const objectIn = (text: string): unknown => objectsIn(text).next().value ?? null;
