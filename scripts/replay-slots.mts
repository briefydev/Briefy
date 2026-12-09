// Replay a week of the store's slot queue offline through the real `createSemaphore`, once with today's rules and once
// with Design A of notes/research-2026-11-03/review-slots.md ("builds never fill the last seat of a pool"), and print
// review and build waits for each. The store is opened read-only; nothing here changes how the semaphore behaves:
// A is emulated through the caps a build start meets (one seat fewer on any pool of 3 or more).
//
//   bun scripts/replay-slots.mts [store] [days] [since]
//
// `since` (an ISO date, e.g. 2026-10-29) replays only legs that arrive from then on, overriding `days`.
//
// A leg: arrival = the first slot-wait alert before its `task.started` (or the start itself when it never waited),
// seat time = start to the next done/failed/paused/dismissed. Review = `tasks.review_of` not null; all else is build.
import { homedir } from 'node:os';
import { createSemaphore, type Rank } from '../src/core/semaphore.js';
import { PRESSURE } from '../src/core/budgets.js';
import { openDbReading } from '../src/memory/db.js';
import { SCHEMA_VERSION } from '../src/memory/store.js';
import type { Start } from '../src/core/pressure.js';

const path = process.argv[2] ?? `${homedir()}/.briefy/briefy.sqlite`;
const days = Number(process.argv[3] ?? 7);
const sinceArg = process.argv[4];
const from = sinceArg === undefined ? Date.now() - days * 86_400_000 : Date.parse(sinceArg);
if (Number.isNaN(from)) throw new Error(`not a date: ${String(sinceArg)}`);
const ALL = Number(process.env['REPLAY_ALL'] ?? 9);
const LOGINS: Record<string, number> = PRESSURE.logins;
const ENDS = new Set(['task.done', 'task.failed', 'task.paused', 'task.dismissed']);

type Row = { task_id: string; seq: number; at: number; type: string; won: string | null; adapter: string | null; repo: string | null; review: number };
type Leg = { id: string; repo: string; kind: 'review' | 'build'; adapter: string; arrival: number; seat: number; observed: number };

const db = openDbReading(path, SCHEMA_VERSION);
const rows = db.prepare(`
  SELECT e.task_id, e.seq, e.at, e.type, json_extract(e.body,'$.wait.on') AS won, json_extract(e.body,'$.adapter') AS adapter,
         json_extract(e.body,'$.repo') AS repo, CASE WHEN t.review_of IS NOT NULL THEN 1 ELSE 0 END AS review
  FROM events e LEFT JOIN tasks t ON t.id = e.task_id
  WHERE e.at >= ?1 AND e.task_id IS NOT NULL
    AND (e.type IN ('task.started','task.done','task.failed','task.paused','task.dismissed')
         OR (e.type = 'task.alert' AND json_extract(e.body,'$.wait.on') = 'slot'))
  ORDER BY e.task_id, e.seq`).all(from) as unknown as Row[];
db.close();

const legs: Leg[] = [];
let task = '';
let waitAt: number | null = null;
let open: { at: number; arrival: number; adapter: string; repo: string; review: boolean } | null = null;
let n = 0;
for (const r of rows) {
  if (r.task_id !== task) { task = r.task_id; waitAt = null; open = null; }
  if (r.type === 'task.alert') { if (open === null) waitAt ??= r.at; continue; }
  if (r.type === 'task.started') {
    open = { at: r.at, arrival: waitAt ?? r.at, adapter: r.adapter ?? '?', repo: r.repo ?? '', review: r.review === 1 };
    waitAt = null;
    continue;
  }
  if (ENDS.has(r.type) && open !== null) {
    legs.push({ id: `${task}#${String(n++)}`, repo: open.repo, kind: open.review ? 'review' : 'build', adapter: open.adapter,
      arrival: open.arrival, seat: r.at - open.at, observed: open.at - open.arrival });
    open = null;
  }
}

type BuildStart = Start & { readonly build?: true };
const keep = (cap: number, start: Start | undefined, a: boolean): number =>
  a && (start as BuildStart | undefined)?.build === true && cap >= 3 ? cap - 1 : cap;

const replay = async (a: boolean): Promise<Map<string, number>> => {
  let clock = 0;
  const sem = createSemaphore({
    all: (start) => keep(ALL, start, a),
    here: () => ALL,
    login: (start) => keep(start === undefined ? ALL : (LOGINS[start.adapter] ?? ALL), start, a),
  }, () => clock);
  const waits = new Map<string, number>();
  const releases: { at: number; leg: Leg }[] = [];
  const arrivals = [...legs].sort((x, y) => x.arrival - y.arrival);
  const flush = (): Promise<void> => new Promise((r) => { setImmediate(r); });
  let i = 0;
  while (i < arrivals.length || releases.length > 0) {
    releases.sort((x, y) => x.at - y.at);
    const next = arrivals[i];
    const rel = releases[0];
    if (rel !== undefined && (next === undefined || rel.at <= next.arrival)) {
      releases.shift();
      clock = rel.at;
      sem.release(rel.leg.repo, rel.leg.id);
    } else if (next !== undefined) {
      i++;
      clock = next.arrival;
      const start: BuildStart = next.kind === 'build' ? { adapter: next.adapter, build: true } : { adapter: next.adapter };
      const rank: Rank = next.kind;
      void sem.take(next.id, next.repo, rank, () => start).then(() => {
        waits.set(next.id, clock - next.arrival);
        releases.push({ at: clock + next.seat, leg: next });
      });
    }
    await flush();
  }
  return waits;
};

const stats = (ms: number[]): string => {
  const s = [...ms].sort((x, y) => x - y);
  const q = (p: number): number => s.length === 0 ? 0 : (s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0);
  const min = (v: number): string => (v / 60_000).toFixed(1);
  const total = s.reduce((t, v) => t + v, 0);
  return `n=${String(s.length)} waited=${String(s.filter((v) => v > 0).length)} median=${min(q(0.5))}m p90=${min(q(0.9))}m total=${(total / 3_600_000).toFixed(1)}h`;
};
const report = (name: string, wait: (l: Leg) => number): void => {
  for (const kind of ['review', 'build'] as const) {
    const of = legs.filter((l) => l.kind === kind);
    console.log(`${name.padEnd(9)} ${kind.padEnd(6)} ${stats(of.map(wait))}`);
    for (const ad of [...new Set(of.map((l) => l.adapter))].sort()) {
      console.log(`${''.padEnd(9)}   ${ad.padEnd(14)} ${stats(of.filter((l) => l.adapter === ad).map(wait))}`);
    }
  }
};

console.log(`store ${path} (read-only), from ${new Date(from).toISOString()}, ${String(legs.length)} legs, daemon cap ${String(ALL)}, logins ${JSON.stringify(LOGINS)}`);
report('observed', (l) => l.observed);
const today = await replay(false);
report('today', (l) => today.get(l.id) ?? Number.NaN);
const kept = await replay(true);
report('design-A', (l) => kept.get(l.id) ?? Number.NaN);
