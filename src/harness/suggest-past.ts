// What you typed before, read back for the guess at your next line (task row 96): every line of yours, and the answer
// each one followed — from this folder's own turn rows, the ones the front's recap reads (`front-session.ts resumed`).
// Pure: rows in, the past out, folded one row at a time, so a boot's read and the live bus grow it the same way.
//
// **Your own words beat a model's taste.** The replay of the owner's 3,042 real lines (2026-10-08) found that 82% of
// them were typed once only, and a bare "go ahead" followed even a yes/no question 12% of the time: what a person
// types next is theirs, so the guess is shown what they typed in like spots and how often they answer in a word.
import type { Stamped } from '../core/events.js';

/** An answer, and the line you typed after it. */
export type Spot = { readonly said: string; readonly next: string };

export type Past = {
  /** Your lines, oldest first. */
  readonly lines: readonly string[];
  readonly spots: readonly Spot[];
  /** The newest finished answer nothing of yours has followed yet — what the next line of yours will be paired with. */
  readonly said: string;
  /** The answer being written now: its turn and its words so far. */
  readonly open: { readonly turnId: string; readonly text: string } | null;
};

export const NO_PAST: Past = { lines: [], spots: [], said: '', open: null };

/** The rows a past is folded from, and how many of the newest are read at boot: a turn is three once packed. */
export const PAST_ROWS: readonly string[] = ['turn.started', 'turn.delta', 'turn.done'];
export const PAST_READ = 6000;
/** How many of each are kept: enough for the phrases you use, bounded so a long life costs the same as a week. */
const KEPT = 2000;

/** The turns that are a line you typed. */
const YOURS: ReadonlySet<string> = new Set(['chat', 'command', 'task', 'memory']);
/** The turns whose words are an answer on your screen: the model's to your line, and its report of the daemon's news. */
const ANSWERED: ReadonlySet<string> = new Set(['chat', 'event']);

const kept = <T>(all: readonly T[], one: T): readonly T[] => [...all.slice(-(KEPT - 1)), one];

const started = (p: Past, e: Extract<Stamped, { type: 'turn.started' }>): Past => {
  const open = ANSWERED.has(e.kind) ? { turnId: e.turnId, text: '' } : null;
  if (!YOURS.has(e.kind)) return { ...p, open };
  const spots = p.said === '' ? p.spots : kept(p.spots, { said: p.said, next: e.input });
  return { lines: kept(p.lines, e.input), spots, said: '', open };
};

/** One row onto the past: a line of yours pairs with the answer before it; words grow the answer being written; its
 *  end makes it the one the next line is paired with. Rows of other turns leave it as it is. */
export const foldPast = (p: Past, e: Stamped): Past => {
  if (e.type === 'turn.started') return started(p, e);
  if ((e.type !== 'turn.delta' && e.type !== 'turn.done') || p.open?.turnId !== e.turnId) return p;
  if (e.type === 'turn.delta') return { ...p, open: { turnId: e.turnId, text: `${p.open.text}${e.text}` } };
  return { ...p, said: p.open.text, open: null };
};

const TOKEN = /[\p{L}\p{N}#/._-]{2,}/gu;
const tokensOf = (text: string): readonly string[] => text.toLowerCase().match(TOKEN) ?? [];
/** How much of an answer two spots are compared on: its end, which is what the next line answers. */
const TAIL = 600;
const tailOf = (text: string): string => text.slice(-TAIL);

type Weights = ReadonlyMap<string, number>;

const weightsOf = (text: string, rare: (w: string) => number): Weights => {
  const counts = new Map<string, number>();
  for (const w of tokensOf(tailOf(text))) counts.set(w, (counts.get(w) ?? 0) + 1);
  return new Map([...counts].map(([w, n]) => [w, (1 + Math.log(n)) * rare(w)]));
};

const cosine = (a: Weights, b: Weights): number => {
  let dot = 0;
  for (const [w, v] of a) dot += v * (b.get(w) ?? 0);
  const norm = (x: Weights): number => Math.sqrt([...x.values()].reduce((s, v) => s + v * v, 0));
  const both = norm(a) * norm(b);
  return both === 0 ? 0 : dot / both;
};

/** Below this an earlier spot shares only common words with this one: not a like spot. */
const LIKE = 0.1;

/** **The spots most like this one** (tf-idf over the answers' ends): what you typed after answers like it, the closest
 *  first. Measured as the owner's best guess when given beside the rule (v2x, 2026-10-08). */
export const likeSpots = (spots: readonly Spot[], said: string, n: number): readonly Spot[] => {
  const seen = new Map<string, number>();
  for (const s of spots) for (const w of new Set(tokensOf(tailOf(s.said)))) seen.set(w, (seen.get(w) ?? 0) + 1);
  // Smoothed, so a word in every spot still counts for something: with one spot to compare, plain idf is zero.
  const rare = (w: string): number => 1 + Math.log((spots.length + 1) / (1 + (seen.get(w) ?? 0)));
  const here = weightsOf(said, rare);
  return spots
    .map((s) => ({ s, score: cosine(here, weightsOf(s.said, rare)) }))
    .filter((x) => x.score > LIKE)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.s);
};

/** A line as two lines are compared: case, punctuation and spacing gone. */
export const plain = (line: string): string => line.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/gu, ' ').trim();

/** Up to this many words, a line is a short one: what a phrase you use is made of. */
const SHORT_WORDS = 8;
/** A phrase you have typed at least this often is one of yours. */
const OFTEN = 2;

/** Your short lines, most used first, with how often: the words your guess is to be in. */
export const phrasesOf = (lines: readonly string[], n: number): readonly { readonly line: string; readonly times: number }[] => {
  const counts = new Map<string, { line: string; times: number }>();
  for (const line of lines) {
    const key = plain(line);
    if (key === '' || key.split(' ').length > SHORT_WORDS) continue;
    const had = counts.get(key);
    counts.set(key, { line: had?.line ?? line.trim(), times: (had?.times ?? 0) + 1 });
  }
  return [...counts.values()].filter((p) => p.times >= OFTEN).sort((a, b) => b.times - a.times).slice(0, n);
};

/** A word answer: three words or fewer. How often you answer in one is the guess's own measure of how rarely a bare
 *  "yes" is yours (the owner's: 7% of 3,042 lines). */
const WORD_ANSWER = 3;
export const shortShare = (lines: readonly string[]): number =>
  lines.length === 0 ? 0 : lines.filter((l) => plain(l).split(' ').length <= WORD_ANSWER).length / lines.length;
