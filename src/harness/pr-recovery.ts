// The PR watch's existing completion path, shared by live endings and repairs finished during a restart.
import { oneAtATime } from '../core/serialize.js';
import { repoKey } from '../core/same-path.js';
import { ok, type Result } from '../core/result.js';
import type { PrRow, Store } from '../memory/store.js';
import type { Asker } from './ask.js';
import { fixedIn } from './fix-line.js';
import { failedFix, landFix, ownsFix, type PrFixDeps, type PrRepair } from './pr-fix.js';
import { repairLanded, rootRepairs } from './pr-escalate.js';
import { prSnapshot, sayPr, sayPrState } from './pr-open.js';
import { DONE_STATES, FAILED_STATES } from './landing.js';
import { repairOffline } from './pr-offline.js';
import { WATCHED } from './pr-outside.js';
import { CardDown, heldCard, type HeldCard } from './pr-cards.js';
import { rowSaved } from './row-news.js';

type Deps = PrFixDeps & { readonly rows: () => readonly PrRow[] };
const FAILED: ReadonlySet<string> = new Set([...FAILED_STATES, 'dropped', 'cancelled']);
const active = (pr: PrRow): boolean => WATCHED.has(pr.state) || (pr.state === 'stopped' && pr.fixing !== '');
const settledRepair = (pr: PrRow, id: string): boolean => repairLanded(pr, id) || pr.seen.includes(`fix-failed:${id}`);

const refusePublication = (d: Deps, pr: PrRow, id: string, line: string): void => {
  const current = d.store.prOf(pr.workId);
  if (!current.ok || current.value === null || settledRepair(current.value, id)) return;
  const row = current.value;
  if (row.state === 'closed' || row.state === 'merged') return;
  rowSaved(d.bus, pr.workId, sayPrState(d, row, {
    state: 'stopped', fromStates: ['open', 'waiting', 'stopped'],
    seen: [...row.seen.filter((mark) => !mark.startsWith(`publishing:${id}:`)), `fix-failed:${id}`],
    ...(ownsFix(row, id) ? { fixing: '' } : {}),
  }, `${line} · stopped here, it is yours · ${row.url}`));
};

const publicationError = (d: Deps, pr: PrRow, id: string, error: unknown): void => {
  const why = error instanceof Error ? error.message : String(error);
  const line = `PR #${String(pr.number)}: fix #${id} could not land — ${why}`;
  if (!repairOffline(why)) {
    refusePublication(d, pr, id, line);
    return;
  }
  const current = d.store.prOf(pr.workId);
  if (!current.ok || current.value === null) return;
  const row = current.value;
  const mark = `${row.pushed}:fix-offline:${id}`;
  if (!row.seen.includes(mark)) rowSaved(d.bus, pr.workId, sayPrState(d, row, { seen: [...row.seen, mark] }, line));
};

const repairOf = (store: Store, id: string): Result<PrRepair | null, Error> => {
  if (!id.startsWith('g')) return store.task(id);
  const goal = store.goal(id);
  if (!goal.ok) return goal;
  if (goal.value === null) return ok(null);
  const g = goal.value;
  return ok({ id: g.id, brief: g.line, summary: g.summary, branch: g.branch, base: g.base, reviewOf: null, report: g.report, state: g.state });
};

const claim = (d: Deps, pr: PrRow, id: string): PrRow => {
  if (pr.fixing !== '' && !ownsFix(pr, id)) return pr;
  const fixing = `landing:${id}`;
  if (pr.fixing === fixing) return pr;
  const kept = sayPrState(d, pr, { fixing }, `PR #${String(pr.number)}: publishing repair #${id} · ${pr.url}`);
  if (!kept.ok) throw kept.error;
  return { ...pr, fixing };
};

export const createPrRecovery = (d: Deps): { readonly stop: () => void; readonly drain: () => Promise<void>; readonly resume: () => Promise<void>; readonly busy: (id: string) => boolean } => {
  const landing = new Map<string, { readonly workId: string; readonly promise: Promise<void>; readonly card: HeldCard }>();
  let stopped = false;
  let draining: Promise<void> | undefined;
  const publish = async (pr: PrRow, fix: PrRepair, outcome: 'done' | 'failed', asker: Asker): Promise<void> => {
    const current = prSnapshot(d.store, pr.workId);
    if (!active(current) || settledRepair(current, fix.id)) return;
    const claimed = claim(d, current, fix.id);
    if (outcome === 'done') await landFix({ ...d, asker }, claimed, fix);
    else failedFix(d, claimed, fix);
  };
  const schedule = (pr: PrRow, fix: PrRepair, outcome: 'done' | 'failed'): void => {
    const key = `${pr.workId}:${fix.id}`;
    if (stopped || landing.has(key) || settledRepair(pr, fix.id)) return;
    const card = heldCard(d.asker);
    const promise = oneAtATime(`pr-fix:${repoKey(d.cwd)}:${pr.branch}`, () => publish(pr, fix, outcome, card.asker)).catch((error: unknown) => {
      // Its card came down with the watch: the next one takes the repair up where it stands, and asks again.
      if (error instanceof CardDown) return;
      // Only an outage keeps publication ownership; terminal failures hand the PR back once.
      publicationError(d, pr, fix.id, error);
    }).finally(() => landing.delete(key));
    landing.set(key, { workId: pr.workId, promise, card });
  };
  const off = d.bus.subscribe((e) => {
    if (stopped || (e.type !== 'task.done' && e.type !== 'task.failed')) return;
    const read = d.store.task(e.taskId);
    if (!read.ok || read.value === null) return;
    const fix = read.value;
    if (e.type === 'task.done' ? !DONE_STATES.has(fix.state) : !FAILED.has(fix.state)) return;
    const owner = fixedIn(d.store, fix);
    for (const pr of d.rows().filter((r) => active(r) && (ownsFix(r, fix.id) || rootRepairs(r).includes(fix.id) || (WATCHED.has(r.state) && r.workId === owner?.id)))) {
      schedule(pr, fix, e.type === 'task.done' ? 'done' : 'failed');
    }
  });
  const resume = async (): Promise<void> => {
    for (const pr of d.rows().filter(active)) {
      const pending = pr.seen.flatMap((mark) => /^publishing:(g?\d+):/u.exec(mark)?.[1] ?? []);
      const ids = new Set([pr.fixing.replace(/^landing:/u, ''), ...pending, ...rootRepairs(pr)]);
      for (const id of ids) {
        if (id === '' || settledRepair(pr, id)) continue;
        const read = repairOf(d.store, id);
        if (!read.ok || read.value === null) {
          sayPr(d, pr.workId, `PR #${String(pr.number)}: could not read repair #${id} — ${read.ok ? 'repair missing' : read.error.message}`);
        } else if (DONE_STATES.has(read.value.state)) schedule(pr, read.value, 'done');
        else if (FAILED.has(read.value.state)) schedule(pr, read.value, 'failed');
      }
    }
    // A repair's card is waited on by its own PR alone (`busy`), and by whatever lands on its branch after it.
    const all = [...landing.values()];
    await Promise.race([Promise.all(all.map((entry) => entry.promise)), ...all.map((entry) => entry.card.raised)]);
  };
  const stop = (): void => { if (stopped) return; stopped = true; off(); for (const entry of landing.values()) entry.card.down(); };
  return {
    stop, resume: () => stopped ? Promise.resolve() : resume(), busy: (id) => [...landing.values()].some((entry) => entry.workId === id),
    drain: () => { stop(); return draining ??= Promise.all([...landing.values()].map((entry) => entry.promise)).then(() => undefined); },
  };
};
