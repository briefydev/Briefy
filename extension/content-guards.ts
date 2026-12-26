/** Original target meanings, retained in the isolated world for this document alone. */
export type Guard = Readonly<Record<string, string>>;
type GuardMark = {
  readonly remember: (guards: ReadonlyMap<string, Guard>) => string;
  readonly changed: (ref: string, now: Guard, observation?: string) => string | null;
};

/** Injected as a function: every runtime dependency belongs inside this body. */
export const installGuards = (): void => {
  const MARK = '__briefyGuards';
  if (Reflect.has(globalThis, MARK)) return;
  const HISTORY_LIMIT = 32, DOCUMENT_WORDS = 4, RADIX = 36, VALUE_MAX = 60, HALF = 2;
  const documentId = [...crypto.getRandomValues(new Uint32Array(DOCUMENT_WORDS))].map((n) => n.toString(RADIX)).join('-');
  const history = new Map<string, ReadonlyMap<string, Guard>>();
  let latest: ReadonlyMap<string, Guard> = new Map();
  let observed = 0;
  const remember = (guards: ReadonlyMap<string, Guard>): string => {
    const observation = `${documentId}:${String(++observed)}`;
    latest = guards;
    history.set(observation, guards);
    const oldest = history.keys().next().value;
    if (history.size > HISTORY_LIMIT && oldest !== undefined) history.delete(oldest);
    return observation;
  };
  const changed = (ref: string, now: Guard, observation?: string): string | null => {
    const was = (observation === undefined ? latest : history.get(observation))?.get(ref);
    if (was === undefined) return observation === undefined ? null : 'the original observation is missing, expired, or belongs to another document';
    // Turned on since it was read is the same control: words typed in a chat's box turn its Send on. The click itself
    // refuses one that is off.
    const field = Object.keys(was).find((key) => was[key] !== now[key] && !(key === 'disabled' && now[key] === 'no'));
    if (field === undefined) return null;
    const a = was[field] ?? '', b = now[field] ?? '';
    let at = 0;
    while (at < a.length && a[at] === b[at]) at += 1;
    const from = Math.max(0, at - VALUE_MAX / HALF);
    const said = (value: string): string => {
      const tail = value.slice(from);
      return `"${from > 0 ? '…' : ''}${tail.length <= VALUE_MAX ? tail : `${tail.slice(0, VALUE_MAX - 1)}…`}"`;
    };
    return `${field} ${said(a)} → ${said(b)}`;
  };
  const mark: GuardMark = { remember, changed };
  Reflect.set(globalThis, MARK, mark);
};
