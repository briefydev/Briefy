// **How often a route finishes work of a given length** (plan S5: reliability falls steeply with task length — record
// outcome by elapsed-time bucket per route, and report reliability at a stated threshold, not as an average). Read from
// the rows the harness wrote: a task that ended done or merged is a success, one that failed or was blocked is not,
// and one still open is not counted. Elapsed is filed to its last change, so time queued is inside it.
import type { TaskRow } from '../memory/store.js';

const MINUTE = 60_000;
/** The upper edge of each length band, in minutes; the last band is open. */
const SHORT = 15;
const HOUR = 60;
const LONG = 240;
const EDGES: readonly number[] = [SHORT, HOUR, LONG];
const LABELS: readonly string[] = ['<15m', '15m-1h', '1-4h', '>=4h'];
/** The stated threshold: a band holds when this share of its ended tasks finished. */
const TARGET = 0.8;
/** Fewer ended tasks than this in a band say nothing either way. */
export const MIN_SAMPLE = 5;
const PERCENT = 100;

const SUCCESS: ReadonlySet<string> = new Set(['done', 'merged']);
const FAILURE: ReadonlySet<string> = new Set(['failed', 'blocked']);

type Band = { readonly label: string; readonly ended: number; readonly finished: number };
export type RouteSizes = { readonly route: string; readonly bands: readonly Band[]; /** The longest band, from the shortest up, in which every band so far holds the target on enough tasks; null for none. */ readonly holdsTo: string | null };

const bandOf = (ms: number): number => {
  const i = EDGES.findIndex((edge) => ms < edge * MINUTE);
  return i === -1 ? EDGES.length : i;
};

const holds = (b: Band): boolean => b.ended >= MIN_SAMPLE && b.finished / b.ended >= TARGET;

/** This repo's ended tasks per route and length band, routes by most ended first. */
export const sizesByRoute = (rows: readonly TaskRow[], repo: string): readonly RouteSizes[] => {
  const counts = new Map<string, { ended: number[]; finished: number[] }>();
  for (const r of rows) {
    if (r.repo !== repo || !(SUCCESS.has(r.state) || FAILURE.has(r.state))) continue;
    const route = r.adapter ?? 'unassigned';
    const c = counts.get(route) ?? { ended: LABELS.map(() => 0), finished: LABELS.map(() => 0) };
    const i = bandOf(Math.max(0, r.updatedAt - r.at));
    c.ended[i] = (c.ended[i] ?? 0) + 1;
    if (SUCCESS.has(r.state)) c.finished[i] = (c.finished[i] ?? 0) + 1;
    counts.set(route, c);
  }
  return [...counts].map(([route, c]): RouteSizes => {
    const bands = LABELS.map((label, i): Band => ({ label, ended: c.ended[i] ?? 0, finished: c.finished[i] ?? 0 }));
    const first = bands.findIndex((b) => !holds(b));
    const last = first === -1 ? bands.length - 1 : first - 1;
    return { route, bands, holdsTo: last < 0 ? null : (bands[last]?.label ?? null) };
  }).sort((a, b) => b.bands.reduce((n, x) => n + x.ended, 0) - a.bands.reduce((n, x) => n + x.ended, 0));
};

const bandText = (b: Band): string => (b.ended === 0 ? `${b.label} —` : `${b.label} ${String(b.finished)}/${String(b.ended)} ${String(Math.round((b.finished / b.ended) * PERCENT))}%`);

/** `/failures sizes`: the same, in words. */
export const sizesText = (rows: readonly TaskRow[], repo: string): string => {
  const routes = sizesByRoute(rows, repo);
  const head = `finished share by length, per route — filed to end; done or merged is a success; target ${String(TARGET * PERCENT)}% on at least ${String(MIN_SAMPLE)} ended tasks`;
  if (routes.length === 0) return `${head}\nno ended task in this repo yet`;
  return [head, ...routes.map((r) => `  ${r.route}: ${r.bands.map(bandText).join(' · ')} — ${r.holdsTo === null ? 'holds the target at no length yet' : `holds it up to ${r.holdsTo}`}`)].join('\n');
};

/** **What the planner is told of it** (plan S5: where a route's measured success at a size is below the target, split
 *  the work): each route with a band of enough ended tasks below the target, and the rule to plan within it. Empty
 *  while no route has such a band — nothing measured, nothing said. */
export const sizeLimitLine = (rows: readonly TaskRow[], repo: string): string => {
  const pct = String(TARGET * PERCENT);
  const short = sizesByRoute(rows, repo).flatMap((r) => {
    const below = r.bands.find((b) => b.ended >= MIN_SAMPLE && b.finished / b.ended < TARGET);
    return below === undefined ? [] : [`${r.route} finished ${String(below.finished)} of ${String(below.ended)} tasks at ${below.label}${r.holdsTo === null ? '' : `, and ${pct}% or more up to ${r.holdsTo}`}`];
  });
  return short.length === 0 ? '' : `On this repo, ${short.join('; ')}. Keep each task shorter than the length where its route falls below ${pct}%: split longer work into ordered tasks that each leave the repo passing its checks.`;
};
