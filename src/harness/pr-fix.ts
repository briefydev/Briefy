// A PR that needs work (row 1, steps 5–6): red CI, a person's comment, a conflict with the base. The fix is a
// task like any other — a worker on the PR's own branch, held to the same gate — and when it lands Briefy pushes
// it to the PR, answers each comment on GitHub with "fixed in <sha>", and **learns**: a red check names a check
// the local gate was missing, a comment names a rule the reviewer was missing. Next time both are caught before
// the PR opens. That last part is Briefy's own; nobody else we read does it.
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { REVIEW } from '../core/budgets.js'; import { fitted } from '../core/fit.js';
import { briefLine } from '../core/intent.js';
import type { Curator } from '../memory/curator.js'; import { GITHUB } from '../memory/kinds.js';
import { taskIn, taskRows, type PrRow, type Store, type TaskRow } from '../memory/store.js';
import { byPhone, filedAs, type Origin } from '../memory/work-origin.js';
import { lastAnswer } from '../memory/phone-cut.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { isOff, type Asked } from '../core/cut-off.js';
import type { StartTask } from '../tools/types.js';
import { parseWorkerOutput } from '../workers/report.js';
import { cardId, type Asker } from './ask.js';
import { addDeclaredCheck } from './checks.js';
import type { Gh } from './gh.js';
import { prSnapshot, sayPr, sayPrState } from './pr-open.js';
import { cutHolds } from './merge-wait.js';
import { failureOf, type PrAct } from './pr-decide.js';
import { logTail, OWN_MARK, restOf, type PrSaid } from './pr-read.js';
import { git } from './results.js';
import { carryTo } from './carry.js';
import { keepOrAsk } from './keep-or-ask.js';
import { rowSaved } from './task-row.js';
import type { Net } from './offline.js';
import { RepairWaits } from './pr-repair-error.js';
import { afterRemote, hostUrl } from './pr-offline.js';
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
  /** How the PR's host is asked whether it answers; a test seam. */
  readonly net?: Net;
};

type Fix = Extract<PrAct, { kind: 'fix' }>;
export type PrRepair = Pick<TaskRow, 'id' | 'brief' | 'summary' | 'branch' | 'base' | 'reviewOf' | 'report' | 'state'>;

/** The tracked fix owns `answering`; a sibling finishing first must leave both in hand. */
export const ownsFix = (pr: PrRow, id: string): boolean => pr.fixing === id || pr.fixing === `landing:${id}`;
export const repairLanded = (pr: PrRow, id: string): boolean => pr.seen.some((key) => key.startsWith(`fix:${id}:`));
/** The fixes already pushed to this PR, each with the commits it went between. */
const priorFixes = (pr: PrRow): readonly { readonly id: string; readonly before: string; readonly sha: string }[] =>
  pr.seen.flatMap((key) => {
    const match = /^fix:(\d+):([0-9a-f]{40}):([0-9a-f]{40})$/u.exec(key);
    return match === null ? [] : [{ id: match[1] ?? '', before: match[2] ?? '', sha: match[3] ?? '' }];
  });

const SHORT = 8;
const SAID_CHARS = 6_000; // of one comment; past it the fix is told how to read the rest
/** How the fix names a command that reproduces a red check, in its report's lessons. The command is read by what it
 *  starts with — a backquote, another mark, or only a blank — never by a blank traded back and forth (row 41): a
 *  lesson of 20k blanks and two backquotes cost the square of them. The same lessons and commands. */
const CHECK_LESSON = /^check ([^:]+):\s*(?:`([^`]+)`?|([^`\s][^`]*)`?|\s`?)$/u;

const listOf = (s: PrSaid, n: string): string => (s.thread !== '' ? `pulls/${n}/comments` : s.key.startsWith('review:') ? `pulls/${n}/reviews` : `issues/${n}/comments`); const bodyOf = (pr: PrRow, s: PrSaid): string => fitted(s.body, SAID_CHARS, () => `the rest: ${restOf(listOf(s, String(pr.number)))}`);

/** What the fix is told: each red check with its URL and its log's last lines, each comment in its author's own
 *  words, and the conflict — then how to name what it learnt, so the landing can keep it. */
const fixBrief = (pr: PrRow, fix: Fix, tails: ReadonlyMap<string, string>, previous: string): string => {
  const lines = [
    `Fix PR #${String(pr.number)} so it can merge. GitHub found on commit ${pr.pushed.slice(0, SHORT)}:`,
    ...(previous === '' ? [] : [`Previous fixes (do not repeat a change that left this check red):\n${previous}`]),
    ...fix.checks.flatMap((c) => [`- CI check \`${c.name}\` failed (${c.url})`, ...((tails.get(c.name) ?? '') === '' ? [] : ['  its log ends:', ...(tails.get(c.name) ?? '').split('\n').map((l) => `    ${l}`)])]),
    ...fix.said.map((s) => `- ${s.author} said${s.path === '' ? '' : ` on ${s.path}`}: "${bodyOf(pr, s)}"`),
    // "Into your checkout, where HEAD is": "merge into it" sent two fixes to check the PR's branch out by name, which a
    // worker may not write — the merge was made and could never be committed (proof runs 10 and 11, 2026-09-26).
    ...(fix.conflict ? [`- the branch conflicts with ${pr.base}: merge origin/${pr.base} into your checkout, where HEAD already is, and resolve every conflict — never check out a branch by name`] : []),
    ...(fix.checks.some(fromCi) ? ['For each failed CI check, find the command that reproduces it on this machine and put it in your lessons as `check <name>: <command>`.'] : []),
    ...(fix.said.length === 0 ? [] : ['If a comment teaches something to do every time, put it in your lessons as one sentence.']),
  ];
  return briefLine({ task: lines.join('\n'), constraints: ['fix the cause of these findings, wherever in the code it is; change nothing they do not need'], doneWhen: ['the change is committed where HEAD is', 'existing tests still pass'], mode: 'implement' });
};

/** Why the fix was filed, in one line for the room: `test failed · 2 comments`. A red CI run is offered its rerun, for
 *  a cause outside the code that only the owner can tell. */
const whyLine = (fix: Fix): string =>
  [...fix.checks.map((c) => `${c.name} failed${(c.failure?.run ?? '') === '' ? '' : ` (to rerun it: gh run rerun ${c.failure?.run ?? ''} --failed)`}`), ...(fix.said.length === 0 ? [] : [`${String(fix.said.length)} comment${fix.said.length === 1 ? '' : 's'}`]), ...(fix.conflict ? ['a conflict'] : [])].join(' · ');

/** Every key counted once more; CI repairs share the review-fix round limit. */
const tried = (pr: PrRow, keys: readonly string[]): Readonly<Record<string, number>> =>
  keys.reduce<Record<string, number>>((t, k) => ({ ...t, [failureOf(k)]: (t[failureOf(k)] ?? 0) + 1 }), { ...pr.tries });

/** Whose word a fix rests on. `phone`: a phone's, or nobody's where the work itself is a phone's. */
type Word = Asked & { readonly phone: boolean };
/** On any dial but full-auto, the owner says whether to fix; a "leave it" marks the notice seen, so it is never
 *  asked again for this commit. On full-auto that is so for work of a cut-off phone, without a question. Null where no
 *  fix should be filed. */
const wanted = async (d: PrFixDeps, pr: PrRow, fix: Fix, why: string): Promise<Word | null> => {
  const auto = d.auto(), card = cardId('pr-fix', pr.workId), by: Asked = {};
  if (auto && cutHolds(d.store, pr.workId) === null) return { phone: ownWorkIn(() => d.store, () => undefined).fromPhone(pr.workId) };
  const answer = auto ? 'leave it' : await d.asker.ask(`PR #${String(pr.number)}: ${why} — fix it?`, ['fix', 'leave it'], { id: card, taskId: pr.workId, kind: 'question', answeredOff: (off) => { by.off = off; } });
  if (answer === 'fix') return { ...by, phone: lastAnswer(d.store, card, () => true)?.phone === true };
  d.store.keepPr(pr.workId, { seen: [...pr.seen, ...fix.keys] });
  sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — left for you · ${pr.url}`);
  return null;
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

/** The repair's task, on the PR's own branch. */
const startFix = (d: PrFixDeps, pr: PrRow, { brief, commented, phone }: { readonly brief: string; readonly phone: boolean; /** It quotes what somebody said on the PR: others' work, whatever it hangs under. */ readonly commented: boolean }, patch: Partial<PrRow>): Result<string, Error> => {
  // The repair spends the request of the work that opened the PR (`accounting-parent.ts fileChild`).
  const origin: Origin = { kind: 'pr-fix', ref: pr.workId, ...(commented ? { facts: { others: true } } : {}) };
  const filed = fileChild(d.store, { id: pr.workId, repo: pr.repo }, () => d.store.addTaskFrom(phone ? byPhone(origin) : origin, brief, 'implement'));
  if (!filed.ok) return filed;
  d.store.updateTask(filed.value, { reviewOf: pr.workId, repo: pr.repo, base: pr.pushed });
  d.store.keepPr(pr.workId, { ...patch, fixing: filed.value });
  d.bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null, ...filedAs(taskIn(d.store, filed.value)) });
  d.start(filed.value, brief, 'implement', { from: pr.branch });
  return filed;
};

/** Why a repair could not be filed now, said once; the next read tries again. */
const repairError = (d: PrFixDeps, pr: PrRow, why: string, error: unknown): void => {
  const current = d.store.prOf(pr.workId), mark = `${pr.pushed}:repair-error:${String(error)}`;
  const seen = current.ok && current.value !== null ? current.value.seen : pr.seen;
  if (seen.includes(mark)) return;
  d.store.keepPr(pr.workId, { seen: [...seen, mark] });
  sayPr(d, pr.workId, `PR #${String(pr.number)}: ${why} — repair could not proceed: ${error instanceof Error ? error.message : String(error)}`);
};

/** **Still red after its repairs**: the PR stops and is the person's, said on its row and on GitHub with what is red. */
const stillRed = async (d: PrFixDeps, pr: PrRow, checks: Fix['checks']): Promise<void> => {
  const n = `PR #${String(pr.number)}`, names = checks.map((c) => c.name).join(', ');
  const words = `${names} still fails after ${String(REVIEW.fixRounds)} repairs, so Briefy stopped here: it is yours.`;
  if (!rowSaved(d.bus, pr.workId, sayPrState(d, pr, { state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] }, `${n}: ${words} · ${pr.url}`))) return;
  const posted = await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', `${words} ${OWN_MARK}`]);
  if (!posted.ok) sayPr(d, pr.workId, `${n}: could not post on the PR: ${posted.error}`);
};

/** The card and the logs take their time: a PR stopped, closed, moved or under repair meanwhile is asked nothing more. */
const stillAsked = (d: PrFixDeps, pr: PrRow, { off }: Asked): boolean => {
  if (isOff(off)) {
    sayPr(d, pr.workId, `PR #${String(pr.number)}: no repair was filed — the phone that said yes was cut off · ${pr.url}`);
    return false;
  }
  const now = prSnapshot(d.store, pr.workId);
  if (WATCHED.has(now.state) && now.pushed === pr.pushed && now.fixing === '') return true;
  sayPr(d, pr.workId, `PR #${String(pr.number)} changed before its repair — no repair was filed · ${pr.url}`);
  return false;
};

/** **File the fix** — on full-auto at once, on every other dial when the owner says so. */
export const fileFix = async (d: PrFixDeps, pr: PrRow, fix: Fix): Promise<void> => {
  const why = whyLine(fix);
  const word = await wanted(d, pr, fix, why);
  if (word === null) return;
  if (fix.conflict) await git(d.cwd, ['fetch', 'origin', pr.base]);
  const tails = await tailsOf(d, fix.checks);
  const spent = fix.checks.filter((c) => (pr.tries[`ci:${c.name}`] ?? 0) >= REVIEW.fixRounds);
  let previous = '';
  try {
    if (fix.checks.some((c) => (pr.tries[`ci:${c.name}`] ?? 0) > 0)) {
      if (spent.length === 0) requireLogs(fix, tails);
      previous = await previousFixes(d, pr);
    }
    if (!stillAsked(d, pr, word)) return;
    if (spent.length > 0) {
      await stillRed(d, pr, spent);
      return;
    }
  } catch (error) {
    repairError(d, pr, why, error);
    return;
  }
  const brief = fixBrief(pr, fix, tails, previous);
  const filed = startFix(d, pr, { brief, commented: fix.said.length > 0, phone: word.phone }, { seen: [...pr.seen, ...fix.keys], tries: tried(pr, fix.keys), answering: fix.said.map((s) => ({ key: s.key, thread: s.thread })) });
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
 *  drew from them — offered on every dial but full-auto, which keeps none of it unasked. Its lessons were kept as a
 *  worker's facts too until 2026-12-13; nothing read them. */
const learn = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<readonly string[]> => {
  const lessons = lessonsOf(fix);
  const n = `PR #${String(pr.number)}`;
  const learnt: string[] = [];
  // A claim, command or permanent rule is the owner's word, never taken from a worker unasked.
  if (d.auto()) return learnt;
  for (const c of checksTaught(lessons)) {
    const said = await keepOrAsk(d, { question: `${n}: CI's ${c.name} was missing from the local gate. Run \`${c.run}\` before every PR?`, taskId: pr.workId }, () => addDeclaredCheck(d.cwd, c));
    if (said !== null) learnt.push(said);
  }
  const rule = pr.answering.length === 0 ? undefined : lessons.find((l) => !CHECK_LESSON.test(l));
  if (rule === undefined) return learnt;
  const said = await keepOrAsk(d, { question: `${n}: a reviewer on GitHub taught this. Keep it as a standing line?\n  ${rule}`, taskId: pr.workId }, () => {
    const kept = d.curator.propose({ text: rule, kind: 'feedback', tags: [], source: `${GITHUB}pr-${String(pr.number)}`, provenance: 'user', confidence: 1 });
    return Promise.resolve(kept.ok ? ok(kept.value.ack) : err(kept.error));
  });
  return said === null ? learnt : [...learnt, said];
};

/** The checkout of the work a PR carries: a task's, or a goal's. */
const checkoutOf = (store: Store, id: string): string | null => {
  const goals = store.goals();
  return taskRows(store).find((r) => r.id === id)?.worktree ?? (goals.ok ? (goals.value.find((g) => g.id === id)?.worktree ?? null) : null);
};

/** **The fix landed**: push it to the PR, answer each comment, learn, and hand the PR back to the watch. */
const recordFix = (d: PrFixDeps, pr: PrRow, fix: PrRepair, { sha, was, owned, line }: { readonly sha: string; readonly was: string; readonly owned: boolean; readonly line: string }): boolean => {
  const row = prSnapshot(d.store, pr.workId);
  if (repairLanded(row, fix.id)) return false;
  if (row.branch !== pr.branch || row.pushed !== pr.pushed) throw new Error('PR changed while recording its repair');
  return rowSaved(d.bus, pr.workId, sayPrState(d, row, {
    pushed: sha, seen: [...row.seen.filter((key) => !key.startsWith(`publishing:${fix.id}:`)), `fix:${fix.id}:${was}:${sha}`],
    ...(owned ? { fixing: '', answering: [] } : {}),
  }, line));
};

const repairLine = (pr: PrRow, fix: PrRepair, sha: string, replied: number): string =>
  [`PR #${String(pr.number)}: pushed fix #${fix.id} (${sha.slice(0, SHORT)})`, ...(replied === 0 ? [] : [`replied on ${String(replied)} comment${replied === 1 ? '' : 's'}`])].join(' · ');

const beforeFix = (pr: PrRow, id: string): string => pr.seen.find((mark) => mark.startsWith(`publishing:${id}:`))?.split(':')[2] ?? pr.pushed;

/** Sends again while the host answers: its hook's refusal reads the same as a call it dropped. */
const SENT_AGAIN = 1;
/** Whether what failed is tried again: always while the host is silent, and once, counted on the row, where it answers. */
const triesAgain = async (d: PrFixDeps, pr: PrRow, id: string, failed: Result<string, string>): Promise<boolean> => {
  const next = await afterRemote(failed, hostUrl(pr.url), d.net);
  if (next !== 'again') return next === 'wait';
  const key = `push:${id}`, { tries } = prSnapshot(d.store, pr.workId), sent = (tries[key] ?? 0) + 1;
  return sent <= SENT_AGAIN && d.store.keepPr(pr.workId, { tries: { ...tries, [key]: sent } }).ok;
};

export const landFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<void> => {
  const n = `PR #${String(pr.number)}`;
  if (repairLanded(pr, fix.id)) return;
  const owned = ownsFix(pr, fix.id);
  const answering = owned ? pr.answering : [];
  const pushed = await pushFix(d, pr, fix);
  if (!pushed.ok) {
    if (await triesAgain(d, pr, fix.id, pushed)) throw new RepairWaits(pushed.error);
    const current = prSnapshot(d.store, pr.workId);
    rowSaved(d.bus, pr.workId, sayPrState(d, current, { seen: current.seen.filter((mark) => !mark.startsWith(`publishing:${fix.id}:`)), ...(ownsFix(current, fix.id) ? { fixing: '' } : {}), state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] },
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
};

/** The fix could not finish: the PR is the owner's now, said once. */
export const failedFix = (d: PrFixDeps, pr: PrRow, fix: PrRepair): void => {
  const mark = `fix-failed:${fix.id}`;
  if (pr.seen.includes(mark)) return;
  rowSaved(d.bus, pr.workId, sayPrState(d, pr, { seen: [...pr.seen, mark], ...(ownsFix(pr, fix.id) ? { fixing: '' } : {}), state: 'stopped', fromStates: ['open', 'waiting', 'stopped'] },
    `PR #${String(pr.number)}: fix #${fix.id} ${fix.state} — stopped here, it is yours · ${pr.url}`));
};

