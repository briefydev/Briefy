// **The watch** (row 1, step 4): every open PR Briefy made is read about every 30 s, a few at a time, through the
// developer's own `gh` login, and what the read asks for is done — a fix filed for red CI, a comment or a
// conflict; the fix pushed and answered when it lands; the PR marked merged when GitHub merged it; and on
// full-auto, merged by Briefy itself when CI is green on the exact commit it pushed: read once more right before the merge
// is sent, and never while a CI has yet to say anything of that commit. The repo's own branch protection always wins: a PR
// it holds is "ready, waiting on approval", said once, never gone around.
//
// Full-auto does every step on its own and logs it; every other dial asks one card per step. The owner's own
// words win over both, through the same judge every act of Briefy's goes through (P11).
import { wayFor } from './merge-way.js';
import { commitsSeparate } from '../memory/task-filing.js';
import type { PublishingDoor } from '../core/config.js';
import { reachingAs } from '../workers/check-door.js';
import { AGAIN_MS } from '../workers/kept-install.js';
import type { PrPatch } from '../memory/store-prs.js';
import type { PrRow } from '../memory/store.js';
import { mayBriefy, type OwnDeps } from './own-delivery.js';
import { cutHolds } from './merge-wait.js';

/** A yes to a merge that is read again just before it is sent. */
type OwnPermission = { readonly current: () => Result<void, string> };
import { decidePr, ranOn, refusedMark, waitsMark, type PrAct } from './pr-decide.js';
import { knowing, rememberCi, rowNow, stillReady, type Knowing, type PrKnownDeps } from './pr-known.js';
import { fileFix } from './pr-fix.js';
import { sayPr, sayPrState as savePrState } from './pr-open.js';
import { readFailures, readPr, type PrView } from './pr-read.js';
import { err, mapErr, toError, valuesOf, type Result } from '../core/result.js'; import { CUT_OFF, unlessWhy, type Asked } from '../core/cut-off.js';
import { publicationEvidence } from './pr-publication-evidence.js';
import { dispatchMerge, reconcileMerge, type Merged, type MergeRefusal, type MergeStop } from './pr-merge.js';
import { recordMergedPr } from './pr-merge-landed.js';
import { closedOutside, mergedOutside, readStopped, readsDue, readUnderCard, WATCHED } from './pr-outside.js';
import { gateMerge } from './pr-gate.js';
import { git } from './results.js';
import { viaQueue } from './merge-queue.js';
import { isGoalId } from '../core/goal.js';
import { taskIn } from '../memory/store.js';
import { carriedTrailers } from './merge-into.js';
import { shortened } from '../core/phrase.js';
import { createPrRecovery } from './pr-recovery.js';
import { createPrActs } from './pr-cards.js';
import { log } from '../core/log.js';
import { rowSaved } from './task-row.js';

export type PrWatchDeps = PrKnownDeps & { readonly everyMs?: number; /** This folder's `/github` word; absent (a test's), full-auto merges as before. */ readonly publishing?: PublishingDoor };
type Watching = PrWatchDeps & Knowing & { /** Merges with no packages to check them on, as they were read, and when each is tried again: a restart tries at once. */ readonly unchecked: Map<string, { readonly at: string; readonly until: number }> };
export type PrWatch = { /** A read/repair in flight or an open row queued for this watch's next tick. */ readonly owns: (workId: string) => boolean; /** Stop admission immediately, then settle the active tick and repair publications. */ readonly stop: () => Promise<void>; readonly drain: () => Promise<void>; /** One pass now — what the timer does, for a test or an eval. */ readonly tick: () => Promise<void> };

const EVERY_MS = 30_000;
const MERGE_SUBJECT_CHARS = 60;
/** How many PRs are read at once: a board with twenty open PRs must not fire twenty `gh` calls in one breath. */
const AT_ONCE = 3;
/** A job log GitHub could not hand over is read again after this, up to LOG_READS times, before its check shows red. */
const LOG_WAIT_MS = 60_000;
const LOG_READS = 3;

const n = (pr: PrRow): string => `PR #${String(pr.number)}`;

/** One more wait for a run whose failed job log could not be read; nothing is rerun or posted, as its cause is unknown. */
const waitForLog = (d: PrWatchDeps, pr: PrRow, run: string): PrRow => {
  const key = `${pr.pushed}:log:${run}`, after = `${key}:after:`;
  const deadline = Number(pr.seen.find((mark) => mark.startsWith(after))?.slice(after.length));
  const attempts = pr.tries[key] ?? 0;
  if (attempts >= LOG_READS || (Number.isSafeInteger(deadline) && Date.now() < deadline)) return pr;
  const seen = [...pr.seen.filter((mark) => !mark.startsWith(after)), `${after}${String(Date.now() + LOG_WAIT_MS)}`];
  // Counted before the next read: a crash or a lasting refusal must never wait without end.
  const tries = Number.isSafeInteger(deadline) ? { ...pr.tries, [key]: attempts + 1 } : pr.tries;
  const kept = d.store.keepPr(pr.workId, { seen, tries });
  if (!kept.ok) {
    sayPr(d, pr.workId, `${n(pr)}: could not keep the CI log wait — ${kept.error.message}`);
    return pr;
  }
  return { ...pr, seen, tries };
};

const waitingFailures = async (d: PrWatchDeps, pr: PrRow, view: PrView): Promise<{ readonly pr: PrRow; readonly view: PrView }> => {
  const failures = await readFailures(d.gh, d.cwd, view.checks, pr);
  for (const error of failures.errors) sayPr(d, pr.workId, `${n(pr)}: ${error}`);
  if (JSON.stringify(failures.seen) !== JSON.stringify(pr.seen)) {
    const saved = d.store.keepPr(pr.workId, { seen: failures.seen });
    if (!saved.ok) {
      sayPr(d, pr.workId, `${n(pr)}: could not keep CI evidence — ${saved.error.message}`);
      return { pr, view: { ...view, checks: failures.checks } };
    }
  }
  let current: PrRow = { ...pr, seen: failures.seen };
  for (const id of new Set(failures.unreadable.map((c) => c.run))) current = waitForLog(d, current, id);
  const checks = failures.checks.map((check) => failures.unreadable.find((c) =>
    c.check.name === check.name && (current.tries[`${pr.pushed}:log:${c.run}`] ?? 0) >= LOG_READS)?.check ?? check);
  return { pr: current, view: { ...view, checks } };
};

/** Persist before announcing: clients re-read `prs.list` on this existing PR alert. An outage keeps the last
 *  successful snapshot and is said once, including across restarts, until a successful read clears it. */
const rememberRead = (d: PrWatchDeps, pr: PrRow, view: Result<PrView, string>): boolean => {
  const unavailable = Boolean(pr.readError);
  if (!view.ok && unavailable) return false;
  if (view.ok && !unavailable && JSON.stringify(pr.facts) === JSON.stringify(view.value.facts)) return true;
  const patch = view.ok ? { facts: view.value.facts, readError: '' } : { readError: view.error };
  const kept = d.store.keepPr(pr.workId, patch);
  if (!kept.ok) {
    sayPr(d, pr.workId, `${n(pr)}: could not keep GitHub status — ${kept.error.message}`);
    return false;
  }
  sayPr(d, pr.workId, view.ok
    ? `${n(pr)}: GitHub status updated · ${pr.url}`
    : `${n(pr)}: GitHub unavailable — ${view.error}; keeping the last known PR data · ${pr.url}`);
  return view.ok;
};

const sayPrState = (d: PrWatchDeps, pr: PrRow, patch: PrPatch, line: string): boolean =>
  rowSaved(d.bus, pr.workId, savePrState(d, pr, patch, line));

/** Nothing was sent: whatever stopped it is said, and the next read may try again. */
const unsent = (said: string): Result<never, MergeRefusal> => err({ said, sent: false });

/** GitHub's merge commit says what the PR changed and keeps the trailers of the exact head we merge. */
const mergePr = async (d: PrWatchDeps, pr: PrRow, target: string, permission: OwnPermission): Promise<Result<string, MergeRefusal>> => {
  const asked = commitsSeparate(d.store, pr.workId);
  if (asked.unread !== undefined) sayPr(d, pr.workId, `${n(pr)}: ${asked.unread}`);
  // A goal's task merges as its goal does, by a merge commit: the next task's branch carries this one's own commits, and a
  // squash would show them again in its PR.
  const way = await wayFor(d.cwd, { kind: isGoalId(pr.workId) || (taskIn(d.store, pr.workId)?.goalId ?? null) !== null ? 'goal' : 'task', ...asked }, { onGitHub: true });
  const args = ['pr', 'merge', String(pr.number), `--${way}`, '--match-head-commit', pr.pushed, '--repo', target];
  if (way !== 'merge') return checkedMerge(d, pr, permission, args);
  const [title, carried] = await Promise.all([
    d.gh(d.cwd, ['pr', 'view', String(pr.number), '--repo', target, '--json', 'title', '--jq', '.title']),
    carriedTrailers(git, d.cwd, `origin/${pr.base}..${pr.pushed}`),
  ]);
  if (!title.ok) return unsent(title.error);
  if (!carried.ok) return unsent(carried.error);
  const suffix = ` (#${String(pr.number)})`;
  return checkedMerge(d, pr, permission, [...args, '--subject', `${shortened(title.value, MERGE_SUBJECT_CHARS - suffix.length)}${suffix}`, '--body', carried.value.join('\n')]);
};

/** The work asked again, right before the merge is sent: steered, stopped or reopened while its card stood, it is not merged. */
const checkedMerge = async (d: PrWatchDeps, pr: PrRow, permission: OwnPermission, args: readonly string[]): Promise<Result<string, MergeRefusal>> => {
  const stands = publicationEvidence(d.store, pr.workId, pr.pushed);
  if (!stands.ok) return unsent(stands.error.message);
  const allowed = permission.current();
  return allowed.ok ? mapErr(await d.gh(d.cwd, args), (said) => ({ said, sent: true })) : unsent(allowed.error);
};

/** The red checks of this head not handed to a repair yet, filed as one. */
const repairRed = async (d: PrWatchDeps, pr: PrRow, checks: PrView['checks']): Promise<void> => {
  const fresh = checks.filter((c) => c.state === 'fail' && !pr.seen.includes(`${pr.pushed}:ci:${c.name}`));
  if (fresh.length > 0) await fileFix(d, pr, { kind: 'fix', checks: fresh, said: [], conflict: false, keys: fresh.map((c) => `${pr.pushed}:ci:${c.name}`) });
};

/** Green with its base: use the same bounded repair as GitHub's red checks. */
const greenTogether = async (d: Watching, pr: PrRow, view: PrView): Promise<boolean> => {
  const rows = await reachingAs(d.cwd, pr.workId, () => gateMerge(git, d.cwd, pr, taskIn(d.store, pr.workId)?.worktree));
  const said = (state: 'pass' | 'pending'): string => rows.filter((c) => c.state === state).map((c) => `${c.name}: ${c.tail ?? ''}`).join(' · ');
  if (said('pass') !== '') sayPr(d, pr.workId, `${n(pr)}: ${said('pass')} · ${pr.url}`);
  await repairRed(d, pr, rows);
  if (said('pending') !== '' && rows.every((c) => c.state !== 'fail')) {
    // No repair gives it packages: tried again as the install is, or as it is read otherwise.
    d.unchecked.set(pr.workId, { at: refusedMark(view), until: Date.now() + AGAIN_MS });
    const told = waitsMark(pr.pushed, 'no packages'), seen = (rowNow(d, pr) ?? pr).seen;
    sayPrState(d, pr, { state: 'waiting', fromStates: ['open', 'waiting'], seen: seen.includes(told) ? seen : [...seen, told] }, `${n(pr)} waits — ${said('pending')}. Install the project's packages in your main checkout, or check the network; Briefy tries again in ten minutes · ${pr.url}`);
  }
  return rows.every((c) => c.state === 'pass');
};

/** Never called green on nothing: a head no GitHub check ran on says so. */
const standing = (view: PrView): string => (ranOn(view) > 0 ? 'is green on the commit Briefy pushed' : 'has no GitHub check');

const mergeApproved = async (d: PrWatchDeps, pr: PrRow, o: { readonly automatic: boolean; readonly view: PrView; readonly by: Asked }): Promise<boolean> => {
  if (o.automatic && (d.publishing === undefined || ((await d.publishing.now()) === 'merge' && ranOn(o.view) > 0))) return true;
  const answer = o.automatic ? 'yours' : await d.asker.ask(`${n(pr)} ${standing(o.view)} — merge it on GitHub?`, ['merge', 'not now'], { taskId: pr.workId, kind: 'question', answeredOff: (off) => { o.by.off = off; } });
  if (answer === 'merge') return true;
  sayPr(d, pr.workId, `${n(pr)} ${standing(o.view)} — merge it when you like · ${pr.url}`);
  return false;
};

/** GitHub's no, kept on the row in its own words and by the base it was said of, so it is asked again only once that base
 *  has moved — while red CI, a conflict or a comment on this head is read and repaired as ever. */
const refusedMerge = (d: PrWatchDeps, pr: PrRow, at: { readonly view: PrView; readonly why: MergeStop }): void => {
  const now = rowNow(d, pr);
  if (now === null) return;
  // "Base branch was modified. Review and try the merge again.": once more as it stands, then as any refusal.
  const mark = refusedMark(at.view), once = `${mark}:again`;
  const kept = d.store.keepPr(pr.workId, { seen: [...now.seen, /try the merge again/iu.test(at.why.said) && !now.seen.includes(once) ? once : mark, waitsMark(pr.pushed, 'GitHub refused')] });
  if (!kept.ok) sayPr(d, pr.workId, `${n(pr)}: could not keep GitHub's refusal — ${kept.error.message}`);
  sayPrState(d, pr, { state: 'waiting', fromStates: ['open', 'waiting'] }, `${n(pr)} waits — GitHub would not merge it: ${at.why.said} · ${pr.url}`);
};

/** **Green on the head Briefy pushed.** Full-auto merges it on GitHub where you chose that (`/github merge`), and only
 *  on GitHub's own green; every other dial asks. The owner's rule is asked either way — "never merge PRs to main" stops it at the open PR — and on full-auto a rule that says "ask"
 *  refuses, because full-auto raises no cards. True once there is an outcome; until then a restart must retry
 *  through this same path. A red gate keeps its own fix/stop marks, and a network outage stays retryable. */
const ready = async (d: Watching, pr: PrRow, view: PrView): Promise<boolean> => {
  const stands = publicationEvidence(d.store, pr.workId, pr.pushed);
  if (!stands.ok) { sayPr(d, pr.workId, `${n(pr)}: ${stands.error.message}`); return false; }
  const waits = d.unchecked.get(pr.workId);
  if (waits?.at === refusedMark(view) && Date.now() < waits.until) return false;
  const automatic = d.auto(), who: Asked = {};
  // With the merge queue on, its branch moves only through the queue: a PR into it is never merged on GitHub, nor asked.
  if (await viaQueue(git, d.cwd, pr.base)) {
    return sayPrState(d, pr, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] }, `${n(pr)} ${standing(view)} — not merged: the merge queue is on, so ${pr.base} moves only through it · ${pr.url}`);
  }
  if (!(await mergeApproved(d, pr, { automatic, view, by: who }))) return true;
  const by: Pick<OwnDeps, 'unattended'> = automatic ? { unattended: true } : {};
  const mayMerge = (): Result<void, string> => unlessWhy(automatic ? cutHolds(d.store, pr.workId) : null, () => mayBriefy(by, 'merge'));
  const allowed = mayMerge();
  if (!allowed.ok) {
    sayPr(d, pr.workId, `${n(pr)} ${standing(view)} — not merged: ${allowed.error} · ${pr.url}`);
    return true;
  }
  const permission: OwnPermission = { current: () => (who.off?.() === CUT_OFF ? err(CUT_OFF) : d.auto() === automatic ? mayMerge() : err('delivery authorization changed: the automation dial moved')) };
  if (!(await greenTogether(d, pr, view))) return false;
  return sendMerge(d, pr, permission);
};

const landed = (d: PrWatchDeps, pr: PrRow, merged: Merged): Promise<boolean> => recordMergedPr(d, rowNow(d, pr) ?? pr, { briefy: true, ...merged });
/** Read once more, then sent: GitHub's own no is kept, and anything else is said and read again. */
const sendMerge = async (d: Watching, pr: PrRow, permission: OwnPermission): Promise<boolean> => {
  const again = await stillReady(d, pr);
  const captured = rowNow(d, pr);
  if (again === null || captured === null) {
    stopped(d, pr, { said: 'no merge was sent — it is not as it was read, so it is read again' });
    return false;
  }
  const merged = await dispatchMerge(d, captured, { dispatch: (target) => mergePr(d, captured, target, permission), finish: (merged) => landed(d, captured, merged), permission: permission.current });
  if (merged.ok) return true;
  if (merged.error.refused === true) refusedMerge(d, captured, { view: again, why: merged.error });
  else stopped(d, captured, merged.error);
  return false;
};

/** Why no merge stands: read again every tick, said once while it stays so (`sayPr`). */
const stopped = (d: Watching, pr: PrRow, why: MergeStop): void => {
  sayPr(d, pr.workId, `${n(pr)}: ${why.said} · ${pr.url}`);
};

/** Keep any marks written while the act was in flight. :ready means an outcome, never just a claim. */
const rememberReady = (d: PrWatchDeps, pr: PrRow): void => {
  const now = d.store.prOf(pr.workId);
  if (!now.ok || now.value === null) {
    sayPr(d, pr.workId, `${n(pr)}: could not record ready outcome — ${now.ok ? 'PR missing' : now.error.message}`);
    return;
  }
  const kept = d.store.keepPr(pr.workId, { seen: [...now.value.seen, `${pr.pushed}:ready`] });
  if (!kept.ok) sayPr(d, pr.workId, `${n(pr)}: could not record ready outcome — ${kept.error.message}`);
};

const waitsOn = (act: Extract<PrAct, { readonly kind: 'waiting' }>): string => `${act.approval ? 'is ready, waiting on approval' : 'waits'} — ${act.why}`;

const actOn = async (d: Watching, pr: PrRow, act: PrAct, view: PrView): Promise<void> => {
  switch (act.kind) {
    case 'none':
      return;
    case 'merged':
      return mergedOutside(d, pr);
    case 'closed':
      closedOutside(d, pr);
      return;
    case 'loop':
      if (view.checks.some((c) => c.state === 'fail' && act.what === `${c.name} failed`)) {
        await repairRed(d, pr, view.checks);
        return;
      }
      sayPrState(d, pr, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] }, `${n(pr)}: ${act.what} again after Briefy's fix — stopped here, it is yours · ${pr.url}`);
      return;
    case 'waiting':
      sayPrState(d, pr, { state: 'waiting', fromStates: ['open', 'waiting'], seen: [...pr.seen, waitsMark(pr.pushed, act.why)] }, `${n(pr)} ${waitsOn(act)} · ${pr.url}`);
      return;
    case 'ready':
      if (await ready(d, pr, view)) rememberReady(d, pr);
      return;
    case 'fix':
      return fileFix(d, pr, act);
  }
};

const attributedRead = async (d: PrWatchDeps, pr: PrRow, view: PrView) => view.state === 'OPEN' && view.head === pr.pushed && pr.fixing === '' && WATCHED.has(pr.state)
  ? waitingFailures(d, pr, view) : { pr, view };
const actRead = async (d: Watching, pr: PrRow, view: Result<PrView, string>): Promise<void> => {
  const now = rowNow(d, pr);
  if (now === null || !rememberRead(d, now, view) || !view.ok) return;
  const latest = rowNow(d, pr);
  if (latest === null) return;
  const attributed = await attributedRead(d, rememberCi(d, latest, view.value), view.value);
  await actOn(d, attributed.pr, decidePr(attributed.view, attributed.pr, await d.known(attributed.pr, attributed.view)), attributed.view);
};

export const createPrWatch = (given: PrWatchDeps): PrWatch => {
  const d: Watching = { ...given, ...knowing(given), unchecked: new Map() };
  const said = (error: Error): void => { log(`PR watch (${d.repo}): ${error.message}`); };
  /** PRs with a read or a card in flight: the next tick reads of them only whether the card still stands. */
  const acts = createPrActs(d.asker, said);
  const rows = (): readonly PrRow[] => valuesOf(d.store.prsOf(d.repo));
  const recovery = createPrRecovery({ ...d, rows });
  const one = async (w: Watching, pr: PrRow): Promise<void> => {
    const pending = await reconcileMerge(w, pr, (merged) => landed(w, pr, merged));
    if (pending !== null) {
      if (!pending.ok) stopped(w, pr, pending.error);
      return;
    }
    if (pr.state === 'stopped') return readStopped(w, pr);
    const view = await readPr(w.gh, w.cwd, pr.number);
    // A read that failed is a network or a login, not a verdict: the next tick reads again.
    await actRead(w, pr, view);
  };
  const readOnce = async (pr: PrRow): Promise<void> => {
    if (acts.held(pr.workId) !== null) await readUnderCard(d, acts, pr);
    else if (!acts.busy(pr.workId)) await acts.begin(pr.workId, pr.pushed, (asker) => one({ ...d, asker }, pr));
  };
  const due = readsDue();
  let ticking: Promise<void> | undefined;
  let ended = false;
  let draining: Promise<void> | undefined;
  const sweep = async (): Promise<void> => {
    await recovery.resume();
    const open = rows().filter((pr) => pr.number > 0 && !recovery.busy(pr.workId) && due(pr));
    for (let i = 0; !ended && i < open.length; i += AT_ONCE) {
      const finished = await Promise.allSettled(open.slice(i, i + AT_ONCE).map(readOnce));
      const failed = finished.find((r) => r.status === 'rejected');
      if (failed !== undefined) throw toError(failed.reason);
    }
  };
  const tick = (): Promise<void> => {
    if (ended) return Promise.resolve();
    return ticking ??= sweep().finally(() => { ticking = undefined; });
  };
  const timer = setInterval(() => { void tick().catch((error: unknown) => { said(toError(error)); }); }, d.everyMs ?? EVERY_MS);
  timer.unref();
  const stop = (): Promise<void> => {
    if (!ended) { ended = true; clearInterval(timer); recovery.stop(); acts.stop(); }
    return draining ??= (async () => {
      const finished = await Promise.allSettled([ticking, recovery.drain()]);
      for (const result of finished) if (result.status === 'rejected') log(`PR watch shutdown (${d.repo}): ${toError(result.reason).message}`);
      await acts.drain();
    })();
  };
  return { stop, drain: stop, tick, owns: (id) => acts.busy(id) || recovery.busy(id) || (!ended && rows().some((pr) => pr.workId === id && WATCHED.has(pr.state) && pr.number > 0)) };
};
