// ~4 chars per token is the usual English estimate; provider usage counters are the only proof (R23).
export const CHARS_PER_TOKEN = 4;

export const approxTokens = (text: string): number => Math.round(text.length / CHARS_PER_TOKEN);

/** Of `lines`, oldest first, the newest that fit in `room` tokens, each whole; the first that does not fit is cut to
 *  what is left, and every older one goes. */
export const fitted = (lines: readonly string[], room: number): string[] => {
  const kept: string[] = [];
  let left = room;
  for (const line of [...lines].reverse()) {
    const cost = approxTokens(line);
    if (cost > left) {
      if (left > 0) kept.unshift(`${line.slice(0, left * CHARS_PER_TOKEN)}…`);
      break;
    }
    kept.unshift(line);
    left -= cost;
  }
  return kept;
};

/** Porter-lite: enough stemming that "tests", "testing" and "test" agree; FTS5's porter tokenizer does the same on disk. */
const MIN_STEM = 4;
const SUFFIXES: readonly (readonly [RegExp, string])[] = [
  [/ies$/u, 'y'],
  [/(ss|x|ch|sh)es$/u, '$1'],
  [/ing$/u, ''],
  [/ed$/u, ''],
  [/s$/u, ''],
];

export const stem = (word: string): string => {
  const w = word.toLowerCase();
  if (w.length <= MIN_STEM) return w;
  for (const [re, to] of SUFFIXES) if (re.test(w)) return w.replace(re, to);
  return w;
};

const SWAP = 2;

/** How many characters two strings agree on from the start. `withinOneEdit` asks it of two words; E79 asks it of
 *  two briefs, because a prompt cache keys on exactly this and nothing else — one differing byte early and
 *  everything after it is cold, however similar the rest looks (M17 E6). */
export const commonPrefix = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
};

/** Same length: one substitution, or one adjacent swap. */
const sameLengthEdit = (a: string, b: string, i: number): boolean => {
  if (a.slice(i + 1) === b.slice(i + 1)) return true;
  const swapped = a.slice(0, i) + (b[i] ?? '') + (a[i] ?? '') + a.slice(i + SWAP);
  return swapped === b;
};

/** Damerau–Levenshtein distance ≤ 1: one typo (missing, extra, wrong, or swapped letter). Enough for "tets" → "test". */
export const withinOneEdit = (a: string, b: string): boolean => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const i = commonPrefix(a, b);
  if (a.length === b.length) return sameLengthEdit(a, b, i);
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(0, i) + long.slice(i + 1) === short;
};

/** Words that would match any fact; the FTS5 porter tokenizer stems the rest on both sides. */
const MIN_WORD_CHARS = 4;
const STOPWORDS: ReadonlySet<string> = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'our', 'its', 'per', 'via', 'not', 'when', 'each', 'new', 'all', 'one', 'can', 'use', 'add', 'make', 'get', 'see', 'then', 'them', 'they', 'have', 'will', 'want', 'please', 'should', 'would', 'about', 'what', 'which', 'does', 'there', 'here']);

/** The words of a line worth searching memory with: distinct, lowercase, no stopwords, no short tokens. */
export const contentWords = (text: string): string[] => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= MIN_WORD_CHARS && !STOPWORDS.has(w)))];

/** A word as the index's tokenizer folds its ending: `saved` is `save` and `planned` is `plan`, as Porter reads them. A
 *  longer derivation (`migrate`, `migration`) is the index's alone. */
const folded = (word: string): string => stem(word).replace(/([^aeiouylsz])\1$/u, '$1').replace(/e$/u, '');

/** How many of these words the text holds too, whatever their ending: the index that found the text matched by stem. */
export const sharedWords = (words: readonly string[], text: string): number => {
  const theirs = new Set(contentWords(text).map(folded));
  return words.filter((w) => theirs.has(folded(w))).length;
};
