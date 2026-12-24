// A worker's turns, and its pane's one fold (the design, 2026-10-22, mixing the reference CLIs).
//
// **Looking around recedes, changes come forward.** A finished turn used to fold whole to `⎿ ✓ 30 calls ▸` (T18 row 3)
// — a pane of #1439 read twelve paragraphs and twelve counts, and nothing of what it did. Now every block shows, and
// only a run of reading, searching and listing folds, to one line: live it says what is happening in -ing words with
// its target under it (`⏺ Reading wheel.ts, searching for "owing" · 3s…` / `⎿ wheel.ts`); done it goes dim, past
// tense and no dot (`  Thought for 9s, read 6 files, searched for 4 patterns   14s ▸`) — the reference CLI's grouping
// (its `lg`, read in 2.1.308), the thoughts between absorbed. Edits, commands, tests and the worker's words stay lit.
//
// A turn is what the worker did up to and including the sentence it said about it. Turns no longer fold on the pane;
// the timeline overlay (`overlay.ts`) and its keys still read them as lines (`turnLines`).
import { build } from '../paint/lay.js';
import { bold, c, owned, p, type Cell, type Ink, type Row } from '../paint/model.js';
import { duration, shortClock, took } from '../paint/units.js';
import { plural } from '../../core/words.js';
import type { Seen } from './live-worker.js';
import { GLYPHS, result, RIGHT } from './parts.js';
import { isCall, waitedOn } from './worker-thinking.js';
import { lookedAt, type Looked } from '../doing-words.js';

/** One turn: the indices of its calls in the timeline, and whether it ended in a sentence. */
type Turn = { readonly from: number; readonly to: number };

/** The turns of a timeline: each ends on a note (the worker's own words, `verb === ''`), and whatever follows
 *  the last note is the turn in flight. A timeline that is all calls is one turn. */
export const turnsOf = (seen: readonly Seen[]): readonly Turn[] => {
  const turns: Turn[] = [];
  let from = 0;
  for (const [i, s] of seen.entries()) {
    if (s.verb !== '') continue;
    turns.push({ from, to: i + 1 });
    from = i + 1;
  }
  if (from < seen.length || turns.length === 0) turns.push({ from, to: seen.length });
  return turns;
};

/** One turn as a line: its number, `✓ 6 calls · 2 files · 14s` (`✕` where a call failed), the sentence that
 *  closed it, the files it touched. The pane's fold line and the timeline overlay (`overlay.ts`) both read
 *  this — one reading of what a turn was (R7). */
export type TurnLine = { readonly n: number; readonly summary: string; readonly said: string; readonly files: readonly string[]; readonly failed: boolean; /** How many calls it made: none, and the turn is the worker talking, which is not a fold (row 8). */ readonly calls: number };

const turnLine = (seen: readonly Seen[], t: Turn, n: number): TurnLine => {
  const inside = seen.slice(t.from, t.to);
  const calls = inside.filter(isCall);
  const files = [...new Set(inside.flatMap((s) => (s.edit === undefined ? [] : [s.edit.file])))];
  const failed = calls.some((s) => s.gave?.ok === false || (s.fact.kind === 'exit' && s.fact.code !== 0));
  const first = inside[0]?.at ?? 0;
  const last = Math.max(...inside.map((s) => s.gave?.at ?? s.at), first);
  // Flattened for the timeline overlay: the pane keeps the original wrapped prose rows (row 8).
  const said = (inside.findLast((s) => s.verb === '')?.subject ?? '').replace(/\s+/gu, ' ').trim();
  const parts = [plural(calls.length, 'call'), ...(files.length === 0 ? [] : [plural(files.length, 'file')]), duration(last - first)];
  return { n, summary: `${failed ? GLYPHS.cross : GLYPHS.check} ${parts.join(' · ')}`, said, files, failed, calls: calls.length };
};

/** Every turn of a timeline as a line. */
export const turnLines = (seen: readonly Seen[]): readonly TurnLine[] => turnsOf(seen).map((t, n) => turnLine(seen, t, n));

export type FoldInput = {
  readonly taskId: string;
  /** `ctrl+o` (`/details`): every run of looking open, as every call's lines are. */
  readonly details: boolean;
  /** The folds a press set, keyed `task:look:<first call>` here, beside the calls' own `task:call`. */
  readonly folds: Readonly<Record<string, boolean>>;
  readonly to?: number;
  /** The task still runs: the last run of looking is live while it does — more may come, as in the reference CLI. */
  readonly running: boolean;
};

/** A call that only looks — not one that gave back a picture or was refused, which are shown — is what a run of looking is made of. */
const looking = (s: Seen): Looked | null => (isCall(s) && s.edit === undefined && s.parent === undefined && s.pictured !== true && s.gave?.refused !== true ? lookedAt(s) : null);

/** One run: the indices of its first and past its last row, in step with the blocks. */
type Run = { readonly from: number; readonly to: number };

/** **The runs of looking**: a call that only looks starts one and every call that only looks carries it on; a thought
 *  inside it, or right before it, or right after its last call, is absorbed (the reference CLI absorbs thinking into a
 *  group without breaking it); anything else — the worker's words, an edit, a command, a check — ends it. */
const runsIn = (seen: readonly Seen[]): readonly Run[] => {
  const runs: Run[] = [];
  let from = -1;
  let thoughts = -1;
  for (const [i, s] of seen.entries()) {
    if (looking(s) !== null) {
      if (from < 0) from = thoughts >= 0 ? thoughts : i;
      thoughts = -1;
    } else if (s.thought !== undefined) {
      if (from < 0 && thoughts < 0) thoughts = i;
    } else {
      if (from >= 0) runs.push({ from, to: i });
      from = -1;
      thoughts = -1;
    }
  }
  if (from >= 0) runs.push({ from, to: seen.length });
  return runs;
};

/** What a run took in, its parts in the order a reader asks them: how long it thought, what it read, what it looked
 *  for, where it listed. One thing of a kind is named — `read wheel.ts`, `searched for "owing"` — more are counted. */
type Tally = { readonly thought: number; readonly reads: readonly string[]; readonly searched: readonly string[]; readonly listed: readonly string[] };

const tallyOf = (inside: readonly Seen[]): Tally => {
  const looks = inside.flatMap((s) => { const l = looking(s); return l === null ? [] : [l]; });
  return {
    thought: inside.reduce((ms, s) => ms + (s.thought ?? 0), 0),
    reads: [...new Set(looks.flatMap((l) => l.reads))],
    searched: looks.flatMap((l) => l.searched),
    listed: looks.flatMap((l) => l.listed),
  };
};

/** The words of one kind, live or done: the verb, then the thing named or the count bold — `read 6 files`. */
type Said = { readonly verb: string; readonly what: readonly Cell[] };

/** Each kind: its verbs live and done, how one thing of it is named, and what many are counted as. */
const KINDS = [
  { of: (t: Tally): readonly string[] => t.reads, live: 'reading', done: 'read', one: (f: string): string => f, many: (n: number): string => `file${n === 1 ? '' : 's'}` },
  { of: (t: Tally): readonly string[] => t.searched, live: 'searching for', done: 'searched for', one: (q: string): string => `"${q}"`, many: (n: number): string => `pattern${n === 1 ? '' : 's'}` },
  { of: (t: Tally): readonly string[] => t.listed, live: 'listing', done: 'listed', one: (d: string): string => (d === '.' ? 'the repo' : d), many: (n: number): string => (n === 1 ? 'directory' : 'directories') },
] as const;

/** One thing named, more counted with the count bold: `wheel.ts`, `"owing"`, `6 files`. */
const namedOrCounted = (things: readonly string[], k: (typeof KINDS)[number], ink: Ink): readonly Cell[] => {
  const [only] = things;
  return things.length === 1 && only !== undefined && only !== '' ? [c(ink, ` ${k.one(only)}`)] : [c(ink, ' '), bold(c(ink, String(things.length))), c(ink, ` ${k.many(things.length)}`)];
};

const kinds = (t: Tally, o: { readonly live: boolean; readonly ink: Ink }): readonly Said[] => [
  ...(t.thought === 0 ? [] : [{ verb: 'thought for', what: [c(o.ink, ' '), bold(c(o.ink, shortClock(t.thought)))] }]),
  ...KINDS.flatMap((k) => (k.of(t).length === 0 ? [] : [{ verb: o.live ? k.live : k.done, what: namedOrCounted(k.of(t), k, o.ink) }])),
];

/** `Thought for 9s, read 6 files, searched for 4 patterns`: the kinds joined by commas, the first word capitalised. */
const wordsOf = (t: Tally, o: { readonly live: boolean; readonly verbInk: Ink; readonly ink: Ink }): readonly Cell[] =>
  kinds(t, o).flatMap((k, i) => {
    const verb = i === 0 ? `${k.verb.charAt(0).toUpperCase()}${k.verb.slice(1)}` : k.verb;
    return [...(i === 0 ? [] : [c(o.ink, ', ')]), o.live ? bold(c(o.verbInk, verb)) : c(o.verbInk, verb), ...k.what];
  });

/** The latest thing a live run looked at, for the `⎿` under it: a file, a `"pattern"`, a place. */
const targetOf = (inside: readonly Seen[]): string => {
  const last = inside.findLast((s) => looking(s) !== null);
  const l = last === undefined ? null : looking(last);
  if (l === null) return '';
  const read = l.reads.at(-1);
  if (read !== undefined && read !== '') return read;
  const pattern = l.searched.at(-1);
  if (pattern !== undefined && pattern !== '') return `"${pattern}"`;
  return l.listed.at(-1) ?? '';
};

/** Where a run began and where its last answer landed. */
const spanOf = (inside: readonly Seen[]): { readonly from: number; readonly to: number } => {
  const from = inside[0]?.at ?? 0;
  return { from, to: Math.max(from, ...inside.map((s) => s.gave?.at ?? (s.thought === undefined ? s.at : s.at + s.thought))) };
};

/** **A live run**: the working hue's blinking dot, -ing words with their counts bold, the clock after two seconds and an
 *  ellipsis (`stream-pane.ts lit` ticks the clock and blinks the dot), and under it what it looked at last. */
const liveRows = (inside: readonly Seen[], o: { readonly id: string; readonly to: number }): readonly Row[] => {
  // **The clock and the blink are a call's that is still out.** A run stays live while its task may look again, and its
  // clock ran on through the wait after its last answer: `Reading package.json… · 2s`, then `776 ms` once it folded
  // (2026-11-27). Between its calls the dot stands still and no clock counts.
  const out = inside.some(waitedOn) ? { since: spanOf(inside).from, blink: true as const } : {};
  const hit = { kind: 'call' as const, id: o.id, open: false, next: true, ...out, inline: true as const };
  const head = owned(build('base').put('busy', GLYPHS.tool).put('plain', ' ').putAll(wordsOf(tallyOf(inside), { live: true, verbInk: 't1', ink: 't2' })).put('t3', '').put('t2', '…').row(), hit);
  const target = targetOf(inside);
  return target === '' ? [head] : [head, result([c('t3', target)], [], o.to)];
};

/** **A finished run recedes**: no dot — the two columns it stood in kept — every word dim and past, how long it took and
 *  the fold's glyph at the right edge; opened by a press or `ctrl+o`, the same line with `▾` over its calls. */
const doneRow = (inside: readonly Seen[], o: { readonly open: boolean; readonly id: string; readonly to: number }): Row => {
  const span = spanOf(inside);
  const cells = [p('  '), ...wordsOf(tallyOf(inside), { live: false, verbInk: 't3', ink: 't3' })];
  return owned(build('base').putAll(cells).endAt(o.to, 't3', `${took(span.to - span.from)} ${o.open ? GLYPHS.open : GLYPHS.fold}`).row(), { kind: 'call', id: o.id, open: o.open, next: !o.open });
};

/** One run as the pane draws it: live, done, or opened over its calls' own blocks. */
const runRows = (inside: readonly Seen[], blocks: readonly (readonly Row[])[], o: FoldInput & { readonly to: number; readonly live: boolean }): readonly Row[] => {
  const id = `look:${inside.find(isCall)?.id ?? String(inside[0]?.at ?? 0)}`;
  const open = o.folds[`${o.taskId}:${id}`] ?? o.details;
  if (o.live && !open) return liveRows(inside, { id, to: o.to });
  return open ? [doneRow(inside, { open, id, to: o.to }), ...blocks.flat()] : [doneRow(inside, { open, id, to: o.to })];
};

/** **The pane's blocks**: every block as it is, each run of looking folded to its line — live at the end of a running
 *  task, done anywhere else — or, opened, its line over its calls. `blocks` is one block per row of `seen`. */
export const foldLooks = (seen: readonly Seen[], blocks: readonly (readonly Row[])[], i: FoldInput): readonly (readonly Row[])[] => {
  const runs = runsIn(seen);
  if (runs.length === 0) return blocks;
  const to = i.to ?? RIGHT;
  const out: (readonly Row[])[] = [];
  let at = 0;
  for (const run of runs) {
    out.push(...blocks.slice(at, run.from));
    const inside = seen.slice(run.from, run.to);
    out.push(runRows(inside, blocks.slice(run.from, run.to), { ...i, to, live: i.running && run.to === seen.length }));
    at = run.to;
  }
  return [...out, ...blocks.slice(at)];
};
