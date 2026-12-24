// Brief assembly under token caps (R14, §6 DSA): greedy knapsack by priority, per segment then overall.
// Rules are never truncated mid-item: an item is in or out, and the highest priority goes first.
import { hashOf } from './prefix.js';
import { approxTokens } from './tokens.js';

export type Item = { readonly text: string; readonly priority: number };

/** `stable`: these bytes are the same for every task of one repo — the rules a worker is held to, the project
 *  card. They are written **first**, so a provider's prompt cache has a prefix to hit on the second task of a
 *  repo instead of a brief that begins with a line no two tasks share (M17 E6). Everything else follows. */
export type SegmentSpec = { readonly name: string; readonly cap: number; readonly items: readonly Item[]; readonly stable?: boolean };

export type Assembled = {
  readonly text: string;
  readonly tokens: number;
  /** The hash of the stable prefix — the bytes in front of the task. Two briefs with the same key begin with
   *  the same bytes, which is the only thing a prompt cache keys on; a key that changed between two tasks of
   *  one repo is the answer to "why did the cache stop hitting" (`core/prefix.ts` asks it of the front). */
  readonly cacheKey: string;
  /** How much of this brief is that prefix. The share is the ceiling on any hit rate the brief can produce. */
  readonly prefixTokens: number;
  readonly included: Readonly<Record<string, number>>;
  /** *Which* items did not fit, per segment. This replaced a bare count: a number made a rule that was dropped
   *  indistinguishable from one that was obeyed (A3), and the count had no reader in the first place — keeping
   *  it beside the names would have been the same dead wire, twice (R20 review). `.length` is the count. */
  readonly droppedItems: Readonly<Record<string, readonly string[]>>;
};

type Chosen = { readonly name: string; readonly items: Item[]; readonly lost: string[]; readonly stable: boolean };

const byPriority = (a: Item, b: Item): number => b.priority - a.priority;

/** Fill one segment: take items in priority order while they fit its cap. */
const fill = (spec: SegmentSpec): Chosen => {
  const items: Item[] = [];
  const lost: string[] = [];
  let used = 0;
  for (const item of [...spec.items].sort(byPriority)) {
    const size = approxTokens(item.text);
    if (used + size <= spec.cap) {
      items.push(item);
      used += size;
    } else lost.push(item.text);
  }
  return { name: spec.name, items, lost, stable: spec.stable ?? false };
};

const render = (chosen: readonly Chosen[]): string =>
  chosen
    .filter((c) => c.items.length > 0)
    .map((c) => `## ${c.name}\n${c.items.map((i) => i.text).join('\n')}`)
    .join('\n\n');

/** The segments the knapsack may not eat. The task is obvious. The **spec** (M17 E1) is not: the verifier runs
 *  every acceptance check the spec carries whether or not the worker was shown the line, so an acceptance line
 *  dropped here is a worker rejected for a requirement it never read — the exact failure the spec exists to end,
 *  committed by the assembler itself. **`rules`** is the sandbox sentence and the pointer to the rules file; it
 *  lived inside `task` until M17 E6 moved it in front, and it was never droppable there either. **The owner's word**
 *  (S97) is what they said to the task after its brief, and it wins over the brief's literal words: dropped, a worker
 *  undoes what the owner decided to match the line they overrode. All four are capped at source instead; what gives
 *  way is the context. */
export const OWNERS_SEGMENT = "owner's word";
/** **What a reviewer is to do** beside the spec (`spec.ts REVIEW_HEAD`): the diff or its range, the touched files, the
 *  asks and the answer's shape. Dropped, a reviewer judges a diff it was never shown. Capped at source, as the four
 *  above are: `REVIEW.oneCallChars` and `REVIEW.oneCallFileChars` bound the diff and the files. */
export const REVIEW_SEGMENT = 'review';
/** **Whose words the task's done-when and limits are**, where the person did not write them. One line, kept as the task is:
 *  dropped, a worker holds to a model's limits as if the person had set them. */
export const WRITER_SEGMENT = 'written by';
const PROTECTED: ReadonlySet<string> = new Set(['rules', 'task', 'spec', OWNERS_SEGMENT, REVIEW_SEGMENT, WRITER_SEGMENT]);

/** Drop the globally lowest-priority item until the whole brief fits; the task and the spec are never dropped,
 *  and among equals the later segment loses first. "Fits" is measured on what `render` writes, headings and
 *  line breaks included: a sum of the items alone let a full brief out at 8001 against its 8000 cap. */
const shrink = (chosen: readonly Chosen[], cap: number): void => {
  while (approxTokens(render(chosen)) > cap) {
    const victim = chosen
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => !PROTECTED.has(c.name) && c.items.length > 0)
      .sort((a, b) => (a.c.items.at(-1)?.priority ?? 0) - (b.c.items.at(-1)?.priority ?? 0) || b.index - a.index)[0];
    if (!victim) return;
    const gone = victim.c.items.pop();
    if (gone !== undefined) victim.c.lost.push(gone.text);
  }
};

/** Cache-key order (M17 E6): every stable segment first, in the order the caller gave them, then everything
 *  else in the order the caller gave *them*. Done here rather than asked of every caller, because a prefix is
 *  only a prefix if nothing can slip in front of it — one owner (R7), and a new segment cannot get the order
 *  wrong by being declared in the wrong place. */
const inCacheKeyOrder = (chosen: readonly Chosen[]): readonly Chosen[] => [...chosen.filter((c) => c.stable), ...chosen.filter((c) => !c.stable)];

export const assembleBrief = (segments: readonly SegmentSpec[], totalCap: number): Assembled => {
  const chosen = inCacheKeyOrder(segments.map(fill));
  shrink(chosen, totalCap);
  const text = render(chosen);
  // The prefix is what `render` actually wrote for the stable segments — a segment the knapsack emptied is not
  // in the text and must not be in the key, or two briefs whose cards differed by one dropped line would claim
  // the same prefix and the "why did the cache miss" answer would be a lie.
  const prefix = render(chosen.filter((c) => c.stable));
  return {
    text,
    tokens: approxTokens(text),
    cacheKey: hashOf(prefix),
    prefixTokens: approxTokens(prefix),
    included: Object.fromEntries(chosen.map((c) => [c.name, c.items.length])),
    droppedItems: Object.fromEntries(chosen.map((c) => [c.name, c.lost])),
  };
};
