// **One fix round, then a note.** One review reads a finished change, and its must-fix go to the worker that wrote it for
// one round. When that ends Briefy runs each one's own check on the commit the round left. Passing, the must-fix is
// settled; else it is a note on the work. No second round follows, and nothing here holds the work (AGENTS.md).
import type { EventBus } from '../core/events.js';
import type { Finding, FindingCheck } from '../core/hunks.js';
import { err, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { toTask } from '../workers/ignored-aside.js';
import { carryTo } from './carry.js';
import { carriedDraft } from './kept-saved.js';
import { lastWords } from './merge-after.js';
import { failing, runChecks, type Proof } from './prove.js';
import { git } from './results.js';
import { reviewHead } from './review-state.js';
import { blockingIn, firstNamed, leftUnfixed, mustFixLine, shownFixed, unfixedIn } from './severity.js';

/** Why a must-fix with no check is a note after its round, never settled: nothing Briefy can run shows it fixed. */
export const NO_CHECK = 'it came with no check Briefy can run';
/** Why a must-fix past its round is a note: the task's one fix round is spent. */
const ROUND_SPENT = 'its one fix round is spent';

type Checked<F extends Finding> = F & { readonly check: FindingCheck };
const hasCheck = <F extends Finding>(f: F): f is Checked<F> => f.check !== undefined && f.check !== null;

/** Why a verdict's must-fix is a note at once: its task's round is spent, or the round could not start. */
export const whyDown = ({ spent, couldNot }: { readonly spent: boolean; readonly couldNot: string }) => (): string => (spent ? ROUND_SPENT : `its fix round could not start: ${couldNot}`);

/** Where a verdict's must-fix go: those `sent` to the round keep their place, each naming the fix task `filed` that took
 *  it (S215), and every other is a note at once, with `why` — said on the row (`line`) where nothing went to a round. */
export const atOnce = (all: readonly Finding[], o: { readonly sent: readonly Finding[]; readonly filed: string; readonly why: (f: Finding) => string; readonly taskId: string }): { readonly findings: readonly Finding[]; readonly line: { readonly lastAction?: string } } => {
  const down = blockingIn(all).filter((f) => !o.sent.includes(f));
  const kept = (f: Finding): Finding => (o.sent.includes(f) ? (o.filed === '' ? f : { ...f, fix: o.filed }) : down.includes(f) ? leftUnfixed(f, o.why(f)) : f);
  return { findings: all.map(kept), line: o.sent.length > 0 || down.length === 0 ? {} : { lastAction: `${mustFixLine(down.length)} kept as a note: ${[...new Set(down.map(o.why))].join('; ')} · ${firstNamed(down)} — the work goes on · /review ${o.taskId} reads them` } };
};

/** The must-fix a round was sent and has not answered: the writer's own session's carry no tag; a
 *  fix task's carry its tag — or, filed by an earlier version, none. */
export const sentTo = (findings: readonly Finding[], fixId: string | undefined): readonly Finding[] =>
  blockingIn(findings).filter((f) => (fixId === undefined ? f.fix === undefined : f.fix === fixId || f.fix === undefined));

const TAIL = 600;
/** What a must-fix's check did after its round: passed, failed, gave no result (`unrun`) — no head, not loaded, its case
 *  never seen to run — or there was none to run (`bare`). */
type Outcome = 'passed' | 'failed' | 'unrun' | 'bare';
const outcomeOf = (f: Finding, p: Proof | undefined): Outcome => (!hasCheck(f) ? 'bare' : p?.verdict === 'passed' ? 'passed' : p !== undefined && failing(p.verdict) ? 'failed' : 'unrun');
/** What the round's end says of one must-fix, by what its check did. */
const noted = (f: Finding, p: Proof | undefined): Finding => {
  const did = outcomeOf(f, p);
  if (did === 'bare') return leftUnfixed(f, `${ROUND_SPENT}, and ${NO_CHECK} to show it fixed`);
  if (did === 'passed') return shownFixed(f, 'its check passes after the one fix round');
  const said = leftUnfixed(f, `${ROUND_SPENT} and its check ${did === 'failed' ? 'is still red' : 'gave no result'}`), printed = (p?.evidence ?? '').trim().slice(-TAIL);
  return printed === '' ? said : { ...said, claim: `${said.claim}\nIts check printed:\n${printed}` };
};

/** Each must-fix of `findings` the round was sent, checked on `head` and set down as a note, the rest as they were, and
 *  how many sent ended each way, with `why` the first check without a result had none. A head that could not be read runs nothing. */
export const roundNotes = async (repo: string, head: Result<string, string>, findings: readonly Finding[], fixId: string | undefined): Promise<{ readonly findings: readonly Finding[]; readonly why: string } & Readonly<Record<Outcome, number>>> => {
  const sent = sentTo(findings, fixId), checked = sent.filter(hasCheck);
  const proofs = !head.ok || checked.length === 0 ? [] : await runChecks(repo, head.value, checked.map((f) => ({ path: f.path, line: f.line, claim: f.claim, check: f.check })));
  const proofOf = (f: Finding): Proof | undefined => proofs[checked.findIndex((c) => c === f)];
  const did = sent.map((f) => outcomeOf(f, proofOf(f))), count = (o: Outcome): number => did.filter((d) => d === o).length, none = proofs.find((p) => p.verdict !== 'passed' && !failing(p.verdict));
  return { findings: findings.map((f) => (sent.includes(f) ? noted(f, proofOf(f)) : f)), passed: count('passed'), failed: count('failed'), unrun: count('unrun'), bare: count('bare'), why: lastWords(none?.printed ?? none?.evidence ?? '') };
};

/** What a round's end says on its row: only checks that gave a result are counted; the rest are said apart, with why. */
export const roundLine = (taskId: string, n: Awaited<ReturnType<typeof roundNotes>>, [taken, head]: readonly [Result<string, string>, Result<string, string>]): string => {
  const ran = n.passed + n.failed, why = n.why === '' ? '' : ` (${n.unrun > 1 ? 'the first: ' : ''}${n.why})`;
  return `one fix round done: ${[ran > 0 && `${String(n.passed)} of ${mustFixLine(ran)} now pass their check`, n.failed > 0 && `check failed for ${String(n.failed)}`, n.unrun > 0 && `check gave no result for ${String(n.unrun)}${why}`, n.bare > 0 && `${String(n.bare)} came with no check Briefy can run`, n.failed + n.unrun + n.bare > 0 && `not shown fixed: ${firstNamed(unfixedIn(n.findings))}`, !taken.ok && `the fix was not taken in: ${taken.error}`, !head.ok && `its head could not be read: ${head.error}`, `what stands is a note, and the work goes on — /review ${taskId} reads them`].filter((part) => part !== false).join(' · ')}`;
};

/** What a round that could not start was to take — every must-fix no fix task holds — set down with why. */
export const unstartedNotes = (findings: readonly Finding[], why: string): readonly Finding[] =>
  findings.map((f) => (blockingIn([f]).length === 0 || f.fix !== undefined ? f : leftUnfixed(f, `its fix round could not start: ${why}`)));

/** A fix task's work, taken into the task it fixes: its branch and checkout on the fix's last commit, which carries it. */
export const takeFix = async (d: { readonly store: Pick<Store, 'events'>; readonly bus: EventBus; readonly repo: string }, of: TaskRow, fix: TaskRow): Promise<Result<string, string>> => {
  const [was, now] = [await reviewHead(d.repo, of), await reviewHead(d.repo, fix)];
  if (!was.ok) return err(`task: ${was.error}`);
  if (!now.ok) return err(`fix: ${now.error}`);
  if (of.branch === null) return err('the task has no branch');
  if (!(await git(d.repo, ['merge-base', '--is-ancestor', was.value, now.value])).ok) return err('the fix does not carry the work it fixes');
  const taken = await carryTo(d.repo, { worktree: of.worktree, branch: of.branch, said: toTask(d.bus, of.id) }, now.value);
  if (taken.ok) carriedDraft(d, { taskId: of.id, fixId: fix.id, head: now.value });
  return taken;
};
