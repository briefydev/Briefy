// **What held a loop** (the owner, 2026-10-23: "find root cause"). A hold line named the work in flight around it
// (S157, `core/drift.ts ranSince`), never the code that held it: the daemon's 42 s hold at 12:40 that day said
// "rpc transcript.tail, rpc board.list, rpc status", and any of them, or none, could have been the one. The engine's
// own sampler walks the loop's stack about once a millisecond while script runs — a synchronous wait included, since
// a sleep, a spawn or a lock leaves its call on the stack — and takes nothing while the loop is idle (measured: no
// cost a timing could see, 0.2 ms a read). Read on every tick of a loop watch, the stacks since the tick before are
// the hold's when there was one, and its commonest are what the line names: `sleepSync ← memory/store.ts:313 84%`.
// None at all is a hold no script ran in: the process was not given the CPU.
import { samplingProfilerStackTraces, startSamplingProfiler } from 'bun:jsc';

type Frame = ReturnType<typeof samplingProfilerStackTraces>['traces'][number]['frames'][number];

/** **One stack every 10 ms**, in the engine's microseconds: at its own 1 ms, reading the stacks cost 8.7% of a busy
 *  client's CPU (1,500 keys back to back, 2026-10-23); a hold past the 100 ms ceiling still leaves ten. The engine
 *  reads it as it starts, so each launch sets it (`bin/briefy.js launched`, `runtime.ts spawnDaemon`). */
export const SAMPLE_INTERVAL: Readonly<Record<string, string>> = { BUN_JSC_sampleInterval: '10000' };

/** How many stacks a line names: the hold's own few; past them the rest are noise. */
const NAMED = 3;
/** The line the sampler gives a frame it has none for (2^32 − 1). */
const NO_LINE = 0xffff_ffff;
const SRC = '/src/';
const PERCENT = 100;
/** What a hold names when no script ran in it. */
export const NO_SCRIPT = 'no script ran';

export type HeldBy = {
  /** On every tick of the watch, before its drift is read: the stacks since the tick before become the ones `named` reads. */
  readonly tick: () => void;
  /** The commonest of the last tick's stacks, each with its share of them, commonest first. */
  readonly named: () => readonly string[];
};

const ours = (f: Frame): boolean => typeof f.sourceURL === 'string' && f.sourceURL.includes(SRC) && !f.sourceURL.includes('/node_modules/');
const placeOf = (f: Frame): string => {
  const url = f.sourceURL ?? '';
  const file = url.slice(url.lastIndexOf(SRC) + SRC.length);
  return f.line === NO_LINE ? file : `${file}:${String(f.line)}`;
};
const nameOf = (f: Frame): string => (f.name === '' ? '(anonymous)' : f.name);

/** Briefy's own pass-throughs: every store read goes through the one wrapper, every guarded call through `attempt`, so a
 *  frame there says nothing of whose read it was — the live line read `get ← (anonymous) memory/db.ts:49 94%` for a
 *  313 ms hold (2026-10-23). The frame past them is named. */
const PLUMBING: readonly string[] = ['memory/db.ts', 'core/result.ts'];
const plumbing = (f: Frame): boolean => PLUMBING.some((file) => placeOf(f).startsWith(file));

/** One stack as a line names it: the frame on top, and where in Briefy's own code it was called from. */
const stackWord = (frames: readonly Frame[]): string => {
  const top = frames[0];
  if (top === undefined) return '(no frames)';
  if (ours(top) && !plumbing(top)) return `${nameOf(top)} ${placeOf(top)}`;
  const from = frames.find((f) => ours(f) && !plumbing(f)) ?? frames.find(ours);
  return from === undefined ? nameOf(top) : `${nameOf(top)} ← ${nameOf(from)} ${placeOf(from)}`;
};

/** The commonest stacks among some, each with its share of them: what a line says held the loop. */
export const commonest = (stacks: readonly (readonly Frame[])[], most: number = NAMED): readonly string[] => {
  const counts = new Map<string, number>();
  for (const frames of stacks) {
    const word = stackWord(frames);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  // A stack under one in a hundred is noise beside the one that held the loop: it is left out, the commonest never.
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, most)
    .map(([word, n]) => [word, Math.round((PERCENT * n) / stacks.length)] as const)
    .filter(([, share], i) => i === 0 || share > 0)
    .map(([word, share]) => `${word} ${String(share)}%`);
};

/** The words a line says for what held it. */
export const heldWords = (named: readonly string[]): string => (named.length === 0 ? NO_SCRIPT : named.join(', '));

let sampler: HeldBy | null = null;
/** The process's one sampler, started on first use: a process has one loop, and one watch reads it. */
export const heldBy = (): HeldBy => {
  if (sampler !== null) return sampler;
  startSamplingProfiler();
  let last: readonly (readonly Frame[])[] = [];
  sampler = {
    tick: () => {
      last = samplingProfilerStackTraces().traces.map((t) => t.frames);
    },
    named: () => commonest(last),
  };
  return sampler;
};
