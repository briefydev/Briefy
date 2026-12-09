// **A merge's push, finished after a crash** (S3). `results.ts mergedSaid` marks the work merged, then pushes the commit
// the gate passed (`merge-after.ts pushLanded`), and nothing between the two says a push is due: a restart in that gap
// left the work merged and origin without it, and a second `/merge` refused it as merged. What decides that a push was
// due is kept already — the owner's rule (`pushRules`), the gate's record on the row (`gated`, S2) and where the work
// lands (`lands-on.ts`) — and whether it happened is origin's to say. A commit origin holds is never pushed again; an
// origin that cannot be read leaves the push unresolved, never reported done; the push itself is `pushLanded`, judged
// and checked as the merge's own was, so nothing goes that the gate and the rules would not have let go then.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { taskRows, type Store } from '../memory/store.js';
import { sameKey } from '../core/same-path.js';
import type { OwnDeps } from './judge.js';
import { git } from './landed.js';
import { landingOf } from './lands-on.js';
import { pushLanded, pushRules, type Gated } from './merge-after.js';

const SHORT = 8;
/** The gate's record as `landed.ts markMerged` keeps it: what `pushLanded` reads of it. */
const kept = z.object({ sha: z.string(), tree: z.string(), contractAt: z.string(), checks: z.array(z.object({ name: z.string(), verdict: z.string() })), at: z.number() });

type Merged = { readonly id: string; readonly kind: 'task' | 'goal'; readonly landsOn?: string | null };
const labelOf = (row: Merged): string => (row.kind === 'goal' ? `goal ${row.id}` : `task #${row.id}`);

/** The gate's record on merged work where an owner's rule pushes: null where no push was ever due — no rule, or no gate
 *  vouched for the merge — and an error where the record is there but cannot be read back. */
const dueRecord = (store: Store, repo: string, row: Merged): Result<Gated, string> | null => {
  if (pushRules(store, repo).length === 0) return null;
  const read = row.kind === 'goal' ? store.goal(row.id) : store.task(row.id);
  if (!read.ok) return err(`its row cannot be read: ${read.error.message}`);
  const record = read.value?.gated ?? '';
  if (record === '') return null;
  const parsed = attempt(() => kept.parse(JSON.parse(record)));
  return parsed.ok ? ok(parsed.value) : err('the gate record on its row cannot be read back');
};

/** Whether origin's `onto` holds `sha`: at its tip, or below a tip this repo has. An error where origin cannot be read. */
const onOrigin = async (repo: string, onto: string, sha: string): Promise<Result<boolean, string>> => {
  const read = await git(repo, ['ls-remote', '--refs', 'origin', `refs/heads/${onto}`]);
  if (!read.ok) return err(`origin cannot be read (${read.error.trim().split('\n')[0] ?? ''})`);
  const tip = read.value.trim().split(/\s/u)[0] ?? '';
  if (tip === '' || tip === sha) return ok(tip === sha);
  return ok((await git(repo, ['merge-base', '--is-ancestor', sha, tip])).ok);
};

type Due = { readonly onto: string; readonly gated: Gated };
/** Where the push was due and of what, or why that cannot be told now. */
const dueOf = async (store: Store, repo: string, row: Merged, record: Result<Gated, string>): Promise<Result<Due, string>> => {
  if (!record.ok) return record;
  const onto = await landingOf({ store, repo }, row);
  return onto.ok ? ok({ onto: onto.value, gated: record.value }) : onto;
};

const unresolved = (row: Merged, why: string): string => `${labelOf(row)} is merged, but its push to origin is unresolved: ${why} — /merge ${row.id} tries it again`;

const finish = async (deps: OwnDeps, repo: string, row: Merged, record: Result<Gated, string>): Promise<Result<string, string>> => {
  const due = await dueOf(deps.store, repo, row, record);
  if (!due.ok) return err(unresolved(row, due.error));
  const { onto, gated } = due.value;
  const there = await onOrigin(repo, onto, gated.sha);
  if (!there.ok) return err(unresolved(row, there.error));
  if (there.value) return ok(`${labelOf(row)} is merged, and origin's ${onto} already has ${gated.sha.slice(0, SHORT)}, the commit the gate passed`);
  const pushed = await pushLanded(deps, git, repo, due.value);
  return pushed.ok ? ok(`${labelOf(row)} is merged; ${pushed.value}`) : err(`${labelOf(row)} is merged; ${pushed.error}`);
};

/** **`/merge` asked again of merged work whose merge left a push due**: origin asked whether it holds the commit the gate
 *  passed, and `pushLanded` run where it does not. Null where no push was ever due, so the merge's own refusal stands. */
export const pushedAgain = (deps: OwnDeps, repo: string, row: Merged & { readonly state: string }): Promise<Result<string, string>> | null => {
  if (row.state !== 'merged') return null;
  const record = dueRecord(deps.store, repo, row);
  return record === null ? null : finish(deps, repo, row, record);
};

/** A boot reads the actual origin; cached tracking refs cannot establish that a push is still present. */
const heldLine = async (store: Store, repo: string, row: Merged, due: Result<Due, string>): Promise<string | null> => {
  if (!due.ok) return unresolved(row, due.error);
  const { onto, gated } = due.value;
  if (!pushRules(store, repo).some((rule) => rule.branch === null || rule.branch === onto)) return null;
  const there = await onOrigin(repo, onto, gated.sha);
  if (!there.ok) return unresolved(row, there.error);
  return there.value ? null : `${labelOf(row)} is merged, but origin's ${onto} does not have ${gated.sha.slice(0, SHORT)}, the commit the gate passed — /merge ${row.id} pushes it`;
};

type Saying = { readonly store: Store; readonly bus: Pick<EventBus, 'emit'> };

/** At a repo's boot, name a missing push for the newest standalone task on each landing branch in that repo.
 *  Independent repositories and branches cannot hide one another. Nothing is pushed unasked. With no push rule,
 *  nothing is read; an unavailable origin remains explicitly unresolved. The ids whose notices were saved. */
export const heldPushes = async (d: Saying, repo: string): Promise<readonly string[]> => {
  if (pushRules(d.store, repo).length === 0) return [];
  const said = await tryCatch(() => sayHeld(d, repo));
  return said.ok ? said.value : [];
};

const sayHeld = async (d: Saying, repo: string): Promise<readonly string[]> => {
  const candidates = taskRows(d.store).filter((row) => row.repo !== null && sameKey(row.repo, repo) && row.state === 'merged' && row.goalId === null && (row.gated ?? '') !== '')
    .toSorted((a, b) => (b.mergedAt ?? 0) - (a.mergedAt ?? 0));
  const targets = new Set<string>(), said: string[] = [];
  for (const task of candidates) {
    const row = { ...task, kind: 'task' } as const, record = dueRecord(d.store, repo, row);
    if (record === null) continue;
    const due = await dueOf(d.store, repo, row, record);
    if (due.ok && targets.has(due.value.onto)) continue;
    if (due.ok) targets.add(due.value.onto);
    const line = await heldLine(d.store, repo, row, due);
    if (line === null) continue;
    const saved = d.store.updateTask(task.id, { lastAction: line, fromStates: ['merged'] });
    if (!saved.ok) continue;
    d.bus.emit({ type: 'task.alert', taskId: task.id, kind: 'pr', detail: line });
    said.push(task.id);
  }
  return said;
};
