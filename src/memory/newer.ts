// **A value that changed is said as changed** (task row 76; after Oracle Agent Memory, which keeps both sides of an
// update and links them, so a reader is never handed two answers as if they were one). The curator keeps two facts that
// differ by a number or a name (`near.ts`: losing a fact is worse than keeping a near-duplicate), so "the dev server runs
// on port 3000" and "…port 4000", "…packages with pnpm" and "…with bun", "auth tokens are kept in redis" and "…no
// longer kept in redis" all rode the brief side by side, and nothing said which came later (proven on dev, 2026-10-06).
//
// Which one holds is a reading only someone looking at the repo can make — "the api service uses postgres" and "the web
// service uses postgres" are two services, not one that changed — so nothing is hidden here. The older line is told
// what is the case: a newer line says the same with these words in place of those. Two lines pair when their words are
// one sentence bar a short stretch: the same opening and the same ending, at least three words of them, and at most
// two words different on each side. Both are found by their first two or last two words, never by every pair.
//
// **Never a scan against a scan** (task row 114): a scan says each fact once and the next scan replaces it (`kinds.ts`),
// so "repo: phone-live-repo" and "README: phone-live-repo", written by one scan a millisecond apart, are two facts — the
// one note the owner's store put on a card, and a wrong one (2026-10-09).
import type { Memory } from './store-memories.js';

/** At most this many words differ on either side. */
const MAX_DIFFERING = 2;
/** At least this many words are the same, around what differs. */
const MIN_SHARED = 3;
/** The words a line is bucketed by, at its start and at its end. */
const EDGE = 2;

/** What the older of two lines is told: the newer one's id, and the words each says where they differ. */
export type Newer = { readonly id: number; readonly mine: string; readonly theirs: string };

const wordsOf = (text: string): readonly string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

type Line = { readonly m: Memory; readonly words: readonly string[]; readonly typed: readonly string[] };

const typedWords = (text: string): readonly string[] => text.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** How many words two lines share at the start, and then at the end without reaching back over the start. */
const sharedEdges = (a: readonly string[], b: readonly string[]): { readonly head: number; readonly tail: number } => {
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return { head, tail };
};

/** The words where `newer` and `older` differ, when they are one sentence bar a short stretch; null when they are not. */
const differing = (older: Line, newer: Line): Omit<Newer, 'id'> | null => {
  const { head, tail } = sharedEdges(older.words, newer.words);
  const mine = older.typed.slice(head, older.words.length - tail);
  const theirs = newer.typed.slice(head, newer.words.length - tail);
  const most = Math.max(mine.length, theirs.length);
  if (most === 0 || most > MAX_DIFFERING || head + tail < MIN_SHARED) return null;
  return { mine: mine.join(' '), theirs: theirs.join(' ') };
};

/** The two keys a line is found by: its first two words and its last two. A pair shares one of them, since three
 *  shared words around at most two different ones leave two in a row at one end. */
const keysOf = (l: Line): readonly string[] => [`^${l.words.slice(0, EDGE).join(' ')}`, `$${l.words.slice(-EDGE).join(' ')}`];

const later = (a: Memory, b: Memory): boolean => a.at > b.at || (a.at === b.at && a.id > b.id);

const bothScans = (a: Memory, b: Memory): boolean => a.provenance === 'scan' && b.provenance === 'scan';

type Found = Map<number, Newer & { readonly by: Memory }>;

/** Within one bucket: each line against every later one, the newest that says it otherwise kept. */
const pairIn = (group: readonly Line[], found: Found): void => {
  for (const older of group)
    for (const newer of group) {
      const said = later(newer.m, older.m) && !bothScans(older.m, newer.m) ? differing(older, newer) : null;
      const had = found.get(older.m.id);
      if (said !== null && (had === undefined || later(newer.m, had.by))) found.set(older.m.id, { id: newer.m.id, ...said, by: newer.m });
    }
};

/** **Each older line that a later one of the same kind says otherwise, with what the newest such line says.** */
export const newerOf = (rows: readonly Memory[]): ReadonlyMap<number, Newer> => {
  const lines = rows.map((m): Line => ({ m, words: wordsOf(m.text), typed: typedWords(m.text) })).filter((l) => l.words.length === l.typed.length);
  const buckets = new Map<string, Line[]>();
  for (const l of lines)
    for (const k of keysOf(l)) {
      const key = `${l.m.kind}${k}`;
      const group = buckets.get(key);
      if (group === undefined) buckets.set(key, [l]);
      else group.push(l);
    }
  const found: Found = new Map();
  for (const group of buckets.values()) pairIn(group, found);
  return new Map([...found].map(([id, n]) => [id, { id: n.id, mine: n.mine, theirs: n.theirs }]));
};

const quoted = (words: string): string => `“${words}”`;

/** What the older line carries, said as a sentence (task row 114: `a newer line: “every” for “this”` read as a diff
 *  note, not as something said): `m4 is newer and says “bun” instead of “pnpm”` — or, where a reader has no ids,
 *  `a newer line says …`. `cite` says the newer row's id as its reader names rows: `/memory`'s `m4`, a brief's `#4`. */
export const newerNote = (n: Newer, say: { readonly cite: ((id: number) => string) | null }): string => {
  const who = say.cite === null ? 'a newer line' : `${say.cite(n.id)} is newer and`;
  if (n.mine === '') return `${who} adds ${quoted(n.theirs)}`;
  if (n.theirs === '') return `${who} drops ${quoted(n.mine)}`;
  return `${who} says ${quoted(n.theirs)} instead of ${quoted(n.mine)}`;
};
