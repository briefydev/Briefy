// **Who stopped the work** (owner, 2026-12-05: "Briefy may add proof, never replace what the agent knows"). Every task that
// failed or paused in the window, sorted by who stopped it: the owner, the project's own checks, the world outside
// (sign-ins, quotas, a folder gone, a restart), or Briefy itself. Briefy's own count is the number that must fall to zero;
// the rules folder's size is the one that must shrink. It only reads: the store is opened read-only.
// Usage: bun scripts/blocks.mts [days] [--json]   (days: 30 by default)
import { paths } from '../src/core/paths.js';
import { openDbReading } from '../src/memory/db.js';
import { SCHEMA_VERSION } from '../src/memory/store.js';
import { rulesLines } from './rules-lines.mjs';

const DEFAULT_DAYS = 30;
const DAY_MS = 86_400_000;
const TOP = 12;
const args = process.argv.slice(2);
const days = Number(args.find((a) => !a.startsWith('--')) ?? DEFAULT_DAYS);
const since = Date.now() - days * DAY_MS;

type Who = 'owner' | 'project' | 'outside' | 'tidy' | 'briefy';
/** Read by the words each stop is filed with: a measure, never a gate — a wrong row here blocks nothing. */
const WHO: readonly (readonly [Who, RegExp])[] = [
  ['owner', /^(?:killed by you|stopped by you|stopped with \/kill|by you\b)/iu],
  ['project', /^verifier: (?:test|lint|suite|typecheck|build)\b/iu],
  // Briefy dropping its own side job nobody waits on (an early review a newer question replaced): no work stopped.
  ['tidy', /^stopped by Briefy: its early review no longer wanted/iu],
  ['outside', /not signed in|refused its login|repo folder is gone|daemon that asked for it is gone|^for an update|^by a restart|usage is incomplete|"status":\s*[45]\d\d/iu],
];
const whoOf = (said: string): Who => WHO.find(([, re]) => re.test(said))?.[0] ?? 'briefy';

const db = openDbReading(paths.db, SCHEMA_VERSION);
const rows = db.prepare("select coalesce(json_extract(body,'$.message'), json_extract(body,'$.why'), '') as said from events where type in ('task.failed','task.paused') and at > ?").all(since);
const done = Number(db.prepare("select count(*) as n from events where type = 'task.done' and at > ?").get(since)?.['n'] ?? 0);

const counts: Record<Who, number> = { owner: 0, project: 0, outside: 0, tidy: 0, briefy: 0 };
const briefys = new Map<string, number>();
for (const r of rows) {
  const said = String(r['said'] ?? '');
  const who = whoOf(said);
  counts[who] += 1;
  if (who === 'briefy') briefys.set(said.slice(0, 70), (briefys.get(said.slice(0, 70)) ?? 0) + 1);
}
const lines = rulesLines();
const top = [...briefys].sort((a, b) => b[1] - a[1]).slice(0, TOP);

if (args.includes('--json')) {
  console.log(JSON.stringify({ days, done, stopped: counts, briefyTop: Object.fromEntries(top), harnessLines: lines }, null, 2));
  process.exit(0);
}
console.log(`Last ${String(days)} days: ${String(done)} tasks done · stopped by the owner ${String(counts.owner)} · by the project's own checks ${String(counts.project)} · by the world outside ${String(counts.outside)} · Briefy's own side jobs dropped ${String(counts.tidy)} · by Briefy itself ${String(counts.briefy)}`);
console.log(`Rules code (src/harness, not tests or their helpers): ${lines.toLocaleString('en-US')} lines`);
if (top.length > 0) console.log(`\nBriefy's own stops, most first:\n${top.map(([said, n]) => `  ${String(n).padStart(4)}  ${said}`).join('\n')}`);
