// A page's tree on the daemon's side (T4): the snapshot the mirror answered, kept per tab with the route it was
// taken under, so that a ref is resolved only while it is good — the page has not moved since — and answered
// `stale` after, never guessed at (D8: a click on a ref from before the route is the loop every driver has). The
// diff between two snapshots is the change and nothing else — `+` a line that appeared, `-` one that went, `~`
// one whose ref stayed and whose words or state moved — which is what a planner reads after a step (T5), and the
// fingerprint is the tree with its refs and boxes struck out: the same page in the same state has the same one
// whatever it was numbered (D8's never-repeat set, D15's invalidation). A frame's refs (T38, `f3.e7`) go stale
// with that frame's own `route`, not the page's: a widget that reloads itself stales its rows and no other.
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../core/result.js';
import { frameOf, REF_IN_LINE } from '../browser/frames.js';
import type { Answer, Ref } from '../browser/protocol.js';

export type Snapshot = Extract<Answer, { of: 'snapshot' }>;

/** A snapshot as the daemon keeps it: whose tab, under which route — the count of `route` facts seen on that tab
 *  when it was taken, `routes` the same by frame (T38) — its fingerprint, the key of D8's never-repeat set, and
 *  `payment`, the page's own fact that it or a frame holds a payment field or a frame could not be read
 *  (`protocol.ts`): what a press no element can be named for is read by (`gate.ts paysOf`). */
type Kept = { readonly tabId: number; readonly route: number; readonly routes: Readonly<Record<string, number>>; readonly refs: readonly Ref[]; readonly lines: readonly string[]; readonly fingerprint: string; readonly payment?: true };

type Stale = { readonly code: 'stale' | 'unknown'; readonly ref: string };

const REF = REF_IN_LINE;
const FINGERPRINT_CHARS = 16;
const TOP = 0;

export const linesOf = (text: string): readonly string[] => text.split('\n').filter((l) => l !== '');

type Indexed = { readonly byRef: ReadonlyMap<string, string>; readonly plain: ReadonlyMap<string, number> };

const indexed = (lines: readonly string[]): Indexed => {
  const byRef = new Map<string, string>();
  const plain = new Map<string, number>();
  for (const line of lines) {
    const ref = REF.exec(line)?.[1];
    if (ref === undefined) plain.set(line, (plain.get(line) ?? 0) + 1);
    else byRef.set(ref, line);
  }
  return { byRef, plain };
};

const times = (n: number, line: string): string[] => Array.from({ length: Math.max(0, n) }, () => line);

/** What changed between two trees, as lines: `~` a ref whose line moved, `-` a line gone, `+` a line new — the
 *  ones with refs by ref, the rest by their words. Nothing for a line that is the same. */
export const diffTrees = (before: readonly string[], after: readonly string[]): readonly string[] => {
  const a = indexed(before);
  const b = indexed(after);
  const changed = [...b.byRef].flatMap(([ref, line]) => (a.byRef.has(ref) ? (a.byRef.get(ref) === line ? [] : [`~ ${line}`]) : [`+ ${line}`]));
  const gone = [...a.byRef].flatMap(([ref, line]) => (b.byRef.has(ref) ? [] : [`- ${line}`]));
  const plainGone = [...a.plain].flatMap(([line, n]) => times(n - (b.plain.get(line) ?? 0), `- ${line}`));
  const plainNew = [...b.plain].flatMap(([line, n]) => times(n - (a.plain.get(line) ?? 0), `+ ${line}`));
  return [...changed, ...plainNew, ...gone, ...plainGone];
};

/** The tree without what numbering and layout put there: the same page in the same state fingerprints the same. Its
 *  plain rows are left out: a clock or a price that ticks is no other state. */
export const fingerprint = (lines: readonly string[], refs: readonly Ref[] = []): string => {
  const plain = new Set(refs.filter((r) => r.plain === true).map((r) => r.ref));
  return createHash('sha256').update(lines.filter((l) => !plain.has(REF.exec(l)?.[1] ?? '')).map((l) => l.replace(REF, '')).join('\n')).digest('hex').slice(0, FINGERPRINT_CHARS);
};

export type Trees = {
  /** A `route` fact on a tab — in its top document, or in one frame of it (T38): every ref of that document
   *  taken before it is stale from here. */
  readonly routed: (tabId: number, frame?: number) => void;
  /** A snapshot taken on a tab: kept, and the diff from the one before it (every line, on the first). */
  readonly took: (tabId: number, s: Snapshot) => { readonly kept: Kept; readonly diff: readonly string[] };
  /** A ref, as the page has it now — or `stale` (the page moved since), or `unknown` (no snapshot lists it). */
  readonly resolve: (tabId: number, ref: string) => Result<Ref, Stale>;
  /** The same screen with names the eye gave it (T6): the refs and lines replaced, the route and the diff
   *  untouched — nothing happened on the page, we only know more about what is on it. */
  readonly named: (tabId: number, refs: readonly Ref[], lines: readonly string[]) => Kept;
  readonly last: (tabId: number) => Kept | null;
};

export const createTrees = (): Trees => {
  /** Route counts by tab and frame: `12:0` the tab's top document, `12:3` its frame 3. */
  const routes = new Map<string, number>();
  const kept = new Map<number, Kept>();
  const key = (tabId: number, frame: number): string => `${String(tabId)}:${String(frame)}`;
  const routeOf = (tabId: number, frame: number): number => routes.get(key(tabId, frame)) ?? 0;
  /** The tab's route counts now, frame by frame: what a snapshot is kept under. */
  const routesOf = (tabId: number): Record<string, number> => Object.fromEntries([...routes].filter(([k]) => k.startsWith(`${String(tabId)}:`)).map(([k, n]) => [k.slice(k.indexOf(':') + 1), n]));
  return {
    routed: (tabId, frame = TOP) => {
      routes.set(key(tabId, frame), routeOf(tabId, frame) + 1);
    },
    took: (tabId, s) => {
      const before = kept.get(tabId);
      // What the page looks like leads the lines (`content-tree.ts page`): read with the rest, diffed with the rest, and in
      // the fingerprint — a theme toggled or a sidebar collapsed is a screen that changed, never "stuck" (proof run 13).
      const lines = [...(s.page === undefined || s.page === '' ? [] : [s.page]), ...linesOf(s.text)];
      const now: Kept = { tabId, route: routeOf(tabId, TOP), routes: routesOf(tabId), refs: s.refs, lines, fingerprint: fingerprint(lines, s.refs), ...(s.payment === true ? { payment: true } : {}) };
      kept.set(tabId, now);
      return { kept: now, diff: diffTrees(before?.lines ?? [], now.lines) };
    },
    resolve: (tabId, ref) => {
      const k = kept.get(tabId);
      const found = k?.refs.find((r) => r.ref === ref);
      if (k === undefined || found === undefined) return err({ code: 'unknown', ref });
      const frame = frameOf(ref);
      return (k.routes[String(frame)] ?? 0) === routeOf(tabId, frame) ? ok(found) : err({ code: 'stale', ref });
    },
    named: (tabId, refs, lines) => {
      const before = kept.get(tabId);
      const now: Kept = { tabId, route: before?.route ?? routeOf(tabId, TOP), routes: before?.routes ?? routesOf(tabId), refs, lines, fingerprint: fingerprint(lines, refs), ...(before?.payment === true ? { payment: true } : {}) };
      kept.set(tabId, now);
      return now;
    },
    last: (tabId) => kept.get(tabId) ?? null,
  };
};
