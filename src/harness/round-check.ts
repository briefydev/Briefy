// **One fix round, then a note** (wave 7; the owner: "Review: one fix round, then a note — some must-fix items reach you
// as notes, not as fixes"). One review reads a finished change. A must-fix it sends back came with its own check: the
// finding and its check go to the worker that wrote the work for one round, and when that round ends Briefy runs the
// check on the commit the round left and reads its exit code. Passing, the must-fix is settled; still red, or not run,
// it reaches the owner as a note on the work. No model reads the fix again, no second round follows, and nothing here
// holds the work: only a red declared check does (AGENTS.md).
import type { EventBus } from '../core/events.js';
import type { Finding, FindingCheck } from '../core/hunks.js';
import { err, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { carryTo } from './carry.js';
import { carriedDraft } from './kept-saved.js';
import { failing, runChecks, type Proof } from './prove.js';
import { git } from './results.js';
import { reviewHead } from './review-state.js';
import { blockingIn, mustFixLine, setDown } from './severity.js';

/** Why a must-fix with no check is a note at once: nothing Briefy can run would show a round settled it. */
export const NO_CHECK = 'it came with no check Briefy can run';
/** Why a must-fix past its round is a note: the task's one fix round is spent. */
const ROUND_SPENT = 'its one fix round is spent';

type Checked<F extends Finding> = F & { readonly check: FindingCheck };
const hasCheck = <F extends Finding>(f: F): f is Checked<F> => f.check !== undefined && f.check !== null;
/** The must-fix a round takes: blocking, each with its check. */
export const sendable = <F extends Finding>(findings: readonly F[]): readonly Checked<F>[] => blockingIn(findings).filter(hasCheck);

/** Why a verdict's must-fix is a note at once: no check, its task's round spent, or the round could not start. */
export const whyDown = ({ spent, couldNot }: { readonly spent: boolean; readonly couldNot: string }) => (f: Finding): string => (!hasCheck(f) ? NO_CHECK : spent ? ROUND_SPENT : `its fix round could not start: ${couldNot}`);

/** Where a verdict's must-fix go: those `sent` to the round keep their place, each naming the fix task `filed` that took
 *  it (S215), and every other is a note at once, with `why` — said on the row (`line`) where nothing went to a round. */
export const atOnce = (all: readonly Finding[], o: { readonly sent: readonly Finding[]; readonly filed: string; readonly why: (f: Finding) => string; readonly taskId: string }): { readonly findings: readonly Finding[]; readonly line: { readonly lastAction?: string } } => {
  const down = blockingIn(all).filter((f) => !o.sent.includes(f));
  const kept = (f: Finding): Finding => (o.sent.includes(f) ? (o.filed === '' ? f : { ...f, fix: o.filed }) : down.includes(f) ? setDown(f, o.why(f)) : f);
  return { findings: all.map(kept), line: o.sent.length > 0 || down.length === 0 ? {} : { lastAction: `${mustFixLine(down.length)} kept as a note: ${[...new Set(down.map(o.why))].join('; ')} — the work goes on · /review ${o.taskId} reads them` } };
};

/** The must-fix a round was sent and has not answered: the writer's own session's carry no tag, each with its check; a
 *  fix task's carry its tag — or, filed by an earlier version, none, and maybe no check. */
export const sentTo = (findings: readonly Finding[], fixId: string | undefined): readonly Finding[] =>
  blockingIn(findings).filter((f) => (fixId === undefined ? f.fix === undefined && hasCheck(f) : f.fix === fixId || f.fix === undefined));

const TAIL = 600;
/** What a must-fix's check did after its round: passed, failed, or could not be run — no check, no head, not loaded, its
 *  case never seen to run. Hono's task 49 (2026-12-16) said the last as "0 of 1 must-fix now pass their check". */
type Outcome = 'passed' | 'failed' | 'unrun';
const outcomeOf = (p: Proof | undefined): Outcome => (p?.verdict === 'passed' ? 'passed' : p !== undefined && failing(p.verdict) ? 'failed' : 'unrun');
/** What the round's end says of one must-fix, by what its check did. */
const noted = (f: Finding, p: Proof | undefined): Finding => {
  if (!hasCheck(f)) return setDown(f, NO_CHECK);
  const did = outcomeOf(p);
  if (did === 'passed') return setDown(f, 'its check passes after the one fix round');
  const said = setDown(f, `${ROUND_SPENT} and its check ${did === 'failed' ? 'is still red' : 'could not be run'}`), printed = (p?.evidence ?? '').trim().slice(-TAIL);
  return printed === '' ? said : { ...said, claim: `${said.claim}\nIts check printed:\n${printed}` };
};

/** Each must-fix of `findings` the round was sent, checked on `head` and set down as a note, the rest as they were, and
 *  how many sent passed, failed or could not be run. A head that could not be read runs nothing. */
export const roundNotes = async (repo: string, head: Result<string, string>, findings: readonly Finding[], fixId: string | undefined): Promise<{ readonly findings: readonly Finding[] } & Readonly<Record<Outcome, number>>> => {
  const sent = sentTo(findings, fixId), checked = sent.filter(hasCheck);
  const proofs = !head.ok || checked.length === 0 ? [] : await runChecks(repo, head.value, checked.map((f) => ({ path: f.path, line: f.line, claim: f.claim, check: f.check })));
  const proofOf = (f: Finding): Proof | undefined => proofs[checked.findIndex((c) => c === f)];
  const did = sent.map((f) => outcomeOf(proofOf(f))), count = (o: Outcome): number => did.filter((d) => d === o).length;
  return { findings: findings.map((f) => (sent.includes(f) ? noted(f, proofOf(f)) : f)), passed: count('passed'), failed: count('failed'), unrun: count('unrun') };
};

/** What a round's end says on its row: how many of what it took now pass, failed or could not be run, what went wrong on the way, and that it is a note. */
export const roundLine = (taskId: string, n: Readonly<Record<Outcome, number>>, [taken, head]: readonly [Result<string, string>, Result<string, string>]): string =>
  [`one fix round done: ${String(n.passed)} of ${mustFixLine(n.passed + n.failed + n.unrun)} now pass their check`, ...(n.failed === 0 ? [] : [`check failed for ${String(n.failed)}`]), ...(n.unrun === 0 ? [] : [`check could not be run for ${String(n.unrun)}`]), ...(taken.ok ? [] : [`the fix was not taken in: ${taken.error}`]), ...(head.ok ? [] : [`its head could not be read: ${head.error}`]), `what stands is a note, and the work goes on — /review ${taskId} reads them`].join(' · ');

/** What a round that could not start was to take — every must-fix no fix task holds — set down: why, or its missing check. */
export const unstartedNotes = (findings: readonly Finding[], why: string): readonly Finding[] =>
  findings.map((f) => (blockingIn([f]).length === 0 || f.fix !== undefined ? f : setDown(f, hasCheck(f) ? `its fix round could not start: ${why}` : NO_CHECK)));

/** A fix task's work, taken into the task it fixes: its branch and checkout on the fix's last commit, which carries it. */
export const takeFix = async (d: { readonly store: Pick<Store, 'events'>; readonly bus: EventBus; readonly repo: string }, of: TaskRow, fix: TaskRow): Promise<Result<string, string>> => {
  const [was, now] = [await reviewHead(d.repo, of), await reviewHead(d.repo, fix)];
  if (!was.ok) return err(`task: ${was.error}`);
  if (!now.ok) return err(`fix: ${now.error}`);
  if (of.branch === null) return err('the task has no branch');
  if (!(await git(d.repo, ['merge-base', '--is-ancestor', was.value, now.value])).ok) return err('the fix does not carry the work it fixes');
  const taken = await carryTo(d.repo, { worktree: of.worktree, branch: of.branch }, now.value);
  if (taken.ok) carriedDraft(d, { taskId: of.id, fixId: fix.id, head: now.value });
  return taken;
};
