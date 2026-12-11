// **The watch** (row 1, step 4): every open PR Briefy made is read about every 30 s, a few at a time, through the
// developer's own `gh` login, and what the read asks for is done — a fix filed for red CI, a comment or a
// conflict; the fix pushed and answered when it lands; the PR marked merged when GitHub merged it; and on
// full-auto, merged by Briefy itself when CI is green on the exact commit it pushed: read once more right before the merge
// is sent, and never while a CI has yet to say anything of that commit. The repo's own branch protection always wins: a PR
// it holds is "ready, waiting on approval", said once, never gone around.
//
// Full-auto does every step on its own and logs it; every other dial asks one card per step. The owner's own
// words win over both, through the same judge every act of Briefy's goes through (P11).
import { declaredIdentity } from './checks.js'; import type { PublishingDoor } from '../core/config.js';
import type { PrPatch } from '../memory/store-prs.js';
import type { PrRow } from '../memory/store.js';
import { captureOwnPermission, type OwnPermission } from './judge.js';
import { decidePr, ranOn, refusedMark, waitsMark, type PrAct } from './pr-decide.js';
import { knowing, rememberCi, rowNow, stillReady, type Knowing, type PrKnownDeps } from './pr-known.js';
import { fileFix } from './pr-fix.js';
import { sayPr, sayPrState as savePrState } from './pr-open.js';
import { OWN_MARK, readFailures, readPr, type InfrastructureRun, type PrView } from './pr-read.js';
import { err, mapErr, toError, type Result } from '../core/result.js';
import { checkPublication, publicationBinding, type PublicationIntent } from './pr-publication.js';
import { dispatchMerge, reconcileMerge, type MergeRefusal, type MergeStop } from './pr-merge.js';
import { recordMergedPr } from './pr-merge-landed.js';
import { closedOutside, mergedOutside, readStopped, readsDue, readUnderCard, WATCHED } from './pr-outside.js';
import { gateMerge } from './pr-gate.js';
import { git } from './results.js';
import { viaQueue } from './merge-queue.js';
import { taskIn } from '../memory/store.js';
import { carriedTrailers } from './merge-into.js';
import { wholeSubject } from '../core/phrase.js';
import { attributePrFailures, repairChecks } from './pr-attribution.js';
import { createPrRecovery } from './pr-recovery.js';
import { createPrActs } from './pr-cards.js';
import { log } from '../core/log.js';
import { rowSaved } from './row-news.js';

export type PrWatchDeps = PrKnownDeps & { readonly everyMs?: number; /** This folder's `/github` word; absent (a test's), full-auto merges as before. */ readonly publishing?: PublishingDoor };
type Watching = PrWatchDeps & Knowing;
export type PrWatch = { /** A read/repair in flight or an open row queued for this watch's next tick. */ readonly owns: (workId: string) => boolean; /** Stop admission immediately, then settle the active tick and repair publications. */ readonly stop: () => Promise<void>; readonly drain: () => Promise<void>; /** One pass now — what the timer does, for a test or an eval. */ readonly tick: () => Promise<void> };

const EVERY_MS = 30_000;
const MERGE_SUBJECT_CHARS = 60;
/** How many PRs are read at once: a board with twenty open PRs must not fire twenty `gh` calls in one breath. */
const AT_ONCE = 3;
const INFRA_WAIT_MS = 60_000;
const INFRA_ATTEMPTS = 3;

const n = (pr: PrRow): string => `PR #${String(pr.number)}`;

const retryDue = (run: InfrastructureRun, deadline: number): boolean => !run.pending && Number.isSafeInteger(deadline) && Date.now() >= deadline;

/** Unreadable-log waits share the outside-service budget, without rerunning jobs whose cause is unknown. */
const waitForService = async (d: PrWatchDeps, pr: PrRow, run: InfrastructureRun, unreadable = false): Promise<PrRow> => {
  let current = pr;
  const key = `${pr.pushed}:infra:${run.id}`;
  const after = `${key}:after:`;
  const keep = (seen: readonly string[], tries = current.tries): boolean => {
    const kept = d.store.keepPr(pr.workId, { seen, tries });
    if (!kept.ok) {
      sayPr(d, pr.workId, `${n(pr)}: could not keep outside-service retry — ${kept.error.message}`);
      return false;
    }
    current = { ...current, seen, tries };
    return true;
  };
  const postpone = (tries = current.tries): boolean =>
    keep([...current.seen.filter((mark) => !mark.startsWith(after)), `${after}${String(Date.now() + INFRA_WAIT_MS)}`], tries);
  const notice = async (mark: string, words: string): Promise<boolean> => {
    if (unreadable || current.seen.includes(mark)) return true;
    const posted = await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', `${words} ${OWN_MARK}`]);
    if (!posted.ok) {
      sayPr(d, pr.workId, `${n(pr)}: could not post outside-service wait — ${posted.error}`);
      return false;
    }
    if (!keep([...current.seen, mark])) return false;
    sayPr(d, pr.workId, `${n(pr)}: ${words} · ${pr.url}`);
    return true;
  };
  const retry = async (): Promise<PrRow> => {
    const attempts = current.tries[key] ?? 0;
    if (attempts >= INFRA_ATTEMPTS) {
      await notice(`${key}:limit`, `CI run ${run.id} is still waiting on an outside service; automatic retries exhausted (${String(INFRA_ATTEMPTS)} attempts).`);
      return current;
    }
    // Reserve before the command: a crash or a refused rerun must never create an unbounded loop.
    if (!postpone({ ...current.tries, [key]: attempts + 1 })) return current;
    if (unreadable) return current;
    const rerun = await d.gh(d.cwd, ['run', 'rerun', run.id, '--failed']);
    sayPr(d, pr.workId, rerun.ok
      ? `${n(pr)}: reran failed jobs in CI run ${run.id} (${String(attempts + 1)}/${String(INFRA_ATTEMPTS)}) · ${pr.url}`
      : `${n(pr)}: could not rerun failed jobs in CI run ${run.id} — ${rerun.error}`);
    return current;
  };
  const deadline = Number(current.seen.find((mark) => mark.startsWith(after))?.slice(after.length));
  if (!Number.isSafeInteger(deadline) && !postpone()) return current;
  if (!(await notice(`${key}:notice`, `CI run ${run.id} is waiting on an outside service. Briefy waits one minute, then reruns only failed jobs, up to ${String(INFRA_ATTEMPTS)} times.`))) return current;
  return retryDue(run, deadline) ? retry() : current;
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
  for (const run of failures.runs) current = await waitForService(d, current, run);
  for (const id of new Set(failures.unreadable.map((c) => c.run))) current = await waitForService(d, current, { id, pending: false }, true);
  const checks = failures.checks.map((check) => failures.unreadable.find((c) =>
    c.check.name === check.name && (current.tries[`${pr.pushed}:infra:${c.run}`] ?? 0) >= INFRA_ATTEMPTS)?.check ?? check);
  const attributed = await attributePrFailures(d, current, checks);
  return { pr: attributed.pr, view: { ...view, checks: attributed.checks } };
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

/** **A goal whose tasks went out as their own PRs is merged with the last of them** (2026-09-25, one PR per task):
 *  GitHub merged every one, so the record is this file's, as a goal PR's merge is (`landed`). `into`: the base they went
 *  into, '' where none is kept. */
export const mergedApart = (d: { readonly store: PrWatchDeps['store']; readonly bus: PrWatchDeps['bus'] }, goalId: string, branch: string, into = ''): void => {
  const row = d.store.goal(goalId);
  if (!row.ok || row.value === null || row.value.state === 'merged') return;
  rowSaved(d.bus, goalId, d.store.writeRowEvent(
    { kind: 'goal', id: goalId, expectedState: row.value.state, patch: { state: 'merged', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed', 'dropped'] } },
    { type: 'goal.merged', goalId, branch, ...(into === '' ? {} : { into }), repo: row.value.repo ?? '', at: Date.now() }, d.bus.inject,
  ));
};

/** A goal's task merges with a merge commit, never squashed (2026-09-25, one PR per task): the next task's branch
 *  was cut from the goal branch and carries this task's own commits, so a squash would show them again in its PR. */
const wayOf = (d: PrWatchDeps, pr: PrRow): 'merge' | 'squash' => {
  if (pr.workId.startsWith('g')) return 'merge';
  return (taskIn(d.store, pr.workId)?.goalId ?? null) === null ? 'squash' : 'merge';
};

/** Nothing was sent: whatever stopped it is said, and the next read may try again. */
const unsent = (said: string): Result<never, MergeRefusal> => err({ said, sent: false });

/** GitHub's merge commit says what the PR changed and keeps the trailers of the exact head we merge. */
const mergePr = async (d: PrWatchDeps, pr: PrRow, intent: PublicationIntent, permission: OwnPermission): Promise<Result<string, MergeRefusal>> => {
  const way = (await declaredIdentity(d.cwd)).merge ?? wayOf(d, pr);
  const args = ['pr', 'merge', String(pr.number), `--${way}`, '--match-head-commit', intent.sha, '--repo', intent.target];
  if (way !== 'merge') return checkedMerge(d, pr, { intent, permission }, args);
  const [title, carried] = await Promise.all([
    d.gh(d.cwd, ['pr', 'view', String(pr.number), '--repo', intent.target, '--json', 'title', '--jq', '.title']),
    carriedTrailers(git, d.cwd, `origin/${pr.base}..${pr.pushed}`),
  ]);
  if (!title.ok) return unsent(title.error);
  if (!carried.ok) return unsent(carried.error);
  const suffix = ` (#${String(pr.number)})`;
  return checkedMerge(d, pr, { intent, permission }, [...args, '--subject', `${wholeSubject(title.value, MERGE_SUBJECT_CHARS - suffix.length)}${suffix}`, '--body', carried.value.join('\n')]);
};

const checkedMerge = async (d: PrWatchDeps, pr: PrRow, at: { readonly intent: PublicationIntent; readonly permission: OwnPermission }, args: readonly string[]): Promise<Result<string, MergeRefusal>> => {
  const checked = await checkPublication(d.store, d.cwd, at.intent, pr);
  if (!checked.ok) return unsent(checked.error);
  const allowed = at.permission.current();
  return allowed.ok ? mapErr(await d.gh(d.cwd, args), (said) => ({ said, sent: true })) : unsent(allowed.error);
};

/** Green with its base: use the same bounded repair and escalation as GitHub's red checks. */
const greenTogether = async (d: PrWatchDeps, pr: PrRow): Promise<boolean> => {
  const red = await gateMerge(git, d.cwd, pr);
  if (red.length === 0) return true;
  await repairChecks(d, pr, red);
  return false;
};

/** Never called green on nothing: a head no GitHub check ran on says so. */
const standing = (view: PrView): string => (ranOn(view) > 0 ? 'is green on the commit Briefy pushed' : 'has no GitHub check');

const mergeApproved = async (d: PrWatchDeps, pr: PrRow, o: { readonly automatic: boolean; readonly view: PrView }): Promise<boolean> => {
  if (o.automatic && (d.publishing === undefined || ((await d.publishing.now()) === 'merge' && ranOn(o.view) > 0))) return true;
  const answer = o.automatic ? 'yours' : await d.asker.ask(`${n(pr)} ${standing(o.view)} — merge it on GitHub?`, ['merge', 'not now'], { taskId: pr.workId, kind: 'question' });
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
  const binding = publicationBinding(d.store, d.cwd, pr);
  if (!binding.ok) { sayPr(d, pr.workId, `${n(pr)}: ${binding.error.message}`); return false; }
  const automatic = d.auto();
  // With the merge queue on, its branch moves only through the queue: a PR into it is never merged on GitHub, nor asked.
  if (await viaQueue(git, d.cwd, pr.base)) {
    return sayPrState(d, pr, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] }, `${n(pr)} ${standing(view)} — not merged: the merge queue is on, so ${pr.base} moves only through it · ${pr.url}`);
  }
  if (!(await mergeApproved(d, pr, { automatic, view }))) return true;
  const allowed = await captureOwnPermission(automatic ? { store: d.store, unattended: true } : { store: d.store, asker: d.asker }, 'merge', `PR #${String(pr.number)} into ${pr.base}`);
  if (!allowed.ok) {
    sayPr(d, pr.workId, `${n(pr)} ${standing(view)} — not merged: ${allowed.error} · ${pr.url}`);
    return true;
  }
  const permission: OwnPermission = { current: () => d.auto() === automatic ? allowed.value.current() : err('delivery authorization changed: the automation dial moved') };
  if (!(await greenTogether(d, pr))) return false;
  return sendMerge(d, pr, { binding: binding.value, permission });
};

/** Read once more, then sent: GitHub's own no is kept, and anything else is said and read again. */
const sendMerge = async (d: Watching, pr: PrRow, o: { readonly binding: string; readonly permission: OwnPermission }): Promise<boolean> => {
  const again = await stillReady(d, pr);
  const captured = rowNow(d, pr);
  if (again === null || captured === null) {
    stopped(d, pr, { said: 'no merge was sent — it is not as it was read, so it is read again' });
    return false;
  }
  const merged = await dispatchMerge(d, captured, { binding: o.binding, dispatch: (intent) => mergePr(d, captured, intent, o.permission), finish: (intent) => recordMergedPr(d, captured, { briefy: true, intent }), permission: o.permission.current });
  if (merged.ok) return true;
  if (merged.error.refused === true) refusedMerge(d, captured, { view: again, why: merged.error });
  else stopped(d, captured, merged.error);
  return false;
};

/** Why no merge stands, said once while it stays so: it is read again every tick. */
const stopped = (d: Watching, pr: PrRow, why: MergeStop): void => {
  if (d.once(`${pr.workId}@${pr.pushed}: ${why.said}`)) sayPr(d, pr.workId, `${n(pr)}: ${why.said} · ${pr.url}`);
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
        await repairChecks(d, pr, view.checks);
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
  const d: Watching = { ...given, ...knowing(given) };
  const said = (error: Error): void => { log(`PR watch (${d.repo}): ${error.message}`); };
  /** PRs with a read or a card in flight: the next tick reads of them only whether the card still stands. */
  const acts = createPrActs(d.asker, said);
  const rows = (): readonly PrRow[] => {
    const all = d.store.prsOf(d.repo);
    return all.ok ? all.value : [];
  };
  const recovery = createPrRecovery({ ...d, rows });
  const one = async (w: Watching, pr: PrRow): Promise<void> => {
    const pending = await reconcileMerge(w, pr, (intent) => recordMergedPr(w, pr, { briefy: true, intent }));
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
