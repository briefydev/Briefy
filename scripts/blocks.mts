// **Who stopped the work.** Every task that failed or paused in the window, sorted by who stopped it
// (`src/evals/stops/who-stopped.ts`): the user, the checks the project's own `.briefy.json` declared, the world outside
// (sign-ins, quotas, a folder gone), or Briefy itself. A stop by checks is the project's only where its round placed a
// failure of a declared check as new (`task.placed`); one with no placement is counted as before and said apart. Then the
// work done and waiting for a merge only over a check red before the task. Briefy's own count is the number that must
// fall to zero; the rules folder's size is the one that must shrink. It only reads: the store is opened read-only.
// Usage: bun scripts/blocks.mts [days] [--json]   (days: 30 by default)
import { paths } from '../src/core/paths.js';
import { openDbReading } from '../src/memory/db.js';
import { SCHEMA_VERSION } from '../src/memory/store.js';
import { placedBy, waitsOnOldRed, whoStopped, type PlacedRow, type VerdictRow, type Who } from '../src/evals/stops/who-stopped.js';
import { CHECKS_REFUSED } from '../src/core/words.js';
import { rulesLines } from './rules-lines.mjs';

const DEFAULT_DAYS = 30;
const DAY_MS = 86_400_000;
const TOP = 12;
const args = process.argv.slice(2);
const days = Number(args.find((a) => !a.startsWith('--')) ?? DEFAULT_DAYS);
const since = Date.now() - days * DAY_MS;

const db = openDbReading(paths.db, SCHEMA_VERSION);
const rows = db.prepare("select json_extract(body,'$.taskId') as task, at, coalesce(json_extract(body,'$.message'), json_extract(body,'$.why'), '') as said from events where type in ('task.failed','task.paused') and at > ?").all(since);
/** The task's last verdict before its stop: which checks refused it, and whether the project declared each. */
const verdictAt = db.prepare("select id, json_extract(body,'$.checks') as checks from events where type = 'task.verified' and json_extract(body,'$.taskId') = ? and at <= ? order by id desc limit 1");
/** The placement of that verdict's round: written after it and before the stop, or none (an older row, or a round that
 *  never read the starting commit, such as one refused by timeouts alone). */
const placedAfter = db.prepare("select json_extract(body,'$.red') as red from events where type = 'task.placed' and json_extract(body,'$.taskId') = ? and id > ? and at <= ? order by id desc limit 1");
type Read = { readonly verdict: readonly VerdictRow[] | undefined; readonly placed: readonly PlacedRow[] | undefined };
const readAt = (task: unknown, at: number): Read => {
  const v = verdictAt.get(String(task), at), checks = v?.['checks'];
  if (typeof checks !== 'string') return { verdict: undefined, placed: undefined };
  const red = placedAfter.get(String(task), Number(v?.['id']), at)?.['red'];
  return { verdict: JSON.parse(checks) as VerdictRow[], placed: typeof red === 'string' ? (JSON.parse(red) as PlacedRow[]) : undefined };
};
const done = Number(db.prepare("select count(*) as n from events where type = 'task.done' and at > ?").get(since)?.['n'] ?? 0);

const counts: Record<Who, number> = { owner: 0, project: 0, outside: 0, tidy: 0, briefy: 0 };
const briefys = new Map<string, number>();
let projectUnplaced = 0;
for (const r of rows) {
  const said = String(r['said'] ?? ''), { verdict, placed } = readAt(r['task'], Number(r['at']));
  const who = whoStopped(said, verdict, placed);
  counts[who] += 1;
  if (who === 'project' && said.startsWith(CHECKS_REFUSED) && placedBy(verdict, placed) === null) projectUnplaced += 1;
  if (who === 'briefy') briefys.set(said.slice(0, 70), (briefys.get(said.slice(0, 70)) ?? 0) + 1);
}
/** Rows as they stand, whatever the window: done and not merged, held only over a check red before the task. */
const waiting: Record<'names' | 'run' | 'words' | 'unknown', number> = { names: 0, run: 0, words: 0, unknown: 0 };
for (const t of db.prepare("select id from tasks where state = 'done'").all()) {
  const { verdict, placed } = readAt(t['id'], Number.MAX_SAFE_INTEGER), by = waitsOnOldRed(verdict, placed);
  if (by !== null) waiting[by] += 1;
}
const waitingAll = Object.values(waiting).reduce((a, b) => a + b, 0);
const lines = rulesLines();
const top = [...briefys].sort((a, b) => b[1] - a[1]).slice(0, TOP);

if (args.includes('--json')) {
  console.log(JSON.stringify({ days, done, stopped: counts, projectUnplaced, waitingOnOldRed: waiting, briefyTop: Object.fromEntries(top), harnessLines: lines }, null, 2));
  process.exit(0);
}
console.log(`Last ${String(days)} days: ${String(done)} tasks completed · stopped by the user ${String(counts.owner)} · by the project's declared checks ${String(counts.project)}${projectUnplaced === 0 ? '' : ` (${String(projectUnplaced)} with no verdict kept)`} · by external causes ${String(counts.outside)} · by Briefy ${String(counts.briefy)} · side jobs dropped ${String(counts.tidy)}`);
console.log(`Done, and waiting for your merge only over a check that was red before: ${String(waitingAll)} (by names ${String(waiting.names)}, by the run ${String(waiting.run)}, by words ${String(waiting.words)}${waiting.unknown === 0 ? '' : `, not said how ${String(waiting.unknown)}`})`);
console.log(`Rules code (src/harness, not tests or their helpers): ${lines.toLocaleString('en-US')} lines`);
if (top.length > 0) console.log(`\nStops attributed to Briefy, most frequent first:\n${top.map(([said, n]) => `  ${String(n).padStart(4)}  ${said}`).join('\n')}`);
