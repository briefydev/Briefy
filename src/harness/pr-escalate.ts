// A bounded PR repair hands each proven cause to the shared incident filer, never one task per red job.
import { REVIEW } from '../core/budgets.js';
import { asStamped } from '../core/events.js';
import type { PrRow } from '../memory/store.js';
import type { PrFixDeps } from './pr-fix.js';
import { sayPr } from './pr-open.js';
import { OWN_MARK, type PrCheck } from './pr-read.js';
import { incidentsOf, rootFiler, signaturesOf } from './root-cause.js';
import type { PrPatch } from '../memory/store-prs.js';
import type { Result } from '../core/result.js';

/** Durable links are independent of a repair's owner. A push receipt settles just that PR's link. */
export const rootRepairs = (pr: PrRow): readonly string[] => pr.seen.flatMap((key) => {
  const id = /^root:(g?\d+)$/u.exec(key)?.[1];
  return id === undefined ? [] : [id];
});
export const repairLanded = (pr: PrRow, id: string): boolean => pr.seen.some((key) => key.startsWith(`fix:${id}:`));
const pendingRoots = (pr: PrRow): readonly string[] => rootRepairs(pr).filter((id) => !repairLanded(pr, id));
export const rootProgress = (pr: PrRow, id: string): PrPatch => {
  if (!rootRepairs(pr).includes(id)) return {};
  const pending = pendingRoots(pr).filter((root) => root !== id);
  return { fixing: pending[0] ?? '', state: pending.length === 0 ? 'open' : 'stopped', fromStates: ['open', 'waiting', 'stopped'] };
};

export const priorFixes = (pr: PrRow): readonly { readonly id: string; readonly before: string; readonly sha: string }[] =>
  pr.seen.flatMap((key) => {
    const match = /^fix:(\d+):([0-9a-f]{40}):([0-9a-f]{40})$/u.exec(key);
    return match === null ? [] : [{ id: match[1] ?? '', before: match[2] ?? '', sha: match[3] ?? '' }];
  });

type Cause = { readonly signature: string; readonly message: string; readonly queue: boolean; readonly evidence: string; readonly names: readonly string[] };
const causesOf = (pr: PrRow, checks: readonly PrCheck[], tails: ReadonlyMap<string, string>): readonly Cause[] => {
  const causes = new Map<string, Cause>();
  for (const check of checks) {
    const message = `PR #${String(pr.number)} CI check \`${check.name}\` remains red after repair`;
    const tail = tails.get(check.name) ?? '';
    const incidents = incidentsOf(tail);
    const fallback = signaturesOf(asStamped({ type: 'task.failed', taskId: '', message }, { repo: pr.repo, seq: 0 }))[0] ?? '';
    const entries = incidents.length > 0 ? incidents : [{ signature: fallback, evidence: tail }];
    for (const incident of entries) {
      const previous = causes.get(incident.signature);
      causes.set(incident.signature, {
        signature: incident.signature, message, queue: incidents.length > 0,
        names: [...(previous?.names ?? []), check.name],
        evidence: [previous?.evidence, `CI check \`${check.name}\` (${check.url}):\n${incident.evidence || 'Log unavailable; retrieve the failed job before repairing.'}`].filter((s) => s !== undefined).join('\n'),
      });
    }
  }
  return [...causes.values()];
};

type EscalateDeps = PrFixDeps & { readonly file: (brief: string) => Result<string, Error> };

const attachRoot = (d: EscalateDeps, pr: PrRow, home: { readonly filed: string; readonly created: boolean }): string => {
  const { filed, created } = home;
  if (!/^(?:#\d+|g\d+)$/u.test(filed)) throw new Error(`invalid root-cause repair identity: ${filed}`);
  const id = filed.replace(/^#/u, '');
  const read = d.store.prOf(pr.workId);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error('PR disappeared during root-cause filing');
  const seen = [...new Set([...read.value.seen, `root:${id}`])];
  const fixing = pendingRoots({ ...read.value, seen })[0] ?? '';
  const kept = d.store.keepPr(pr.workId, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'], fixing, seen });
  if (!kept.ok) throw kept.error;
  return created ? `root-cause task ${filed} carries the next fix` : `root-cause work ${filed} already carries it`;
};

/** Evidence groups, not run ids, are shared with main observation, verification and automatic root-cause filing. */
export const escalate = async (d: EscalateDeps, pr: PrRow, checks: readonly PrCheck[], evidence: { readonly tails: ReadonlyMap<string, string>; readonly previous: string }): Promise<void> => {
  const tasks = d.store.tasks();
  if (!tasks.ok) throw tasks.error;
  const history = priorFixes(pr);
  const ids = history.length > 0 ? history.map((f) => f.id) : tasks.value.filter((t) => t.reviewOf === pr.workId && t.state === 'done').map((t) => t.id);
  for (const cause of causesOf(pr, checks, evidence.tails)) {
    const message = `${cause.message}\nCurrent failed-job logs:\n${cause.evidence}\n${evidence.previous}`;
    const endings = ids.map((taskId, seq) => asStamped(cause.queue
      ? { type: 'task.alert', taskId, kind: 'queue-out', detail: cause.message, why: message }
      : { type: 'task.failed', taskId, message }, { seq, repo: pr.repo }));
    const home = { created: false };
    const file = rootFiler({ ...d, repo: pr.repo, file: (brief) => {
      const filed = d.file(`${brief}\nCurrent failed-job logs:\n${cause.evidence}\nPrevious repairs:\n${evidence.previous}`);
      if (!filed.ok) throw filed.error;
      home.created = true;
      return Promise.resolve(`#${filed.value}`);
    } });
    const filed = await file(cause.signature, endings);
    if (filed === null) throw new Error('root-cause filing needs two distinct repair tasks or an available incident claim');
    const next = attachRoot(d, pr, { filed, created: home.created });
    const body = `PR #${String(pr.number)}: ${cause.names.join(', ')} is still red after ${String(REVIEW.fixRounds)} repair rounds — ${next}. ${OWN_MARK}`;
    const posted = await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', body]);
    sayPr(d, pr.workId, `${body}${posted.ok ? '' : ` — could not post on the PR: ${posted.error}`} · ${pr.url}`);
  }
};
