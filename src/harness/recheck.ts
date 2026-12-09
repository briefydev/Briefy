// **A fix is read once more, then goes out by itself** (the owner, 2026-09-25: "made briefy a dependable above all").
// On the proof run every page whose quick review found a must-fix stopped at "handed back — fix #101 ran once and
// nothing re-read it": the fix was right, and nothing would ever open its PR without a person typing `/pr`. Now one
// call reads what the fix changed against what the review had found. Clean: the fixed task's branch takes the fix
// (a fast-forward — the fix forked from it) and the verdict lands on that task, so it goes out as the task the owner
// asked for — its own title, its own video. Still wrong: the verdict says what stands, and review.ts files the next
// fix on this tip within the chain's existing REVIEW.fixRounds budget. **That budget spent, the task takes the fix with
// what stands** (the owner, 2026-10-29): #2859's rounds each added code its next review found new must-fix in, and its
// branch never held the work. As a leading review bot stops after three autofix runs, the last round is what lands.
import type { Finding } from '../core/hunks.js';
import { parseBriefLine } from '../core/intent.js';
import { attempt, err, mapErr, ok, type Result } from '../core/result.js';
import type { TaskRow } from '../memory/store.js';
import { identityOf } from '../workers/adapter.js';
import { carryTo } from './carry.js';
import { foundLines, supersededKept, unfixed } from './findings.js';
import type { Called } from './review-call.js';
import { touchedFiles } from './review-files.js';
import { hostOnly } from './refute.js';
import { git } from './results.js';
import { blockingIn, REQUESTED_GUARD_RULE } from './severity.js';
import { CLEAN_CHECK_ASK } from '../workers/review-check.js';
import { readersBrief, reviewedSpec, splitSpec } from './spec.js';
import { scopeRules } from './spec-paths.js';
import type { Rung } from './ladder.js';
import { filesAt, shownOnly, reviewCheckContext } from './prove.js';
import { reviewerResult, type ReviewerJob } from './review-session.js';
import { REVIEW_REFUSAL } from './reviewer-answer.js';
import { ownCallsInWorkers } from '../core/config.js';
import type { JobInput } from '../memory/short-jobs.js';
import { randomUUID } from 'node:crypto';
import { currentReview, reviewHead } from './review-state.js';

/** Verify earlier findings and the feedback delta, preserving escalation of critical defects on old lines. */
const recheckLineOf = (of: Pick<TaskRow, 'id' | 'brief'>, fix: Pick<TaskRow, 'id'>, o: { readonly found: readonly Finding[]; readonly over: readonly Finding[]; readonly files: string; readonly tip: string; readonly made: string }): string =>
  [
    `Re-check fix #${fix.id} of task #${of.id}: ${parseBriefLine(splitSpec(of.brief).line).task}`,
    `Previous reviewed tip: ${o.tip}`,
    `Original requirements:\n${readersBrief(of.brief)}`,
    'Its review had found:',
    ...foundLines(o.found).map((l) => `- ${l}`),
    // The owner's settled word (S146): a re-check went on raising a blocker the owner had decided against (task #429).
    ...(o.over.length === 0 ? [] : ['The owner overruled these; they are settled, so never list them again:', ...foundLines(o.over).map((l) => `- ${l}`)]),
    // A fix of a film is read with the film it made (the walk of 2026-11-29: a must-fix "the film is 15 s, the owner
    // asked 30 s" could be called settled by a diff that changed the cut, while the fix's own render kept 15 s again).
    ...(o.made === '' ? [] : [o.made]),
    // The fix's diff shows only what the fix touched: a finding that a file is missing was restated as standing when
    // the file had been there all along (proof run 7). The branch's own list settles it.
    `The branch now holds: ${o.files}`,
    'The fix’s diff follows. For each finding say nothing if the fix settles it, or if the files above show it was never so; list it again, as it was, if it still stands. Also list a defect the fix itself added. This incremental scope never waives data loss, security holes or broken Done-when requirements on old lines; report those with evidence.',
    REQUESTED_GUARD_RULE,
    CLEAN_CHECK_ASK,
    'Done when: findings listed by severity with file:line, and review_check source or a specific reason no check can run returned in the same report',
  ].join('\n');

type Branch = Pick<TaskRow, 'worktree' | 'branch'>;
type FixRead = { readonly diff: string; readonly sha: string; readonly targetHead: string };

/** What the fix changed on top of the task it fixes — and the commit that holds both, when it holds both. */
const fixDiff = async (repo: string, of: Branch, fix: Branch): Promise<Result<FixRead, string>> => {
  const [was, now] = [await reviewHead(repo, of), await reviewHead(repo, fix)];
  if (!was.ok) return err(`task: ${was.error}`);
  if (!now.ok) return err(`fix: ${now.error}`);
  const forked = await git(repo, ['merge-base', '--is-ancestor', was.value, now.value]);
  if (!forked.ok) return err('the fix does not carry the work it fixes');
  const diff = await git(repo, ['diff', `${was.value}..${now.value}`]);
  return diff.ok ? ok({ diff: diff.value, sha: now.value, targetHead: was.value }) : diff;
};

/** The fixed task takes the fix: its branch and checkout on the fix's last commit. */
const takeFix = (repo: string, of: Branch, sha: string): Promise<Result<string, string>> =>
  of.branch === null ? Promise.resolve(err('the task has no branch')) : carryTo(repo, { worktree: of.worktree, branch: of.branch }, sha);

/** What the re-check leaves standing, who said so, and why it could not settle it — '' where it did; a proof that could
 *  not be made leaves a `why` beside what the re-check said of `head`. `head` is the fix's
 *  commit it read, '' where what stands is the review's own (the board row's `review.upTo`). `held`: its proof waits on
 *  its spend and is asked again at the next boot, so there is no verdict yet. */
type Rechecked = { readonly found: readonly Finding[]; readonly by: string; readonly why: string; readonly head: string; readonly rootHead?: string; readonly held?: true; readonly check?: NonNullable<Called['check']> };
export type RecheckAsk = (i: { readonly line: string; readonly diff: string; readonly files: string; readonly wrote: string; readonly inputState: JobInput }) => Promise<Result<Called, string>>;
/** `last`: the chain's REVIEW.fixRounds are spent, so no round follows this one (`review-recovery.ts recheckInput`).
 *  `stops`: what this re-check found ends the rounds though some were left — a repair that moved nothing
 *  (`review-progress.ts noProgress`), known only once it has been read.
 *  `unread`: the row says no verdict reads its work, written before it takes a fix on a proof that failed — a stop before
 *  that verdict left old findings tagged with the fix now landed, which a merge reads as settled (`standingAt`).
 *  `carried`: the task's branch has just taken the fix at `head` — what the task made is the fix's now
 *  (`kept-saved.ts carriedDraft`).
 *  `made`: what the fix made, as its reviewer is told it (`kept-shown.ts keptForReview`); '' or absent where it made
 *  nothing. */
export type RecheckWork = { readonly of: TaskRow; readonly fix: TaskRow; readonly had: readonly Finding[]; readonly job?: ReviewerJob; readonly last?: boolean; readonly stops?: (found: readonly Finding[]) => boolean; readonly unread?: () => void; readonly carried?: (head: string) => void; readonly made?: string; /** The owner's later word on the task, as its reviewer reads it (`requestOf`). */ readonly owner?: () => string };

const atInput = (row: Branch, head: string | undefined): Branch => head === undefined ? row : { branch: head, worktree: null };

/** A fix with nothing to show is never asked about: a reader shown nothing would clear the must-fix it answers. */
export const FIX_UNCHANGED = 'the fix changed nothing, so there is nothing to read again';
const readFix = async (repo: string, w: RecheckWork): Promise<Result<FixRead, string>> => {
  const read = await fixDiff(repo, atInput(w.of, w.job?.inputState?.targetHead), atInput(w.fix, w.job?.inputState?.head));
  return read.ok && read.value.diff.trim() === '' && blockingIn(w.had).length > 0 ? err(FIX_UNCHANGED) : read;
};

const askAt = async (repo: string, w: RecheckWork, read: FixRead): Promise<Parameters<RecheckAsk>[0]> => ({
  line: `${recheckLineOf(w.of, w.fix, { found: blockingIn(w.had), over: w.had.filter((f) => f.superseded !== undefined), files: await filesAt(repo, read.sha), tip: read.targetHead, made: w.made ?? '' })}\n\n${await reviewCheckContext(repo, read.sha)}`,
  diff: read.diff, files: await touchedFiles(repo, read.sha, read.diff),
  wrote: w.fix.adapter === null ? '' : identityOf(w.fix.adapter, w.fix.model),
  inputState: { ...w.job?.inputState, runId: w.job?.inputState?.runId ?? randomUUID(), head: read.sha, targetHead: read.targetHead },
});

/** **A proof that cannot be made proves nothing either way: what the re-check said stands**, as a first verdict's does
 *  (`shownFirst`), with `why`. Ten stored verdicts (27 Oct to 8 Nov) dropped the re-check's new must-fix here and filed
 *  the ones it had called fixed as still standing (#4323). */
const proofAt = async (repo: string, w: RecheckWork, i: { readonly read: FixRead; readonly called: Called; readonly inputState: JobInput; readonly prover: Rung | null | undefined }): Promise<{ readonly found: readonly Finding[]; readonly why: string }> => {
  const said = hostOnly(supersededKept(w.had, i.called.findings));
  if (i.prover === undefined) return { found: said, why: '' };
  const asked = requested(w.of.brief, w.owner);
  if (!asked.ok) return { found: said, why: asked.error };
  const job = w.job === undefined ? undefined : { ...w.job, of: w.of, fix: w.fix, inputState: i.inputState };
  const strict = job !== undefined && (job.replay !== undefined || ownCallsInWorkers(job.config(), job.folder));
  const proved = await reviewerResult(shownOnly({ cwd: repo, rung: i.prover, job }, { head: i.read.sha, found: said, request: asked.value }), { strict });
  return proved.ok ? { found: proved.value, why: '' } : { found: said, why: proved.error };
};

/** What was read is the work as it is now: the loop still runs for this owner, and neither branch has moved on. */
const stillRead = async (repo: string, w: RecheckWork, read: FixRead): Promise<Result<void, string>> => {
  if (w.job?.current?.() === false) return err('the review loop or owner changed');
  const of = await currentReview(repo, w.of, read.targetHead);
  return of.ok ? currentReview(repo, w.fix, read.sha) : of;
};

/** What the prover reads as the request: **every word of the owner's the reviewer judged the change by**
 *  (`review-session.ts reviewLineOf`) — the task, what it was told and its scope, the owner's later word on it (`owner`:
 *  the goal's, the cards', the messages'), its Done when, and the reviewer's copy of the spec, in which the worker's own
 *  lines and Briefy's usual ones are marked (`spec.ts reviewedSpec`). A must-fix on a line the prover was never shown
 *  would be one it says nobody asked for (`prove.ts unaskedBy`). */
const requestOf = (brief: string, owner = ''): string => {
  const { line, spec } = splitSpec(brief);
  const asked = parseBriefLine(line);
  return [
    `Task: ${asked.task}`,
    ...[...asked.constraints, ...scopeRules(line)].map((rule) => `Constraint: ${rule}`),
    ...(owner === '' ? [] : [`The owner also said:\n${owner}`]),
    ...(spec === '' ? asked.doneWhen.map((d) => `Done when: ${d}`) : [reviewedSpec(spec, asked.doneWhen)]),
  ].join('\n');
};
/** The request, with the owner's words read here and only where a prover runs: a goal whose words cannot be repeated
 *  (`goal-requirements.ts protectedTaskGoal`) throws, and a proof that cannot be asked proves nothing either way — its
 *  callers leave the findings standing as said, never a rejection past them (the second read, 2026-12-03). */
const requested = (brief: string, owner: (() => string) | undefined): Result<string, string> => mapErr(attempt(() => requestOf(brief, owner?.())), (e) => e.message);

type FirstVerdict = { readonly found: readonly Finding[]; readonly upTo?: string | null; readonly rootHead?: string; readonly settled?: 'no' };
/** **A first verdict's must-fix is shown before it files a fix** (decision 21, 2026-11-16: review stays proportionate).
 *  Of the six must-fix that filed fix rounds in the first two bench tasks, five were of the nit kind — a deliberate break
 *  no test caught, a tester's test said weak, a template docs line — and each round cost 420-550k where one proof costs
 *  70-140k (the sixth came from a bench-made heal). So the re-check's rule (`proofAt`) reads the first verdict too: one
 *  a test cannot show is set down, one it shows, or none could judge, stands. A re-check's own verdict (`rootHead`) is
 *  proven already. A proof that cannot be made proves nothing either way: the findings stand as said. `found`: the
 *  verdict's findings as the row will read them.
 *  `prover`: read only when something blocks — the ladder is billed per read (`review.ts rungsFor`). */
export const shownFirst = async <V extends FirstVerdict>(repo: string, v: V, o: { readonly brief: string; readonly owner?: () => string; readonly found: readonly Finding[]; readonly prover: () => Rung | null | undefined; readonly job: () => ReviewerJob }): Promise<V> => {
  const head = v.upTo ?? '';
  if (v.rootHead !== undefined || v.settled === 'no' || head === '' || blockingIn(hostOnly(o.found)).length === 0) return v;
  const prover = o.prover();
  if (prover === undefined) return v;
  const asked = requested(o.brief, o.owner);
  if (!asked.ok) return v;
  const proved = await reviewerResult(Promise.resolve().then(() => shownOnly({ cwd: repo, rung: prover, job: o.job() }, { head, found: o.found, request: asked.value })), { strict: true });
  return proved.ok ? { ...v, found: proved.value } : v;
};

/** Must-fixes stand and a round is left to fix them: the task waits on the old head for that round. */
const waitsForNext = (w: RecheckWork, findings: readonly Finding[]): boolean => blockingIn(findings).length > 0 && w.last !== true && w.stops?.(findings) !== true;

/** A row taking a fix on a proof that failed reads unread until its verdict (`RecheckWork.unread`). */
const takeWith = async (repo: string, w: RecheckWork, at: { readonly head: string; readonly why: string }): Promise<Result<string, string>> => {
  if (at.why !== '') w.unread?.();
  const taken = await takeFix(repo, w.of, at.head);
  if (taken.ok) w.carried?.(at.head);
  return taken;
};

/** A proof its spend holds is not one that failed: its row is asked again at the next boot, on the two heads it was asked
 *  of (`review-session.ts endLeftShortJobs`). Taken here, the task sat on the fix and that paid proof could settle nothing. */
const isHeld = (why: string): boolean => why.includes(REVIEW_REFUSAL);

/** No re-check could be made: what the review found stands — and on no fix's account, where that fix changed nothing. */
const unread = (w: RecheckWork, why: string): Rechecked => ({ found: why === FIX_UNCHANGED ? unfixed(w.had, w.fix.id) : w.had, by: '', why, head: '' });

/** The re-check, made and settled: clean, or with no round to follow, the task has taken the fix; one that could not be
 *  made leaves the task as it was and what `had` stood against it standing. */
export const recheckFix = async (repo: string, w: RecheckWork, ask: RecheckAsk, prover?: Rung | null): Promise<Rechecked> => {
  const { had } = w;
  const read = await readFix(repo, w);
  if (!read.ok) return unread(w, read.error);
  const input = await askAt(repo, w, read.value);
  const called = await ask(input);
  if (!called.ok) return { found: had, by: '', why: called.error, head: '' };
  const { by } = called.value;
  // A must-fix the re-check still sees holds the work back only where a test shows it on the fix's own commit: on the
  // proof run of 2026-09-26 a Settings page went back to the owner over "nothing guarantees…" and "duplicates logic".
  // A blocker the owner overruled and the re-check restates holds nothing back (S146).
  // A run the jail cannot make is the host gate's, never a blocker the fix could clear (S202, `refute.ts hostOnly`).
  const proof = await proofAt(repo, w, { read: read.value, called: called.value, inputState: input.inputState, prover });
  const { found: findings, why } = proof;
  const head = read.value.sha;
  if (isHeld(why)) return { found: had, by, why, head: '', held: true };
  const still = await stillRead(repo, w, read.value);
  if (!still.ok) return { found: had, by, why: still.error, head: '' };
  // A next round is cut from the fix, so the task waits for it; past the last round the task takes it, what stands said.
  // A round the owner is asked about is a last one too: left on the old head, the card's accept was refused every time
  // as "the branch changed after this review was requested" — the verdict named the fix's commit, the branch the old.
  // Nor does a round follow a proof that failed (`fix-line.ts feedbackAttempt`): left on the old head, the row would name
  // the fix's defects and none of its own, and a merge of it would carry the ones the fix settled.
  if (why === '' && waitsForNext(w, findings)) return { found: findings, by, why, head, rootHead: read.value.targetHead };
  const taken = await takeWith(repo, w, { head, why });
  return taken.ok ? { found: findings, by, why, head, rootHead: head, ...(called.value.check === undefined ? {} : { check: called.value.check }) } : { found: had, by, why: [why, taken.error].filter((x) => x !== '').join(' · '), head: '', rootHead: read.value.targetHead };
};
