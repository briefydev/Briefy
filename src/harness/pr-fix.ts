// A PR that needs work (row 1, steps 5–6): red CI, a person's comment, a conflict with the base. The fix is a
// task like any other — a worker on the PR's own branch, held to the same gate — and when it lands Briefy pushes
// it to the PR, answers each comment on GitHub with "fixed in <sha>", and **learns**: a red check names a check
// the local gate was missing, a comment names a rule the reviewer was missing. Next time both are caught before
// the PR opens. That last part is Briefy's own; nobody else we read does it.
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { REVIEW } from '../core/budgets.js';
import { briefLine } from '../core/intent.js';
import type { Curator } from '../memory/curator.js';
import { taskRows, type PrRow, type Store, type TaskRow } from '../memory/store.js';
import type { StartTask } from '../tools/types.js';
import { parseWorkerOutput } from '../workers/report.js';
import type { Asker } from './ask.js';
import { addDeclaredCheck } from './checks.js';
import type { Gh } from './gh.js';
import { prSnapshot, sayPr, sayPrState } from './pr-open.js';
import { failureOf, type PrAct } from './pr-decide.js';
import { logTail, OWN_MARK } from './pr-read.js';
import { filmerFor, type Filmer } from './pr-video.js';
import { git } from './results.js';
import { carryTo } from './carry.js';
import { keepOrAsk } from './keep-or-ask.js';
import { MARK } from './root-cause.js';
import { escalate, priorFixes, repairLanded, rootProgress, rootRepairs } from './pr-escalate.js';
import { rowSaved } from './row-news.js';
import { repairOffline } from './pr-offline.js';
import { WATCHED } from './pr-outside.js';
import { pushFix } from './pr-repair-push.js';
import { repairReply } from './pr-repair-reply.js';
import { fileChild } from './accounting-parent.js';

export type PrFixDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly curator: Curator;
  readonly cwd: string;
  /** Full-auto acts; every other dial asks first, one card per step. */
  readonly auto: () => boolean;
  readonly start: StartTask;
  readonly gh: Gh;
};

type Fix = Extract<PrAct, { kind: 'fix' }>;
export type PrRepair = Pick<TaskRow, 'id' | 'brief' | 'summary' | 'branch' | 'base' | 'reviewOf' | 'report' | 'state'>;

/** The tracked fix owns `answering`; a sibling finishing first must leave both in hand. */
export const ownsFix = (pr: PrRow, id: string): boolean => pr.fixing === id || pr.fixing === `landing:${id}`;
const linkedFix = (pr: PrRow, id: string): boolean => ownsFix(pr, id) || rootRepairs(pr).includes(id);

const SHORT = 8;
const SAID_CHARS = 600;
/** How the fix names a command that reproduces a red check, in its report's lessons. The command is read by what it
 *  starts with — a backquote, another mark, or only a blank — never by a blank traded back and forth (row 41): a
 *  lesson of 20k blanks and two backquotes cost the square of them. The same lessons and commands. */
const CHECK_LESSON = /^check ([^:]+):\s*(?:`([^`]+)`?|([^`\s][^`]*)`?|\s`?)$/u;

/** The merged repair of main a check waited on, '' for any other. */
const waited = (c: Fix['checks'][number]): string => c.waited ?? '';

const clip = (t: string): string => (t.length <= SAID_CHARS ? t : `${t.slice(0, SAID_CHARS)}…`);

/** What the fix is told: each red check with its URL and its log's last lines, each comment in its author's own
 *  words, and the conflict — then how to name what it learnt, so the landing can keep it. */
const fixBrief = (pr: PrRow, fix: Fix, tails: ReadonlyMap<string, string>, previous: string): string => {
  const lines = [
    `Fix PR #${String(pr.number)} so it can merge. GitHub found on commit ${pr.pushed.slice(0, SHORT)}:`,
    ...(previous === '' ? [] : [`Previous fixes (do not repeat a change that left this check red):\n${previous}`]),
    ...fix.checks.flatMap((c) => [`- CI check \`${c.name}\` failed (${c.url})`, ...((tails.get(c.name) ?? '') === '' ? [] : ['  its log ends:', ...(tails.get(c.name) ?? '').split('\n').map((l) => `    ${l}`)]),
      ...(waited(c) === '' ? [] : [`  ${waited(c)}: ${pr.base} carries it and that run did not. Merge origin/${pr.base} into your checkout, where HEAD already is, before anything else; if that ends the failure, the merge is the whole fix — never check out a branch by name`])]),
    ...fix.said.map((s) => `- ${s.author} said${s.path === '' ? '' : ` on ${s.path}`}: "${clip(s.body)}"`),
    // "Into your checkout, where HEAD is": "merge into it" sent two fixes to check the PR's branch out by name, which a
    // worker may not write — the merge was made and could never be committed (proof runs 10 and 11, 2026-09-26).
    ...(fix.conflict ? [`- the branch conflicts with ${pr.base}: merge origin/${pr.base} into your checkout, where HEAD already is, and resolve every conflict — never check out a branch by name`] : []),
    ...(fix.checks.some(fromCi) ? ['For each failed CI check, find the command that reproduces it on this machine and put it in your lessons as `check <name>: <command>`.'] : []),
    ...(fix.said.length === 0 ? [] : ['If a comment teaches something to do every time, put it in your lessons as one sentence.']),
  ];
  return briefLine({ task: lines.join('\n'), constraints: ['change only what these findings require'], doneWhen: ['the change is committed where HEAD is', 'existing tests still pass'], mode: 'implement' });
};

/** Why the fix was filed, in one line for the room: `test failed · 2 comments`. */
const whyLine = (fix: Fix): string =>
  [...fix.checks.map((c) => `${c.name} failed${waited(c) === '' ? '' : ` (${waited(c)})`}`), ...(fix.said.length === 0 ? [] : [`${String(fix.said.length)} comment${fix.said.length === 1 ? '' : 's'}`]), ...(fix.conflict ? ['a conflict'] : [])].join(' · ');

/** Every key counted once more; CI repairs share the review-fix round limit. */
const tried = (pr: PrRow, keys: readonly string[]): Readonly<Record<string, number>> =>
  keys.reduce<Record<string, number>>((t, k) => ({ ...t, [failureOf(k)]: (t[failureOf(k)] ?? 0) + 1 }), { ...pr.tries });

/** On any dial but full-auto, the owner says whether to fix; a "leave it" marks the notice seen, so it is never
 *  asked again for this commit. True when the fix should be filed. */
const wanted = async (d: PrFixDeps, pr: PrRow, fix: Fix, why: string): Promise<boolean> => {
  if (d.auto()) return true;
  const answer = await d.asker.ask(`PR #${String(pr.number)}: ${why} — fix it?`, ['fix', 'leave it'], { taskId: pr.workId, kind: 'question' });
  if (answer === 'fix') return true;
  d.store.keepPr(pr.workId, { seen: [...pr.seen, ...fix.keys] });
  sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — left for you · ${pr.url}`);
  return false;
};

/** Each red check's log tail, read before the brief is written. */
const tailsOf = async (d: PrFixDeps, checks: Fix['checks']): Promise<ReadonlyMap<string, string>> => {
  const tails = new Map<string, string>();
  for (const c of checks) tails.set(c.name, c.failure?.tail ?? await logTail(d.gh, d.cwd, c));
  return tails;
};

const requireLogs = (fix: Fix, tails: ReadonlyMap<string, string>): void => {
  const missing = fix.checks.find((c) => (tails.get(c.name) ?? '').trim() === '');
  if (missing !== undefined) throw new Error(`failed-job log unavailable for ${missing.name} (${missing.url})`);
};

const previousFixes = async (d: PrFixDeps, pr: PrRow): Promise<string> => {
  const previous = priorFixes(pr);
  // Rows made before completed-fix marks existed still have the pushed fix as their evidence.
  if (previous.length === 0) {
    const shown = await git(d.cwd, ['show', '--stat', '--format=fuller', pr.pushed]);
    if (!shown.ok) throw new Error(`could not read the previous fix: ${shown.error}`);
    return shown.value.trim();
  }
  const lines: string[] = [];
  for (const fix of previous) {
    const diff = await git(d.cwd, ['diff', '--stat', fix.before, fix.sha]);
    if (!diff.ok) throw new Error(`could not read fix #${fix.id}: ${diff.error}`);
    lines.push(`Fix #${fix.id}, commit ${fix.sha}:\n${diff.value.trim() || 'No file changes.'}`);
  }
  return lines.join('\n');
};

/** The same task creation, ownership and branch for an ordinary repair and its root-cause successor. */
const startFix = (d: PrFixDeps, pr: PrRow, brief: string, patch: Partial<PrRow> | null = {}): Result<string, Error> => {
  // The repair spends the request of the work that opened the PR (`accounting-parent.ts fileChild`).
  const filed = fileChild(d.store, { id: pr.workId, repo: pr.repo }, () => d.store.addTask(brief, 'implement'));
  if (!filed.ok) return filed;
  d.store.updateTask(filed.value, { reviewOf: pr.workId, repo: pr.repo, base: pr.pushed });
  if (patch !== null) d.store.keepPr(pr.workId, { ...patch, fixing: filed.value });
  d.bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null });
  d.start(filed.value, brief, 'implement', { from: pr.branch });
  return filed;
};

/** A failed escalation ends bounded repairs; earlier evidence failures can retry on the next read. */
const repairError = (d: PrFixDeps, pr: PrRow, why: string, failure: { readonly capped: boolean; readonly error: unknown }): void => {
  const { capped, error } = failure;
  if (capped && !rowSaved(d.bus, pr.workId, d.store.keepPr(pr.workId, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] }))) return;
  const current = d.store.prOf(pr.workId);
  const seen = current.ok && current.value !== null ? current.value.seen : pr.seen;
  if (seen.includes(`${pr.pushed}:repair-error:${String(error)}`)) return;
  d.store.keepPr(pr.workId, { seen: [...seen, `${pr.pushed}:repair-error:${String(error)}`] });
  sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — ${capped ? 'stopped at the repair bound — root-cause filing failed' : 'repair could not proceed'}: ${error instanceof Error ? error.message : String(error)}`);
};

/** The card and the logs take their time: a PR stopped, closed, moved or under repair meanwhile is asked nothing more. */
const stillAsked = (d: PrFixDeps, pr: PrRow): boolean => {
  const now = prSnapshot(d.store, pr.workId);
  if (WATCHED.has(now.state) && now.pushed === pr.pushed && now.fixing === '') return true;
  sayPr(d, pr.workId, `PR #${String(pr.number)} changed before its repair — no repair was filed · ${pr.url}`);
  return false;
};

/** A repair told to merge the base starts from that base or not at all: a fetch that failed is made again on the next look. */
const baseIn = async (d: PrFixDeps, pr: PrRow, fix: Fix, why: string): Promise<boolean> => {
  if (fix.checks.every((c) => waited(c) === '')) return true;
  const fetched = await git(d.cwd, ['fetch', 'origin', pr.base]);
  if (!fetched.ok) repairError(d, pr, why, { capped: false, error: `could not fetch ${pr.base} — ${fetched.error}` });
  return fetched.ok;
};

/** **File the fix** — on full-auto at once, on every other dial when the owner says so. */
export const fileFix = async (d: PrFixDeps, pr: PrRow, fix: Fix): Promise<void> => {
  const why = whyLine(fix);
  if (!(await baseIn(d, pr, fix, why))) return;
  if (!(await wanted(d, pr, fix, why))) return;
  if (fix.conflict) await git(d.cwd, ['fetch', 'origin', pr.base]);
  const tails = await tailsOf(d, fix.checks);
  const capped = fix.checks.some((c) => (pr.tries[`ci:${c.name}`] ?? 0) >= REVIEW.fixRounds);
  let previous = '';
  try {
    if (fix.checks.some((c) => (pr.tries[`ci:${c.name}`] ?? 0) > 0)) {
      if (!capped) requireLogs(fix, tails);
      previous = await previousFixes(d, pr);
    }
    if (!stillAsked(d, pr)) return;
    if (capped) {
      await escalate({ ...d, file: (brief) => startFix(d, pr, brief, null) }, pr, fix.checks, { tails, previous });
      return;
    }
  } catch (error) {
    repairError(d, pr, why, { capped, error });
    return;
  }
  const brief = fixBrief(pr, fix, tails, previous);
  const filed = startFix(d, pr, brief, { seen: [...pr.seen, ...fix.keys], tries: tried(pr, fix.keys), answering: fix.said.map((s) => ({ key: s.key, thread: s.thread })) });
  if (!filed.ok) {
    sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — the fix could not be filed: ${filed.error.message}`);
    return;
  }
  sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — fixing it in #${filed.value}`);
};

/** The lessons a fix's report gives, trimmed; none from a report that cannot be read. */
const lessonsOf = (fix: PrRepair): readonly string[] => {
  const report = parseWorkerOutput(fix.report ?? '');
  return report?.kind === 'report' ? report.lessons.map((l) => l.trim()) : [];
};

/** A check GitHub ran, not one Briefy ran itself on the merge (`pr-gate.ts`): only CI can teach the local gate a check
 *  it lacks. The live demo of 2026-09-26 declared the gate's own `lint (merged with main)` as `npm ci && npm run lint`. */
const fromCi = (c: { readonly tail?: string }): boolean => c.tail === undefined;
const OURS = /\(merged with [^)]+\)$/u;
/** The gate runs jailed with no network: a command that installs could never pass there, and would fail every PR. */
const INSTALLS = /\b(?:npm|pnpm|yarn|bun)\s+(?:ci|install|i|add)\b|\bpip\s+install\b/u;

/** Each `check <name>: <command>` the fix named: a check CI ran that the local gate did not. */
const checksTaught = (lessons: readonly string[]): readonly { readonly name: string; readonly run: string }[] =>
  lessons.flatMap((l) => {
    const m = CHECK_LESSON.exec(l);
    const taught = m === null ? null : { name: (m[1] ?? '').trim(), run: (m[2] ?? m[3] ?? '').trim() };
    return taught === null || OURS.test(taught.name) || INSTALLS.test(taught.run) ? [] : [taught];
  });

/** **What the fix taught** — every check it named for red CI, and, where it answered a person, the one rule it
 *  drew from them — kept on full-auto, offered on every other dial. */
const learn = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<readonly string[]> => {
  const lessons = lessonsOf(fix);
  const n = `PR #${String(pr.number)}`;
  const learnt: string[] = [];
  for (const text of lessons) {
    const kept = d.curator.propose({ text, kind: 'project', tags: [`github:pr-${String(pr.number)}`], source: `task:${fix.id}`, provenance: 'worker', confidence: 0.5 });
    if (!kept.ok) throw new Error(kept.error);
  }
  // Automatic storage is not owner endorsement of a claim, command or permanent rule.
  if (d.auto()) return learnt;
  for (const c of checksTaught(lessons)) {
    const said = await keepOrAsk(d, { question: `${n}: CI's ${c.name} was missing from the local gate. Run \`${c.run}\` before every PR?`, taskId: pr.workId }, () => addDeclaredCheck(d.cwd, c));
    if (said !== null) learnt.push(said);
  }
  const rule = pr.answering.length === 0 ? undefined : lessons.find((l) => !CHECK_LESSON.test(l));
  if (rule === undefined) return learnt;
  const said = await keepOrAsk(d, { question: `${n}: a reviewer on GitHub taught this. Keep it as a standing line?\n  ${rule}`, taskId: pr.workId }, () => {
    const kept = d.curator.propose({ text: rule, kind: 'feedback', tags: [], source: `github:pr-${String(pr.number)}`, provenance: 'user', confidence: 1 });
    return Promise.resolve(kept.ok ? ok(`kept as a rule: ${rule}`) : err(kept.error));
  });
  return said === null ? learnt : [...learnt, said];
};

/** The filmer, where the fix can be filmed and the owner wants it: a change the app runs, by itself on full-auto
 *  and on a card otherwise. Why not is said unless it is only that there is nothing to see. */
const filmsFix = async (d: PrFixDeps, pr: PrRow, n: string, was: string): Promise<Filmer | null> => {
  const f = filmerFor(pr.repo);
  const why = f === null || was === '' ? 'nothing to see' : await f.why(pr.pushed, was);
  if (f === null || why !== '') {
    if (!why.startsWith('nothing to see')) sayPr(d, pr.workId, `${n} — no video: ${why}`);
    return null;
  }
  if (d.auto()) return f;
  return (await d.asker.ask(`${n}: post a before/after video of the fix on the PR?`, ['with video', 'without'], { taskId: pr.workId, kind: 'question' })) === 'with video' ? f : null;
};

/** **A fix is filmed too** (step 10; the owner: "whenever there is something runnable in the task"): the PR as it
 *  was and as the fix left it, made the way the PR's own video is — by itself on full-auto, on a card otherwise —
 *  and posted as one comment under Briefy's mark, so the watch never reads it as a reviewer's. */
const filmFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair, was: string): Promise<void> => {
  const n = `PR #${String(pr.number)}: fix #${fix.id}`;
  const f = await filmsFix(d, pr, n, was);
  if (f === null) return;
  const took = await f.take({ id: fix.id, branch: pr.pushed, base: was, line: fix.summary === '' ? `the fix for PR #${String(pr.number)}` : fix.summary });
  if (!took.ok) {
    sayPr(d, pr.workId, `${n} — no video: ${took.error}`);
    return;
  }
  const body = [`Fix #${fix.id} (${pr.pushed.slice(0, SHORT)}), before and after.`, took.value.section, OWN_MARK].join('\n\n');
  const posted = await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', body, ...took.value.attach]);
  await took.value.drop();
  sayPr(d, pr.workId, `${n} — ${posted.ok ? `${took.value.line} posted · ${pr.url}` : `the video did not post: ${posted.error.split('\n')[0] ?? ''}`}`);
};

/** The checkout of the work a PR carries: a task's, or a goal's. */
const checkoutOf = (store: Store, id: string): string | null => {
  const goals = store.goals();
  return taskRows(store).find((r) => r.id === id)?.worktree ?? (goals.ok ? (goals.value.find((g) => g.id === id)?.worktree ?? null) : null);
};

/** **The fix landed**: push it to the PR, answer each comment, learn, film it, and hand the PR back to the watch. */
const recordFix = (d: PrFixDeps, pr: PrRow, fix: PrRepair, { sha, was, owned, line }: { readonly sha: string; readonly was: string; readonly owned: boolean; readonly line: string }): boolean => {
  const row = prSnapshot(d.store, pr.workId);
  if (repairLanded(row, fix.id)) return false;
  if (row.branch !== pr.branch || row.pushed !== pr.pushed) throw new Error('PR changed while recording its repair');
  return rowSaved(d.bus, pr.workId, sayPrState(d, row, {
    pushed: sha, seen: [...row.seen.filter((key) => !key.startsWith(`publishing:${fix.id}:`)), `fix:${fix.id}:${was}:${sha}`],
    ...(owned ? { fixing: '', answering: [], ...(fix.brief.includes(MARK) ? { state: 'open', fromStates: ['waiting', 'stopped', 'open'] } : {}) } : {}),
    ...rootProgress(row, fix.id),
  }, line));
};

const repairLine = (pr: PrRow, fix: PrRepair, sha: string, replied: number): string =>
  [`PR #${String(pr.number)}: pushed fix #${fix.id} (${sha.slice(0, SHORT)})`, ...(replied === 0 ? [] : [`replied on ${String(replied)} comment${replied === 1 ? '' : 's'}`])].join(' · ');

const beforeFix = (pr: PrRow, id: string): string => pr.seen.find((mark) => mark.startsWith(`publishing:${id}:`))?.split(':')[2] ?? pr.pushed;

/** How often a push is sent while its remote answers the read before it: a hook's refusal may speak of a network too. */
const PUSH_ATTEMPTS = 20;
/** Whether what failed is tried again: a read always, as any outage; a push, counted on the row, so many times. */
const triesAgain = (d: PrFixDeps, pr: PrRow, id: string, error: string): boolean => {
  if (!error.startsWith('push failed:') || !repairOffline(error)) return repairOffline(error);
  const key = `push:${id}`, { tries } = prSnapshot(d.store, pr.workId), sent = (tries[key] ?? 0) + 1;
  return sent <= PUSH_ATTEMPTS && d.store.keepPr(pr.workId, { tries: { ...tries, [key]: sent } }).ok;
};

export const landFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<void> => {
  const n = `PR #${String(pr.number)}`;
  if (repairLanded(pr, fix.id)) return;
  const owned = ownsFix(pr, fix.id);
  const answering = owned ? pr.answering : [];
  const pushed = await pushFix(d, pr, fix);
  if (!pushed.ok) {
    if (triesAgain(d, pr, fix.id, pushed.error)) throw new Error(pushed.error);
    const current = prSnapshot(d.store, pr.workId);
    rowSaved(d.bus, pr.workId, sayPrState(d, current, { seen: current.seen.filter((mark) => !mark.startsWith(`publishing:${fix.id}:`)), ...(linkedFix(current, fix.id) ? { fixing: '' } : {}), state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] },
      `${n}: fix #${fix.id} did not push — ${pushed.error} · stopped here, it is yours · ${pr.url}`));
    return;
  }
  const sha = pushed.value;
  const was = beforeFix(prSnapshot(d.store, pr.workId), fix.id);
  // The task's own branch follows — its checkout with it (`carry.ts`) — so a later `/pr` pushes forward and never behind.
  await carryTo(d.cwd, { worktree: checkoutOf(d.store, pr.workId), branch: pr.branch }, sha);
  let replied = 0;
  for (const a of answering) if (await repairReply(d, pr, a, { id: fix.id, sha })) replied += 1;
  const line = repairLine(pr, fix, sha, replied);
  if (!recordFix(d, pr, fix, { sha, was, owned, line })) return;
  const learnt = await learn(d, { ...pr, answering }, fix);
  if (learnt.length > 0) sayPr(d, pr.workId, [line, ...learnt].join(' · '));
  await filmFix(d, { ...pr, pushed: sha }, fix, was);
};

/** The fix could not finish: the PR is the owner's now, said once. */
export const failedFix = (d: PrFixDeps, pr: PrRow, fix: PrRepair): void => {
  const mark = `fix-failed:${fix.id}`;
  if (pr.seen.includes(mark)) return;
  rowSaved(d.bus, pr.workId, sayPrState(d, pr, { seen: [...pr.seen, mark], ...(linkedFix(pr, fix.id) ? { fixing: '' } : {}), state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] },
    `PR #${String(pr.number)}: fix #${fix.id} ${fix.state} — stopped here, it is yours · ${pr.url}`));
};

