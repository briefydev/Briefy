// The verifier gate: "done" is what the repo's own checks say, not what the worker claims. It runs in the worktree after a
// report, before the task reaches the developer. A report is refused where nothing is committed, something is left
// uncommitted, or a check the contract names is red. What the report says of itself is a warning, never a failed round.
import type { Stood } from '../workers/check-packages.js';
import { KILL } from '../core/budgets.js';
import { CUT_BEFORE } from '../core/fit.js';
import { noneRed } from '../core/completion.js';
import type { Mode } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { numbersMasked } from './arbiter.js';
import { ranNothing } from './nothing-ran.js';
import { isCode } from '../core/changes.js';
import { addedAt, checkLimitMs, contractHolds, DECLARATION, declaredChecks, nameSaid, type DeclaredCheck } from './checks.js';
import { isFlaky } from './steady.js';
import { saidTimedOut, timedOutBeside } from './verify-scope.js';
import { answersBrief, namesABrief } from './identity.js';
import { NotLaunched, refusedSaid, type RefusedHosts } from '../workers/check-door.js'; import type { Jail, Jailed } from '../workers/jail.js';
import { confidenceOf, type Report } from '../workers/report.js';
import { keptByBriefy } from '../workers/rules-files.js';
import { leftOut } from './verify-sparse.js';
import { awayOf } from '../workers/head.js'; import { freshenInstalls, uncommittedWork } from '../workers/worktree.js'; import { lackedIn, lackedRow } from '../workers/lacked-below.js';
import { unfaithfulNames, unfaithfulSaid } from '../workers/unfaithful.js';
import { daemonGit, LISTING_BYTES } from '../workers/daemon-git.js';
import { countedOutput, executionOf, failedBy, failedCasesOf, failingOf, idleRow, lateAlone, redDigest, vitestStartupError } from '../core/check-words.js'; import { printedSpellings } from '../core/same-path.js';
import { CHECKS_REFUSED, UNGATED, UNGATED_OWN } from '../core/words.js';
import { notRead, reviewRan, unreadIn } from './reviewed.js';
import { saidNo, testsTouched, TEST_FILES } from './test-files.js';
import { inSeries } from '../core/series.js';
import { ranOf, runCheck, runFacts, type CheckRun, type RunLoad } from './check-lane.js';
import { recordedGate, receiptsFor, type GateProof } from './receipts.js'; import { gateChecks } from './gate-run.js';
import { redCasesOf, type RedCase } from './red-alone.js'; import { failuresOf } from './own-cases.js';
import { checkLog } from '../workers/check-log.js';
import { keeping } from './kept.js';
import { probeIn } from './kept-probe.js';

/** `rule`: the constraint this check enforces, when it is one — the S2 gate names it (M12, §4a). `warning`: what
 *  the check saw is said and the report holds — `ok` stays true, so every reader of "what refused it" stays right —
 *  and the next leg is told (`verifierPrompt`). `ungated`: it ran nothing — neither a pass nor the worker's failure
 *  (row 41, 2026-10-01) — so it holds nothing back and vouches for nothing. `timedOut`: killed at its cap — it proved
 *  nothing either way (`verify-scope.ts statusOf`). `scoped`: it ran its scoped form, on what the task changed (`checks.ts scopedRun`).
 *  `failing`: the test files a red check named (`check-words.ts failingFiles`) — what a red main is re-run with alone.
 *  `tests`: its declared check takes the tests of what changed (`checks.ts takesTests`) and it ran them — whatever it printed. `unrun`: red with no test run, from a selection error or empty budget: no test to ask the base of.
 *  `notChecked`: a selection error with no checked result (`verify-scope.ts statusOf`), as stored `task.verified` rows carry it.
 *  `exit` and `firstError`: a selector's exit and first diagnostic, where a stored check recorded them.
 *  `reused`: not run, because the same request passed on this exact committed tree before (`receipts.ts`).
 *  `picked`: the test files its selection picked (`verify-scope.ts scopedCheck`). `ranMs` and `load` (the one-minute load
 *  average at its start and end, `check-lane.ts runCheck`) tell a cap kill from a slow file, a loaded machine or a hang.
 *  `execution`: cases actually started by file, files red at setup before any case, and files omitted by selection;
 *  absent on older evidence, which cannot establish execution. `refused`: the hosts its run tried to reach and was refused (`workers/check-door.ts`). `empty`: `committed`, red only because the branch holds nothing beyond its base, on a clean tree. */
export type Check = RefusedHosts & { readonly name: string; readonly ok: boolean; readonly evidence: string; /** A red run's whole output as one key (`check-words.ts redDigest`); absent where its capture was cut. */ readonly digest?: string; /** What Briefy said before the run's own words in `evidence` (`check-words.ts ledWith`), kept in front of a line quoted from it. */ readonly lead?: string; /** A red run's own words, as kept (`check-words.ts failedBy`); absent for a row red by Briefy's word alone. */ readonly words?: string; /** What its packages were, where they may not be the ones its lockfile names. */ readonly packages?: string; /** What its worker alone is told past the evidence (`workers/check-log.ts`). */ readonly log?: string; readonly empty?: true; /** Red, and only sent back for it once: what it finds next is a note (`onceOnly`). */ readonly once?: true; /** A task's own check that keeps files: it builds the work, so it holds the task wherever it runs (`ownHeld`). */ readonly builds?: true; /** Of a refusal by the task's own checks, which of them it speaks for, by name (`ownRefused`). */ readonly speaksFor?: readonly string[]; readonly exit?: number | null; readonly firstError?: string; readonly warning?: true; readonly ungated?: true; readonly timedOut?: true; readonly notChecked?: true; readonly scoped?: true; readonly failing?: readonly string[]; readonly tests?: true; readonly unrun?: true; readonly reused?: true; readonly redCases?: readonly RedCase[]; /** Every case it failed by full name, read from all it printed: `evidence` is its tail (`red-alone.ts failedCasesOf`). */ readonly failedCases?: readonly string[] | null; /** Each such case with the first error under it, numbers masked, read from all it printed (`own-cases.ts failuresOf`), for the round's key. */ readonly caseErrors?: readonly (readonly [string, string])[]; readonly ranMs?: number; readonly picked?: readonly string[]; readonly load?: RunLoad; readonly proof?: GateProof; /** The project's own word asked for it: its `.briefy.json`, at the base or on the branch. */ readonly declared?: true; /** Its own files this task changed, run as the base has them (`workers/check-files.ts`). */ readonly pinned?: readonly string[]; readonly execution?: import('../core/events.js').CheckExecution; /** The files it is declared to keep, as kept (`kept.ts`). */ readonly kept?: readonly import('../core/events.js').KeptFile[] };
/** `ungated`: no check ran for real, so the work is done and nothing proved it — said so on the task's row, never
 *  `verified` (`ui/forms.ts`). `timedOut`: refused by checks killed at their cap and nothing else — the user's card to
 *  accept or run again, never a failed task (`recourse.ts`).
 *
 *  **`own`: what the checks the task's own `.briefy.json` added beside the project's said** (`gateOf`), each run as a
 *  project check is, and never among `checks`. Every reader of `checks` judges the project's proof — what vouches, the
 *  tests a review may take as passing, the full-auto hold, the receipts — and
 *  a one-line `echo` of the test marker must never pass for it. So they are apart. A red one refuses the work all the same: `passed` reads both lists, and the verifier's row `OWN_REFUSED` among `checks` names it for the
 *  refusal (`recourse.ts`, `verifierPrompt`). What a green one kept is saved (`core/made.ts`, `kept-saved.ts`). Absent
 *  where the task added none. */
export type Verification = { readonly passed: boolean; readonly checks: readonly Check[]; readonly own?: readonly Check[]; readonly ungated?: true; readonly timedOut?: true };

export const WARNING = 'warning: ';
/** A check that never fails the round — the report's paperwork, against the work the branch holds: `fault` is what
 *  the report got wrong, or null, and `fine` what it got right. */
const warned = (name: string, fault: string | null, fine: string): Check => (fault === null ? { name, ok: true, evidence: fine } : { name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

/** **Briefy's own checks send work back once, and never end it**: a test file that lost cases, a file left uncommitted
 *  beside the commits. The worker hears the reason once; after that what they find is said on the verdict. */
const onceOnly = (c: Check, { sentBack }: Pick<VerifyInput, 'sentBack'>): Check => (c.ok || sentBack === undefined ? c : sentBack(c.name) ? warned(c.name, c.evidence, '') : { ...c, once: true });

const EVIDENCE_CHARS = 600;
/** What a check that never started says (`command`): its launch failed, or it never had a lane of the machine's queue. */
const notRun = (e: Error): string => `did not run: ${e instanceof NotLaunched ? '' : 'no lane in the machine’s check queue — '}${e.message}`;

/** The last `EVIDENCE_CHARS` of what a check printed, in whole lines **measured with their numbers masked**: a cut inside a
 *  duration, or one a longer duration moved, keyed two rounds of one failure as two (`red-since.ts failureKey`), and the same
 *  check ran a third time. The last line, when it alone is over the budget, is cut to it and opens with the cut's mark. */
const tail = (text: string): string => {
  const lines = text.trim().split('\n');
  let from = lines.length - 1;
  const last = lines[from] ?? '';
  let size = numbersMasked(last).length;
  if (size > EVIDENCE_CHARS) return `${CUT_BEFORE}${last.slice(1 - EVIDENCE_CHARS).replace(/^[\uDC00-\uDFFF]/u, '')}`;
  while (from > 0) {
    size += numbersMasked(lines[from - 1] ?? '').length + 1;
    if (size > EVIDENCE_CHARS) break;
    from -= 1;
  }
  return lines.slice(from).join('\n');
};

// The scripts a check runs are the worker's own commits: they run where the worker ran, with what the worker
// had — never with the daemon's environment (M11.1: the gate meant to catch a bad task was the thing that ran it).
//
// **A run with no test in it is neither the worker's failure nor a pass** (`nothing-ran.ts`: pytest's exit 5, go's and
// cargo's own word at exit 0): said `ungated`, and never held against the work.
//
// `whole`: the evidence is every line the run printed, both streams, never its tail — for a reader that looks for its
// own words anywhere in the output (`base-red.ts`).
//
// Each run waits for a lane of the machine's one check queue first, never counted against `ms`, and is killed as a
// whole group at it (`check-lane.ts runCheck`). A run never rejects, so a rejection is a lane that could not be had —
// the daemon gone, the host's link broken: it ran nothing, and says the queue's own words.
//
// `timed`: handed all the run printed, cut at its cap or not, before its tail is taken — the per-file times a test
// check keeps (`test-near.ts keepDurations`), never put on the Check, which a receipt stores whole.
// `signal`: stops it waiting or running — the progress watch's, whose run of the gate ends with it (`gate-run.ts`).
/** No lane is Briefy's own machinery failing, never the work's red: it is tried once more before it is said. */
const twice = async <T>(lane: () => Promise<Result<T, Error>>): Promise<Result<T, Error>> => {
  const tried = await lane();
  return tried.ok ? tried : lane();
};
export const command = async (cwd: string, name: string, jailed: Jailed, o: { readonly ms?: number; readonly whole?: true; readonly timed?: (stdout: string, run: CheckRun) => void; readonly signal?: AbortSignal } = {}): Promise<Check> => {
  const ms = o.ms ?? KILL.verifyTimeoutMs;
  const laned = await twice(() => tryCatch(() => runCheck(cwd, jailed, { ms, until: (s) => vitestStartupError(s) !== null, ...(o.signal === undefined ? {} : { signal: o.signal }) })));
  if (!laned.ok) return { name, ok: false, notChecked: true, evidence: notRun(laned.error) };
  o.timed?.(laned.value.stdout, laned.value); const of = { ...runFacts(laned.value), execution: executionOf(`${laned.value.stdout}\n${laned.value.stderr}`) };
  const ran = ranOf(laned.value);
  const said = `${ran.stdout}\n${ran.stderr}`;
  const idle = idleRow(ran, tail(said), ranNothing);
  if (idle !== null) return { name, ...idle, ...of };
  if (ran.exit === 0) return { name, ok: true, evidence: o.whole === true ? said.trim() : tail(countedOutput(ran.stdout, said)), ...of };
  // Only the last words are capped: failedBy reads all of said to retain every clone's two locations.
  const red = o.whole === true ? { evidence: said.trim(), words: said.trim() } : failedBy(ran, said, tail(said), ms);
  return { name, ok: false, exit: ran.exit, ...red, ...redDigest(ran, said, await printedSpellings(cwd)), ...(await checkLog(cwd, name, said, red.evidence)), ...failingOf(said), redCases: redCasesOf(said), failedCases: failedCasesOf(said), caseErrors: [...failuresOf(said)], ...of, ...(ran.killed ? { timedOut: true } : {}) };
};

/** The file on disk, as the blob it would be — '' when there is no file. The disk and not the index: the checks run
 *  on the disk, and an index bit can hide an edit from `git status` and from every diff (R20 pass 8, B3). */
const blobOnDisk = (cwd: string, path: string): Promise<string> => daemonGit(cwd, ['hash-object', '--', path]).then((r) => (r.ok ? r.value : ''));

/** **What the disk holds at a path git holds `blob` at.** Missing is an edit: the checks ran on a disk without a file the
 *  branch has (`hiddenEdits` says which may be left out on purpose). */
type OnDisk = 'same' | 'edited' | 'missing';
const onDisk = (disk: string, blob: string): OnDisk => (disk === blob ? 'same' : disk === '' ? 'missing' : 'edited');

/** Index entries marked skip-worktree (`S`) or assume-unchanged (lower case) — the two bits that take a path out of
 *  `git status` — as `[path, index blob, bit]`. */
const FLAGGED = /^(S|[a-z]) \d+ ([0-9a-f]+) \d+\t(.+)$/su;
/** The same marks, as the process thread keeps them from the whole listing (`LISTING_BYTES`). */
const MARKED = '^(S|[a-z]) ';

/** **Edits git status does not show**. A worker can set either bit — the worktree's index is its own — then edit or
 *  delete the file, and a clean tree would vouch for checks run on one no commit holds. The one missing file that is no
 *  such edit: a path a sparse checkout leaves out, which git marks skip-worktree itself, and a new checkout inherits. Nor is a rules file git leaves alone on
 *  Briefy's word (row 52): its index holds the repo's own text, an edit the task made to it staged by the reading of
 *  uncommitted work that runs first, so what its file holds besides is Briefy's block. Nor is a path the checkout could
 *  not hold as its commit has it, which Briefy marked when it was cut (`unfaithful.ts`): that reading names an edit to
 *  one, from the bytes its file held at the cut. */
const hiddenEdits = async (cwd: string, repo: string | undefined): Promise<Result<readonly string[], string>> => {
  // **Every file is listed, and only the marked ones are read here**: a big repo's whole listing overflows a buffer, so
  // the process thread keeps the marked records; a listing that cannot be read is said, never taken for a clean one.
  const listed = await daemonGit(cwd, ['ls-files', '-v', '-s', '-z'], { raw: true, maxBuffer: LISTING_BYTES, keep: MARKED });
  if (!listed.ok) return err(`the index could not be listed for hidden edits: ${listed.error.message.split('\n')[0] ?? ''}`);
  const own = await unfaithfulNames(cwd);
  const flagged = listed.value.split('\0').flatMap((l) => { const m = FLAGGED.exec(l); return m === null ? [] : [{ bit: m[1] ?? '', blob: m[2] ?? '', path: m[3] ?? '' }]; }).filter((f) => !keptByBriefy(cwd, f.path) && !own.has(f.path));
  const read = await Promise.all(flagged.map(async (f) => ({ ...f, said: onDisk(await blobOnDisk(cwd, f.path), f.blob) })));
  const outside = await leftOut(repo, read.filter((f) => f.said === 'missing' && f.bit === 'S').map((f) => f.path));
  return ok(read.filter((f) => f.said === 'edited' || (f.said === 'missing' && !outside.has(f.path))).map((f) => f.path));
};

export const clean = async (cwd: string, repo: string | undefined): Promise<Check> => {
  // The rules files Briefy writes at spawn are the harness's, not the worker's: never "uncommitted". So is
  // the `node_modules` link `deps.ts` makes: a repo ignoring `node_modules/` (the slash means a directory) still
  // lists the symlink as untracked, and every task on such a repo was refused as uncommitted (found live, 17.2).
  // The same reading a reclaim keeps a checkout on (`uncommittedWork`, R7), which also names every other installed
  // directory `deps.ts` links in.
  const r = await uncommittedWork(cwd);
  if (!r.ok) return { name: 'committed', ok: false, evidence: r.error.message };
  const marked = await hiddenEdits(cwd, repo);
  if (!marked.ok) return { name: 'committed', ok: false, evidence: marked.error };
  const hidden = marked.value;
  if (hidden.length > 0) return { name: 'committed', ok: false, evidence: `edited or deleted but hidden from git status: ${hidden.join(', ')} — marked skip-worktree or assume-unchanged in the index, so the checks ran on a tree no commit holds; clear the mark and commit or undo the change` };
  const dirty = r.value;
  return { name: 'committed', ok: dirty === '', evidence: dirty === '' ? 'working tree clean' : `${await unfaithfulSaid(cwd, dirty)}uncommitted:\n${tail(dirty)}` };
};

/** The two ends of a `<from>..<to>` range. */
const endsOf = (range: string): { readonly from: string; readonly to: string } => {
  const [from = '', to = ''] = range.split('..');
  return { from, to };
};

/** Every path a range of this branch changed (`<from>..<to>`, git's own spelling), minus the checks contract the
 *  harness itself commits. Read once and handed to the checks that need it (R7). */
export const changedIn = async (cwd: string, range: string, flags: readonly string[] = []): Promise<readonly string[] | null> => {
  const git = (args: readonly string[]) => daemonGit(cwd, args, { raw: true });
  const [r, common] = await Promise.all([
    git(['diff', '--name-only', ...flags, range]), git(['rev-parse', '--git-common-dir']),
  ]);
  if (!r.ok) return null;
  // The checks contract `/checks write` commits is the harness's own, not the worker's change (R20 review). A rules
  // file is not left out any more (row 52): nothing of Briefy's in one reaches a commit, so one in the range is an
  // edit of the repo's own text — hidden here along with Briefy's copy while that copy could be committed.
  const paths = r.value.split('\n').filter((l) => l !== '' && l !== DECLARATION);
  const main = common.ok ? await git([`--git-dir=${common.value.trim()}`, 'symbolic-ref', '--short', 'HEAD']) : common;
  if (!main.ok || main.value.trim() === '') return paths;
  const { from, to } = endsOf(range), branch = main.value.trim();
  const [onMain, merged] = await Promise.all([
    git(['merge-base', '--is-ancestor', to, branch]), git(['merge-base', to, branch]),
  ]);
  if (!saidNo(onMain) || !merged.ok) return paths;
  // Only main merged after the base narrows the diff; clean task landings and ranges on main keep every path.
  if (!saidNo(await git(['merge-base', '--is-ancestor', merged.value.trim(), from]))) return paths;
  // First-parent history retains the task's earlier edits even when main independently made the same change.
  const own = await git(['log', '--first-parent', '--diff-merges=combined', '--name-only', '--format=', ...flags, range]), names = new Set(own.ok ? own.value.split('\n') : paths);
  return paths.filter((l) => names.has(l));
};

/** Every path a range touched, a renamed file under both its names: what a check's `covers` is asked about
 *  (`checks.ts covered`), where `changedIn` says only the new name. */
export const touchedIn = (cwd: string, range: string): Promise<readonly string[] | null> => changedIn(cwd, range, ['--no-renames']);

/** "Did the summary drop anything" (pain 4, E16): every path the branch changed since its base is in the report's
 *  changes — said, not refused.
 *  The list is read from the commits now (`workers/committed.ts`), so what is left to say is a path the worker named
 *  that matches none of them (`unheld`), quoted whole as it wrote it; an omission is still said where git could not be read for it. */
const summarised = (changed: readonly string[], report: Report): Check => {
  const reported = new Set(report.changes.map((c) => c.path));
  const dropped = changed.filter((path) => ![...reported].some((p) => p === path || path.endsWith(p) || p.endsWith(path)));
  const faults = [...(dropped.length === 0 ? [] : [`report omits: ${dropped.join(', ')}`]), ...(report.unheld === undefined ? [] : [`report lists paths that match no file its commits changed: ${report.unheld.map((path) => `“${path}”`).join(', ')}`])];
  return warned('summary', faults.length === 0 ? null : faults.join('; '), `${String(changed.length)} changed paths all reported`);
};

const NAME_CHARS = 90;
const clip = (text: string): string => (text.length <= NAME_CHARS ? text : `${text.slice(0, NAME_CHARS)}…`);

/** **Code that no declared check ran on** is never sent back for one: the contract row already says `ungated`, and the
 *  chat says once per project what gates work there (`memory/first-ungated.ts`). Where only the branch's own checks ran, a note says they vouch for nothing yet. */
export const PROJECT_CHECK = 'project check';
const UNPROVEN_OWN = `no check ${DECLARATION} declares where this lands ran on this change: only checks this branch added did, and they vouch for nothing until they land — read them before you merge`;
/** What ran for real on the work: the project's declared checks, only the task's own, or nothing. */
type ProvedBy = 'project' | 'own' | 'none';
const unprovenBy: Readonly<Record<ProvedBy, readonly Check[]>> = { project: [], own: [warned(PROJECT_CHECK, UNPROVEN_OWN, '')], none: [] };

/** What the branch changed, judged: the summary check first — it is the one the caller places among the others —
 *  then what the change did to the base's test files, and code no check ran on. A diff that could not be read is one check. */
const whatChanged = async (o: { readonly cwd: string; readonly base: string; readonly report: Report; readonly by: ProvedBy }): Promise<readonly Check[]> => {
  const changed = o.base === '' ? null : await changedIn(o.cwd, `${o.base}..HEAD`);
  if (changed === null) return [{ name: 'summary', ok: o.base === '', evidence: o.base === '' ? 'no base recorded' : 'could not read the diff' }];
  const tests = await testsTouched(o.cwd, o.base, (await touchedIn(o.cwd, `${o.base}..HEAD`)) ?? changed);
  return [summarised(changed, o.report), warned(TEST_FILES, tests === '' ? null : `${tests} — read why before you merge`, 'no test file of the base changed'), ...(changed.some(isCode) ? unprovenBy[o.by] : [])];
};

export type VerifyInput = { readonly cwd: string; /** The task's branch, which lands: absent where the checkout itself does. */ readonly branch?: string | undefined; /** Whether the worker has heard this check of Briefy's own already: what it finds now is a note (`onceOnly`). */ readonly sentBack?: ((check: string) => boolean) | undefined; /** Filed by `/checks` at the user's terminal: its own checks gate it as the project's would. */ readonly asked?: boolean | undefined; readonly base: string; readonly mode: Mode; readonly report: Report; readonly jail: Jail; /** What a goal's check stands on (`receipts.ts`). */ readonly packages?: Stood; /** This task's signed identity (§5): a report may answer this brief or say nothing, never another one. */ readonly briefId?: string; /** The repository the checkout was cut from (`Worktree.repo`, Briefy's own record): the one place a sparse checkout is read from. Absent — an eval, a daemon with no goals — and a run task verifies as it always did. */ readonly repo?: string; /** A run task's checks in the paired Chrome (T5, `browse-run.ts`): the app on the task's port, driven on the brief. Absent — an eval, a daemon with no goals — and a run task verifies as it always did. */ readonly browse?: () => Promise<readonly Check[]>; /** Every check's full form, its scoped form never — what `/merge` runs on the merged tree (`merge-after.ts`). */ readonly full?: true; /** Every file a goal changed, for the declared test check to reach on its combined branch; empty where it changed none. */ readonly goalTests?: readonly string[]; /** The commit the checks are read at — the tip of the branch the task lands on (`checks.ts taskChecks`); absent, the base. */ readonly checksRef?: string; /** The declared checks the task was filed to turn green: run whole, whatever the change touched. */ readonly mustPass?: readonly string[] | undefined; /** A task's own checkout: its packages brought to its lockfile before its checks run (`worktree.ts freshenInstalls`), said on the contract's line; `before` is called just before what it holds is swapped. A goal's is reinstalled by its caller (`goal-check.ts`); a room's is left as it is, for nothing tells Briefy what the person runs there. */ readonly ownInstall?: { readonly before: () => void } };

/** Is this report an answer to the brief that was sent? The signature is HMAC'd with a key that never leaves the
 *  install, so a worker cannot mint one for a brief it was not given — it can only copy the string it was handed,
 *  or say nothing. Saying nothing passes: a worker on a terminal is given no schema at all, and failing every one
 *  of those would be a gate on the adapter rather than on the work. Naming a *different* brief is said, and the
 *  work is judged by its checks all the same: a hash binds the report to a brief, never to the truth of what it claims.
 *  Everything the report says about the work is still re-run below, which is where "done" comes from. */
const answersIts = (id: string, report: Report): readonly Check[] => {
  if (id === '') return [];
  const claimed = (report.brief ?? '').trim();
  return [warned('brief', answersBrief(claimed, id) ? null : `the report answers ${clip(claimed)}, not this brief`, namesABrief(claimed) ? 'the report answers this brief' : 'the report names no brief')];
};

/** One answer and what it rests on. */
type Said = { readonly ok: boolean; readonly evidence: string; /** Nothing beyond the base was committed. */ readonly empty?: true };
/** What the mode asks of the log, and for a commit how many changes the report claimed: the refusal names the files that are not there. */
type Wants = { readonly wants: 'no commit' } | { readonly wants: 'a commit'; readonly claimed: number };

/** The files a report claims: its commits' list and what it named besides them (`unheld`), so a report on an empty
 *  branch that names files is still told they are not on it. */
export const claimedBy = (report: Report): number => report.changes.length + (report.unheld?.length ?? 0);

const EMPTY_BRANCH = 'nothing was committed — the branch is exactly its base';
/** Commits that come to no change. Their count is left out: a worker that takes its work out once more is one failure
 *  twice, so one retry (`arbiter.ts mayRetry`), and an undo that was asked for ends the way `recourse.ts` reads. */
const NO_CHANGE = 'no change was committed — the branch has commits, and every file is as its base has it';
const UNDONE = 'where taking the change out is what was asked, commit nothing more and report no changes, its summary saying why';

/** The two ways a branch can hold nothing beyond its base: with a report that claims changes anyway, and honestly. Both
 *  are a refusal, and the sentence says which one it is rather than accusing every empty branch of lying. `count`: its
 *  commits, where it has any and they come to no change. */
const nothingCommitted = (claimed: number, count: number): string => {
  const said = claimed === 0 ? 'so there is nothing to merge' : `and the report names ${String(claimed)} changed ${claimed === 1 ? 'file' : 'files'} that are not on it`;
  return count === 0 ? `${EMPTY_BRANCH}, ${said}` : `${NO_CHANGE}, ${said}; ${UNDONE}`;
};

/** Whether the commits since `base` change any file: their trees, compared whole, so no diff setting hides one. An empty
 *  commit, or work added then reverted, is commits and no change. **A merge that brings a branch in counts as a change of
 *  its own**: it may resolve to what already stood, and its merge commit is then the whole of the work. One that only
 *  takes in what the base already holds — the landing branch itself — brought nothing. */
const changesSince = async (cwd: string, base: string): Promise<Result<boolean, string>> => {
  const trees = await daemonGit(cwd, ['rev-parse', `${base}^{tree}`, 'HEAD^{tree}']);
  if (!trees.ok) return err(trees.error.message);
  const [was, now] = trees.value.trim().split('\n');
  if (was !== now) return ok(true);
  const merges = await daemonGit(cwd, ['rev-list', '--merges', '--parents', `${base}..HEAD`]);
  if (!merges.ok) return err(merges.error.message);
  // Each line is the merge, the parent it was made on, then the ones it brought in.
  const brought = [...new Set(merges.value.split('\n').flatMap((line) => { const [, , ...tips] = line.trim().split(' '); return tips; }))];
  const fresh = await Promise.all(brought.map(async (tip) => !(await daemonGit(cwd, ['merge-base', '--is-ancestor', tip, base])).ok));
  return ok(fresh.some(Boolean));
};

/** An implement task's log: its commits must change something. */
const changedSince = async (o: { readonly cwd: string; readonly base: string; readonly claimed: number }, count: number, commits: string): Promise<Said> => {
  const changed = count === 0 ? ok(false) : await changesSince(o.cwd, o.base);
  if (!changed.ok) return { ok: false, evidence: changed.error };
  if (changed.value) return { ok: true, evidence: `working tree clean, ${commits} on the branch` };
  return { ok: false, evidence: nothingCommitted(o.claimed, count), empty: true };
};

/** What a branch added since it forked, read in the direction the mode asks for: a review must add nothing, an
 *  implement task must add something. The polarity belongs to the caller: one `ok` shared by both contracts asks neither.
 *  No base recorded refuses nothing in either direction: without a fork point the question cannot be asked, and the
 *  base is the harness's to record, never the worker's to choose — the same answer the summary check gives. */
const committedSince = async (o: Pick<VerifyInput, 'cwd' | 'base' | 'branch'> & Wants): Promise<Said> => {
  const away = await awayOf({ path: o.cwd, branch: o.branch ?? '' });
  if (away !== null) return { ok: false, evidence: `what is checked is not what lands: the checkout is ${away}. \`git merge ${o.branch ?? ''}\` there brings the two together` };
  if (o.base === '') return { ok: true, evidence: 'no base recorded' };
  const r = await daemonGit(o.cwd, ['rev-list', '--count', `${o.base}..HEAD`]);
  if (!r.ok) return { ok: false, evidence: r.error.message };
  const count = Number(r.value); const commits = `${String(count)} commit${count === 1 ? '' : 's'}`;
  if (o.wants === 'no commit') return { ok: count === 0, evidence: count === 0 ? 'working tree clean, nothing committed' : `${commits} on a branch that was only to be read` };
  return changedSince(o, count, commits);
};

/** The working tree and the commit log as one verdict. An uncommitted edit is said first: it is the thing to do next, and
 *  what the log holds means something only once the tree has nothing left in it. */
const treeAndLog = (name: string, tree: Check, commits: Said): Check => ({ name, ok: tree.ok && commits.ok, evidence: tree.ok ? commits.evidence : tree.evidence, ...(tree.ok && commits.empty === true ? { empty: true as const } : {}) });

/** A review is verified too, by its own contract (A3): it read the change, and it changed nothing.
 *
 *  **`read the change` is the whole gate on a review.** Every other mode is held to the repo; a review commits nothing for
 *  a check to run on, so the checks below pass one that was refused every read. Its own crosses are read instead. */
const reviewed = async ({ cwd, base, report, repo, sentBack }: Pick<VerifyInput, 'cwd' | 'base' | 'report' | 'sentBack'> & { readonly repo: string | undefined }): Promise<Verification> => {
  // Committing is changing: a reviewer that commits its edits would otherwise pass the gate meant to stop it.
  const commits = await committedSince({ cwd, base, wants: 'no commit' });
  const found = `${String(report.findings.length)} finding${report.findings.length === 1 ? '' : 's'} at confidence ${confidenceOf(report.confidence)}`, ran = reviewRan(report), name = 'read the change';
  // One that names what it could not read has answered: the review loop retries it and says it (`review.ts conclude`).
  const read = unreadIn(report) !== '' ? warned(name, `${notRead(report)} · ${found}`, '') : { name, ok: ran, evidence: ran ? `the reviewer stands behind its reading — ${found}` : notRead(report) };
  const checks = [read, onceOnly(treeAndLog('changed nothing', await clean(cwd, repo), commits), { sentBack })];
  return { passed: noneRed(checks), checks };
};

/** The gate: the checks the base declares (`checks.ts declaredChecks`, the one answer to which are declared), and the
 *  contract row that says where they came from. They are the developer's: a check the branch declares under a new name
 *  runs beside them (`checks.ts addedAt`), at most three, each in a project check's longest time — also where the base
 *  declares none, such as a project the task itself sets up. One under a base check's name is the base's, and a base
 *  check the branch deleted still runs.
 *  **An added check only adds proof**: red, it refuses the work; green, it keeps its files. What it says is the
 *  verdict's `own`, never among its `checks`, so it never vouches: where none of the project's ran for real the verdict
 *  is `ungated`, and the merge says so. */
export const gateOf = async (cwd: string, base: string, at?: string): Promise<{ readonly contract: Check; readonly gate: readonly DeclaredCheck[]; readonly declared: readonly DeclaredCheck[]; readonly added: readonly DeclaredCheck[] }> => {
  const declared = await declaredChecks(cwd, at ?? base), added = await addedAt(cwd, { declared, base, at });
  return { contract: { name: 'checks', ok: contractHolds(declared), evidence: added.said === '' ? declared.note : `${declared.note} · ${added.said}` }, gate: [...declared.checks, ...added.checks], declared: declared.checks, added: added.checks };
};

/** The contract, as what ran says it held: gated by whatever of the project's and the rules' ran for real (`ran`) —
 *  never by the task's own (`own`) — and where nothing did — no check, or only pytest collecting nothing — `ungated`, in
 *  words a reader of the verdict cannot take for a pass: where the task's own ran for real, that none of the project's
 *  did (`UNGATED_OWN`), never that no check ran beside a green one. */
const provedBy = (ran: readonly Check[], own: readonly Check[]): ProvedBy => (ran.some((c) => c.ungated !== true) ? 'project' : own.some((c) => c.ungated !== true) ? 'own' : 'none');
const gatedBy = (contract: Check, by: ProvedBy): Check => (by === 'project' ? contract : { ...contract, ungated: true, evidence: `${by === 'own' ? UNGATED_OWN : UNGATED} · ${contract.evidence}` });
/** **The verifier's row for a refusal by the task's own checks** (`Verification.own`), and none where they all passed:
 *  red, so it vouches for nothing, and what a refusal names and sends back — each red one by its name on one line, then
 *  its words. Never one of theirs among the project's rows. Red only by running past their time, it is marked timed out:
 *  the user's to run again or take, as a project check's is, never the judge's (`check-words.ts lateAlone`). */
export const OWN_REFUSED = 'the task’s own checks';
export const ownRefused = (own: readonly Check[], red = own.filter((c) => !c.ok)): readonly Check[] => (red.length === 0 ? [] : [{ name: OWN_REFUSED, ok: false, declared: true, speaksFor: red.map((c) => c.name), evidence: red.map((c) => `${nameSaid(c.name)}: ${withRefused(c)}`).join('\n'), ...(red.every(lateAlone) ? { timedOut: true as const } : {}) }]);
/** Each own check gates the task where the project declares checks, the user asked (`/checks`) or it builds the work; elsewhere a red one goes back once, then is a note. */
const ownHeld = (own: readonly Check[], o: { readonly declares: boolean } & Pick<VerifyInput, 'asked' | 'sentBack'>): { readonly rows: readonly Check[]; readonly counted: readonly Check[] } => {
  const held = own.filter((c) => o.asked === true || o.declares || c.builds === true), rest = own.filter((c) => !held.includes(c));
  return { rows: [...ownRefused(held), ...ownRefused(rest).map((c) => onceOnly(c, o))], counted: held };
};
const ungatedIf = (contract: Check): Pick<Verification, 'ungated'> => (contract.ungated === true ? { ungated: true } : {});

/** **A check's own command, once, on the tree as it stands**, its receipt standing in where this exact tree has one: one
 *  command, whatever the base, asked as the merge gate asks it (`merge-after.ts runnerIn`), so one's pass is the other's.
 *  What a room's quiet check runs, and what a task that changed nothing runs of its test check. A failure carries the
 *  command it ran: `test -f hello.txt` exits 1 saying nothing, and the name alone says less. */
export const wholeRun = (cwd: string, gated: Jail, receipt: ReturnType<typeof receiptsFor>, signal?: AbortSignal) => (c: DeclaredCheck): Promise<Check> => receipt({ purpose: 'run', declared: c, lines: [c.run], ms: checkLimitMs(c), changed: null, base: '' }, async () => keeping(cwd, c, saidTimedOut(await command(cwd, c.name, gated.wrap('/bin/sh', ['-c', c.run]), { ms: checkLimitMs(c), ...(signal === undefined ? {} : { signal }) })), { probe: probeIn(gated, signal) })).then((ran) => (ran.ok ? ran : { ...ran, evidence: `$ ${c.run}\n${ran.evidence}` }));

/** The repo's own checks, run in `jail` on the checkout as it stands — nothing committed asked for, no report read:
 *  what a room's quiet check after a turn is (rooms task row 6, `room-checks.ts`). None where the repo declares none
 *  and none is found. */
export const repoChecks = async (cwd: string, base: string, jail: Jail): Promise<readonly Check[]> => {
  const { gate } = await gateOf(cwd, base);
  const gated = jail.forChecks(); const where = { cwd, boundary: gated, tidy: () => clean(cwd, undefined) };
  // One after another, each in the time its repo gives it (`core/series.ts`).
  return recordedGate({ ...where, checks: gate, kind: 'full' }, () => inSeries(gate, wholeRun(cwd, gated, receiptsFor(where))));
};

/** A run task is asked to run something and say what happened; there is nothing to commit and nothing to diff —
 *  and, where it asked for a test, the browser's findings ride along as checks that never refuse (T5, D9).
 *  Investigate and browse produce reports, not code. */
const reported = async (mode: Mode, browse: VerifyInput['browse']): Promise<Verification> => ({ passed: true, checks: mode === 'run' && browse !== undefined ? await browse() : [] });


/** A task's checkout brought to its lockfile before its checks (`VerifyInput.ownInstall`): the line said. */
const installedFor = (cwd: string, repo: string | undefined, own: VerifyInput['ownInstall']): Promise<string> => (own !== undefined && repo !== undefined ? freshenInstalls({ repo, path: cwd }, own) : Promise.resolve(''));
/** The contract's line, with what was installed for the checks where anything was. */
const saidInstalled = (contract: Check, installed: string): Check => (installed === '' ? contract : { ...contract, evidence: `${contract.evidence} · ${installed}` });

/** **An empty branch goes back at once where its report names changes, or its tree holds some**: no check would say more.
 *  Null where it holds work, or its report claims none on a clean tree: saying so proves nothing, so its checks run (`gate-run.ts`). */
const bareRefusal = async (o: Pick<VerifyInput, 'cwd' | 'report'> & { readonly repo: string | undefined }, log: Said): Promise<Check | null> => {
  const bare = log.empty === true ? treeAndLog('committed', await clean(o.cwd, o.repo), log) : null;
  return bare?.empty === true && claimedBy(o.report) === 0 ? null : bare;
};

/** Implement mode is verified by the repo: something committed and nothing left uncommitted, every declared check
 *  green, every change reported. The checks come from the base commit, and a declaration that cannot be read fails the
 *  gate. One that runs nothing holds and says so: `ungated` on the contract and on the verdict, never a plain pass. */
export const verifyWorktree = async ({ cwd, branch, base, mode, report, jail, briefId = '', repo, browse, full, goalTests, checksRef, mustPass, ownInstall, sentBack, packages, asked }: VerifyInput): Promise<Verification> => {
  const answers = answersIts(briefId, report);
  if (mode === 'review') return reviewed({ cwd, base, report, repo, sentBack });
  if (mode !== 'implement') return reported(mode, browse);
  const log = await committedSince({ cwd, branch, base, wants: 'a commit', claimed: claimedBy(report) });
  const bare = await bareRefusal({ cwd, repo, report }, log);
  if (bare !== null) return { passed: false, checks: [...answers, bare] };
  // A worker that added a package changed the lockfile under the packages the checkout was cut with: the right ones
  // first, or the checks run on the old (`kept-install.ts freshenedFor`). A receipt names the install it ran on.
  const installed = await installedFor(cwd, repo, ownInstall), lacked = await lackedRow({ repo, dir: cwd });
  // The tree is read before any check runs, so what a check leaves behind (`.build/`, `__pycache__`) is never the work's.
  // The checks read the checkout and never the report (`gate-run.ts`), each pass on this tree taken from its receipt.
  const tidy = await clean(cwd, repo), { contract, ran, own, keep, declares } = await gateChecks({ cwd, base, jail, repo, full, goalTests, checksRef, mustPass, packages });
  const by = provedBy(ran, own), [summary, ...deeper] = await whatChanged({ cwd, base, report, by: contract.ok ? by : 'project' });
  // Nothing on the branch is no work, whatever is said of it; a file left beside the commits is a note once it was sent back.
  const committed = onceOnly(treeAndLog('committed', tidy, log), { sentBack: log.ok ? sentBack : undefined }); const said = gatedBy(saidInstalled(contract, installed), by);
  const mine = ownHeld(own, { asked, declares, sentBack });
  const judged = [...answers, committed, ...(summary === undefined ? [] : [summary]), said, ...ran, ...mine.rows, ...deeper.map((c) => onceOnly(c, { sentBack }))];
  await keep(ran, judged); /* the note of `lacked` is no finding of a check */ const checks = [...judged, ...lacked]; return { passed: noneRed([...checks, ...mine.counted]), checks, ...(own.length === 0 ? {} : { own }), ...ungatedIf(said), ...timedOutBeside(checks, own) };
};

/** How a report the verifier refused for the last time reads as the task's outcome, and how a reader tells that
 *  one failure from every other: a light worker is re-placed on the vendor's worker for exactly this
 *  ending, so its prefix is spelled here alone. */
const REFUSED = CHECKS_REFUSED;

export const refusedBy = (names: readonly string[]): string => `${REFUSED}${names.join(', ')} failed`;

export const wasRefused = (error: string): boolean => error.startsWith(REFUSED);

/** A red check's words, and what its run was refused under them. */
export const withRefused = (c: Check): string => [c.evidence, refusedSaid(c)].filter((said) => said !== '').join('\n· ');
const listed = (checks: readonly Check[]): string => checks.map((c) => `- ${c.name}: ${withRefused(c)}${c.log === undefined ? '' : `\n${c.log}`}`).join('\n');

/** What the next leg reads: what refused the report, then what was only said — the warnings are not why it is
 *  going back, and a worker that fixes them with the rest saves the reader a question. A flaky check is left out: it
 *  went green on its own, and a worker sent after it chases a failure that is not its own (task row 105). */
export const verifierPrompt = (v: Verification): string => {
  const warnings = v.checks.filter((c) => c.warning === true && !isFlaky(c) && !lackedIn(c));
  const also = warnings.length === 0 ? '' : `\nAlso, said and not refused — fix it with the rest:\n${listed(warnings.map((c) => ({ ...c, evidence: c.evidence.slice(WARNING.length) })))}`;
  return `The verifier rejected the report. Fix these and report again:\n${listed(v.checks.filter((c) => !c.ok))}${also}`;
};
