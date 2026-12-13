// **Who stopped the work** (owner, 2026-12-05: "Briefy may add proof, never replace what the agent knows"). Every task that
// failed or paused in the window, sorted by who stopped it (`src/evals/stops/who-stopped.ts`): the owner, the checks the
// project's own `.briefy.json` declared, the world outside (sign-ins, quotas, a folder gone), or Briefy itself. Briefy's
// own count is the number that must fall to zero; the rules folder's size is the one that must shrink. It only reads:
// the store is opened read-only.
// Usage: bun scripts/blocks.mts [days] [--json]   (days: 30 by default)
import { paths } from '../src/core/paths.js';
import { openDbReading } from '../src/memory/db.js';
import { SCHEMA_VERSION } from '../src/memory/store.js';
import { whoStopped, type VerdictRow, type Who } from '../src/evals/stops/who-stopped.js';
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
const verdictAt = db.prepare("select json_extract(body,'$.checks') as checks from events where type = 'task.verified' and json_extract(body,'$.taskId') = ? and at <= ? order by id desc limit 1");
const verdictOf = (task: unknown, at: unknown): readonly VerdictRow[] | undefined => {
  const checks = verdictAt.get(String(task), Number(at))?.['checks'];
  return typeof checks === 'string' ? (JSON.parse(checks) as VerdictRow[]) : undefined;
};
const done = Number(db.prepare("select count(*) as n from events where type = 'task.done' and at > ?").get(since)?.['n'] ?? 0);

const counts: Record<Who, number> = { owner: 0, project: 0, outside: 0, tidy: 0, briefy: 0 };
const briefys = new Map<string, number>();
for (const r of rows) {
  const said = String(r['said'] ?? '');
  const who = whoStopped(said, verdictOf(r['task'], r['at']));
  counts[who] += 1;
  if (who === 'briefy') briefys.set(said.slice(0, 70), (briefys.get(said.slice(0, 70)) ?? 0) + 1);
}
const lines = rulesLines();
const top = [...briefys].sort((a, b) => b[1] - a[1]).slice(0, TOP);

if (args.includes('--json')) {
  console.log(JSON.stringify({ days, done, stopped: counts, briefyTop: Object.fromEntries(top), harnessLines: lines }, null, 2));
  process.exit(0);
}
console.log(`Last ${String(days)} days: ${String(done)} tasks done · stopped by the owner ${String(counts.owner)} · by the project's declared checks ${String(counts.project)} · by the world outside ${String(counts.outside)} · Briefy's own side jobs dropped ${String(counts.tidy)} · by Briefy itself ${String(counts.briefy)}`);
console.log(`Rules code (src/harness, not tests or their helpers): ${lines.toLocaleString('en-US')} lines`);
if (top.length > 0) console.log(`\nBriefy's own stops, most first:\n${top.map(([said, n]) => `  ${String(n).padStart(4)}  ${said}`).join('\n')}`);
