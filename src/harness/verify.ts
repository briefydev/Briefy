// The verifier gate (pain 9, E9): "done" is what the repo's own checks say, not what the worker claims. Runs in
// the worktree after a report, before the task reaches the developer; the evidence travels with the verdict.
//
// **The gate is the repo's, never the spec's** (the owner's #74, 2026-09-16). What refuses a report: something
// committed and nothing left uncommitted, the checks contract and every check it names green, the tester's files
// unedited, the suite not hollowed. The `accept:` lines — shell commands a model wrote into the spec — are gone:
// `npx serve -l 5000 … | grep root` failed three rounds on a port macOS holds while the build was green. What the
// report says about itself — every changed path named, every assumption restated — is a **warning**: said on the
// verdict and to the next leg, never a failed round. Paperwork is not the work.
import { KILL } from '../core/budgets.js';
import type { Mode } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { numbersMasked } from './arbiter.js';
import { ranNothing } from './nothing-ran.js';
import { addedAt, broughtAt, checkLimitMs, contractHolds, DECLARATION, declaredChecks, nameSaid, type DeclaredCheck } from './checks.js';
import { isFlaky } from './steady.js';
import { lateAlone, ownForm, saidTimedOut, timedOutBeside } from './verify-scope.js';
import { mutantsFor } from './mutants.js';
import { answersBrief, namesABrief } from './identity.js';
import type { Jail } from '../workers/jail.js';
import { confidenceOf, type Report } from '../workers/report.js';
import { keptByBriefy } from '../workers/rules-files.js';
import { leftOut } from './verify-sparse.js';
import { constraintsKept } from './constraints-kept.js';
import { freshenInstalls, uncommittedWork } from '../workers/worktree.js';
import { unfaithfulNames, unfaithfulSaid } from '../workers/unfaithful.js';
import { daemonGit } from '../workers/daemon-git.js';
import { countedOutput, executionOf, failedBy, failingOf, vitestStartupError } from './check-words.js';
import { lookedAt } from './page-look.js';
import { contentWords } from '../core/tokens.js';
import { CHECKS_REFUSED, RAN_NOTHING, TESTS_KEPT, UNGATED, UNGATED_OWN } from '../core/words.js';
import { parseSpec, runsTests, splitSpec, type Spec } from './spec.js';
import { notRead, reviewRan } from './reviewed.js';
import { ASSERTIONS, assertionsDropped, caseTextsAt, isRunnerConfig, saidNo, sameBlob, scriptsMoved, suiteDelta, SUITE_HELD, suiteHeld, testerWrote, testsAddedInSource, without, type ScriptMove, type SuiteChange, type Verdict } from './hollow.js';
import { inSeries } from '../core/series.js';
import { ranOf, runCheck, runFacts, type CheckRun, type Jailed, type RunLoad } from './check-lane.js';
import { recordedGate, receiptsFor, type GateProof } from './receipts.js'; import { gateChecks } from './gate-run.js';
import { isDocsTask } from './goal-docs.js'; import { redCasesOf, type RedCase } from './red-alone.js';
import { keeping } from './kept.js';
import { probeIn } from './kept-probe.js';

/** `rule`: the constraint this check enforces, when it is one — the S2 gate names it (M12, §4a). `warning`: what
 *  the check saw is said and the report holds — `ok` stays true, so every reader of "what refused it" stays right —
 *  and the next leg is told (`verifierPrompt`). `ungated`: it ran nothing — neither a pass nor the worker's failure
 *  (row 41, 2026-10-01) — so it holds nothing back and vouches for nothing. `timedOut`: killed at its cap — it proved
 *  nothing either way (`verify-scope.ts statusOf`). `scoped`: it ran its scoped form, on what the task changed (`checks.ts scopedRun`).
 *  `failing`: the test files a red check named (`check-words.ts failingFiles`) — what a red main is re-run with alone.
 *  `tests`: its declared check runs tests (`spec.ts runsTests`) and it ran them — a red one is the throw-probe's,
 *  whatever it printed. `unrun`: red with no test run, from a selection error or empty budget: no test to probe.
 *  `notChecked`: a selection error with no checked result (`verify-scope.ts statusOf`), as stored `task.verified` rows carry it.
 *  `exit` and `firstError`: a selector's exit and first diagnostic, where a stored check recorded them.
 *  `reused`: not run, because the same request passed on this exact committed tree before (`receipts.ts`).
 *  `picked`: the test files its selection picked (`verify-scope.ts scopedCheck`). `ranMs` and `load` (the one-minute load
 *  average at its start and end, `check-lane.ts runCheck`) tell a cap kill from a slow file, a loaded machine or a hang.
 *  `execution`: cases actually started by file, files red at setup before any case, and files omitted by selection;
 *  absent on older evidence, which cannot establish execution. */
export type Check = { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly exit?: number | null; readonly firstError?: string; readonly rule?: string; readonly warning?: true; readonly ungated?: true; readonly timedOut?: true; readonly notChecked?: true; readonly scoped?: true; readonly failing?: readonly string[]; readonly tests?: true; readonly unrun?: true; readonly reused?: true; readonly redCases?: readonly RedCase[]; readonly ranMs?: number; readonly picked?: readonly string[]; readonly load?: RunLoad; readonly proof?: GateProof; /** The project's own word asked for it: its `.briefy.json`, at the base or on the branch — never a check Briefy guessed (`detect.ts`). */ readonly declared?: true; readonly execution?: import('../core/events.js').CheckExecution; /** The files it is declared to keep, as kept (`kept.ts`). */ readonly kept?: readonly import('../core/events.js').KeptFile[] };
/** `ungated`: no check ran for real, so the work is done and nothing proved it — said so on the task's row, never
 *  `verified` (`ui/forms.ts`). `timedOut`: refused by checks killed at their cap and nothing else — the owner's card to
 *  accept or run again, never a failed task (`recourse.ts`).
 *
 *  **`own`: what the checks the task's own `.briefy.json` added beside the project's said** (`gateOf`), each run as a
 *  project check is, and never among `checks`. Every reader of `checks` judges the project's proof — what vouches, the
 *  tests a review may take as passing, a goal's tested files, the full-auto hold, the receipts — and the read of the
 *  second build found four that took a task's own check for the project's: a one-line `echo` of the test marker made a
 *  must-fix a nit, and a check of its own named `test` stood in for a goal's. So they are apart. A red one refuses the
 *  work all the same: `passed` reads both lists, and the verifier's row `OWN_REFUSED` among `checks` names it for the
 *  refusal (`recourse.ts`, `verifierPrompt`). What a green one kept is saved (`core/made.ts`, `kept-saved.ts`). Absent
 *  where the task added none. */
export type Verification = { readonly passed: boolean; readonly checks: readonly Check[]; readonly own?: readonly Check[]; readonly ungated?: true; readonly timedOut?: true };

const WARNING = 'warning: ';
/** A check that never fails the round — the report's paperwork, against the work the branch holds: `fault` is what
 *  the report got wrong, or null, and `fine` what it got right. */
const warned = (name: string, fault: string | null, fine: string): Check => (fault === null ? { name, ok: true, evidence: fine } : { name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

const EVIDENCE_CHARS = 600;
/** What a check that never had a lane of the machine's queue says before the queue's error (`command`). */
const NO_LANE = 'did not run: no lane in the machine’s check queue — ';

/** The last `EVIDENCE_CHARS` of what a check printed, in whole lines **measured with their numbers masked**. A cut
 *  that began mid-line began mid-number — `099709ms)` one round, `.46575ms)` the next — and the two rounds of one
 *  failure keyed as two (`arbiter.ts failureKey`), so the same check ran a third time (2026-09-18). A cut counted
 *  in raw characters still moved a whole line in or out when a duration grew a digit — `✖ sum (#ms)` kept one
 *  round, dropped the next (`light.test.ts`, red 1 run in 8 alone, 2026-09-26). The last line, when it alone is
 *  over the budget, is cut to it. */
const tail = (text: string): string => {
  const lines = text.trim().split('\n');
  let from = lines.length - 1;
  const last = lines[from] ?? '';
  let size = numbersMasked(last).length;
  if (size > EVIDENCE_CHARS) return last.slice(-EVIDENCE_CHARS);
  while (from > 0) {
    size += numbersMasked(lines[from - 1] ?? '').length + 1;
    if (size > EVIDENCE_CHARS) break;
    from -= 1;
  }
  return lines.slice(from).join('\n');
};

/** What a run left; `killed`: stopped for running past its time. */

/** The rule a check stands for, on the check; none where it stands for none. */
const ruleOf = (rule: string | undefined): { readonly rule?: string } => (rule === undefined || rule === '' ? {} : { rule });

// The scripts a check runs are the worker's own commits: they run where the worker ran, with what the worker
// had — never with the daemon's environment (M11.1: the gate meant to catch a bad task was the thing that ran it).
// Exported for the tester's leg, which runs the acceptance commands once at its own tip the same way (P10, R7).
//
// **A run with no test in it is neither the worker's failure nor a pass** (`nothing-ran.ts`: pytest's exit 5, go's and
// cargo's own word at exit 0): said `ungated`, and never held against the work.
//
// `whole`: the evidence is every line the run printed, both streams, never its tail — for a reader that looks for its
// own words anywhere in the output (`throw-probe.ts`).
//
// Each run waits for a lane of the machine's one check queue first, never counted against `ms`, and is killed as a
// whole group at it (`check-lane.ts runCheck`). A run never rejects, so a rejection is a lane that could not be had —
// the daemon gone, the host's link broken: it ran nothing, and says the queue's own words; read as the run's, its error
// was dropped and the check read 'did not run, saying nothing' (review of #817).
//
// `timed`: handed all the run printed, cut at its cap or not, before its tail is taken — the per-file times a test
// check keeps (`test-near.ts keepDurations`), never put on the Check, which a receipt stores whole.
// `signal`: stops it waiting or running — the progress watch's, whose run of the gate ends with it (`gate-run.ts`).
/** No lane is Briefy's own machinery failing, never the work's red: it is tried once more before it is said. */
const twice = async <T>(lane: () => Promise<Result<T, Error>>): Promise<Result<T, Error>> => {
  const tried = await lane();
  return tried.ok ? tried : lane();
};
export const command = async (cwd: string, name: string, jailed: Jailed, o: { readonly rule?: string; readonly ms?: number; readonly whole?: true; readonly timed?: (stdout: string, run: CheckRun) => void; readonly signal?: AbortSignal } = {}): Promise<Check> => {
  const ms = o.ms ?? KILL.verifyTimeoutMs;
  const laned = await twice(() => tryCatch(() => runCheck(cwd, jailed, { ms, until: (s) => vitestStartupError(s) !== null, ...(o.signal === undefined ? {} : { signal: o.signal }) })));
  if (!laned.ok) return { name, ok: false, evidence: `${NO_LANE}${laned.error.message}`, ...ruleOf(o.rule) };
  o.timed?.(laned.value.stdout, laned.value); const of = { ...ruleOf(o.rule), ...runFacts(laned.value), execution: executionOf(`${laned.value.stdout}\n${laned.value.stderr}`) };
  const ran = ranOf(laned.value);
  const said = `${ran.stdout}\n${ran.stderr}`;
  if (ranNothing(ran)) return { name, ok: true, ungated: true, evidence: `${RAN_NOTHING}: ${tail(said)}`, ...of };
  if (ran.exit === 0) return { name, ok: true, evidence: o.whole === true ? said.trim() : tail(countedOutput(ran.stdout, said)), ...of };
  // Only the last words are capped: failedBy reads all of said to retain every clone's two locations.
  const evidence = o.whole === true ? said.trim() : failedBy(ran, said, tail(said), ms);
  return { name, ok: false, evidence, ...failingOf(said), redCases: redCasesOf(said), ...of, ...(ran.killed ? { timedOut: true } : {}) };
};

/** The blob a commit holds at exactly this path, or '' where it holds none. Git's tree lookup is case-sensitive,
 *  so a case-only rename reads as a missing file here even on a disk that is not. */
const blobAt = (cwd: string, ref: string, path: string): Promise<string> => daemonGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}:${path}`]).then((r) => (r.ok ? r.value : ''));

/** The file on disk, as the blob it would be — '' when there is no file. The disk and not the index: the checks run
 *  on the disk, and an index bit can hide an edit from `git status` and from every diff (R20 pass 8, B3). */
const blobOnDisk = (cwd: string, path: string): Promise<string> => daemonGit(cwd, ['hash-object', '--', path]).then((r) => (r.ok ? r.value : ''));

/** **What the disk holds at a path git holds `blob` at** — the one reading both guards below take of it (R20 pass 9).
 *  They used to differ on a missing file: the tester's guard called it an edit, the hidden-edit check did not. **Missing
 *  is an edit**: the checks ran on a disk without a file the branch has. What may be left out on purpose is decided by
 *  each guard, and only one of them has a case (`hiddenEdits`). */
type OnDisk = 'same' | 'edited' | 'missing';
const onDisk = (disk: string, blob: string): OnDisk => (disk === blob ? 'same' : disk === '' ? 'missing' : 'edited');

/** Index entries marked skip-worktree (`S`) or assume-unchanged (lower case) — the two bits that take a path out of
 *  `git status` — as `[path, index blob, bit]`. */
const FLAGGED = /^(S|[a-z]) \d+ ([0-9a-f]+) \d+\t(.+)$/su;
/** The same marks, as the process thread keeps them from the whole listing, and that listing's bound: about a
 *  hundred bytes a file, so some ten million files. */
const MARKED = '^(S|[a-z]) ';
const LISTING_BUFFER = 1_073_741_824;

/** **Edits git status does not show** (R20 pass 8, B3). A worker can set either bit — the worktree's index is its
 *  own — then edit or delete the file, and "working tree clean" was true while the checks ran on a tree no commit
 *  holds: the verdict certified a tree the branch does not have. A deletion is one of them (R20 pass 9: it passed
 *  here while the tester's guard refused it). The one missing file that is not: a path a sparse checkout leaves out,
 *  which git marks skip-worktree itself — a new checkout inherits the developer's sparse checkout (measured,
 *  2026-09-13), and refusing those would refuse every task on such a repo. Nor is a rules file git leaves alone on
 *  Briefy's word (row 52): its index holds the repo's own text, an edit the task made to it staged by the reading of
 *  uncommitted work that runs first, so what its file holds besides is Briefy's block. Nor is a path the checkout could
 *  not hold as its commit has it, which Briefy marked when it was cut (`unfaithful.ts`): that reading names an edit to
 *  one, from the bytes its file held at the cut. */
const hiddenEdits = async (cwd: string, repo: string | undefined): Promise<Result<readonly string[], string>> => {
  // **Every file is listed, and only the marked ones are read here** (2026-11-12). The whole listing came to the
  // daemon in a 4 MB buffer: past some forty thousand files it overflowed, the failed read counted as no marked file,
  // and a hidden edit passed unseen. The process thread keeps the marked records; a listing that cannot be read is
  // said, never taken for a clean one.
  const listed = await daemonGit(cwd, ['ls-files', '-v', '-s', '-z'], { raw: true, maxBuffer: LISTING_BUFFER, keep: MARKED });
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

/** Every path a range of this branch changed (`<from>..<to>`, git's own spelling), minus the checks contract the
 *  harness itself commits. Read once and handed to the checks that need it (R7) — and exported, because the
 *  tester's leg asks the same question of the same worktree to name what it committed, and two readings of
 *  "what changed here" would be two answers the day one of them learnt about a new harness file (P10). */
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
 *  changes — said, not refused. A round was failed on "report omits: package-lock.json" over a green build (#74).
 *  The list is read from the commits now (`workers/committed.ts`), so what is left to say is a file the worker named
 *  that they do not hold (`unheld`); an omission is still said where git could not be read for it. */
const summarised = (changed: readonly string[], report: Report): Check => {
  const reported = new Set(report.changes.map((c) => c.path));
  const dropped = changed.filter((path) => ![...reported].some((p) => p === path || path.endsWith(p) || p.endsWith(path)));
  const faults = [...(dropped.length === 0 ? [] : [`report omits: ${dropped.join(', ')}`]), ...(report.unheld === undefined ? [] : [`report names files its commits do not hold: ${report.unheld.join(', ')}`])];
  return warned('summary', faults.length === 0 ? null : faults.join('; '), `${String(changed.length)} changed paths all reported`);
};

/** The hollow pass (16.4a), on the paths already read: a check that went green because the thing that could fail
 *  was removed.
 *
 *  The `done-when` row that used to sit beside it — "unverified — the worker graded these itself and no check
 *  ran" — is gone (M17 E1), and so is the `accept:` row that replaced it: a spec's line is prose the reviewer reads
 *  the diff against, and what runs here is the repo's own. */
const hollow = async (o: { readonly cwd: string; readonly base: string; readonly changed: readonly string[]; readonly report: Report; readonly tested: string; readonly brief: string }): Promise<readonly Check[]> => {
  const [fromBase, fromTip] = await Promise.all([suiteDelta(o.cwd, o.base, o.changed), testersInSource(o.cwd, o.tested)]);
  // Assertions rewritten where every case stands: said, never refused (`hollow.ts assertionsDropped`).
  const deltas = worseOf(fromBase, fromTip), suite = suiteHeld(deltas, o.report), loosened = await assertionsDropped(o.cwd, o.base, o.changed, { deltas, request: splitSpec(o.brief).line });
  return [{ name: SUITE_HELD, ok: suite.ok, evidence: suite.evidence }, ...(loosened === null ? [] : [warned(ASSERTIONS, `${loosened} — every case still stands, so no count can tell whether each checks what it did; read them before you merge`, '')])];
};

/** **The cases the tester added inside source files, as the build left them** (strays row 4): read from the tester's
 *  tip. From the base alone a case the tester added and the builder deleted nets to zero — the base never had it —
 *  and a `mod tests` no guard can hold (`testerWrote`) was deleted in silence. Its test files are the guard's. */
const testersInSource = async (cwd: string, tested: string): Promise<readonly SuiteChange[]> => {
  const ends = endsOf(tested);
  const committed = ends.to === '' ? null : await changedIn(cwd, tested);
  if (committed === null) return [];
  const inSource = await testsAddedInSource(cwd, ends.from, ends.to, committed);
  const [counted, written] = await Promise.all([suiteDelta(cwd, ends.to, inSource), Promise.all(inSource.map((path) => asWritten(cwd, ends, path)))]);
  return worseOf(counted, written);
};

/** **Each case the tester added inside a source file is held as written** (strays row 4 C). A count cannot see a case
 *  weakened in place — `assert_eq!(parse(), 2)` made `assert!(true)` keeps every `#[test]` — so each case the tester's
 *  range added is read as its text (`hollow.ts` `caseTextsAt`), and one HEAD no longer holds anywhere in the file is a
 *  case changed. The rest of the file stays the builder's, moving the case and formatting it included, and a report
 *  that says on the file that it removed or replaced one is heard as for any case (`hollow.ts` `accountedFor`).
 *
 *  **A side it could not read is not counted, and held** (R20 hl-verify review): it left the file to the count, which
 *  cannot see a case weakened in place, and a builder that took the file just past the cap weakened one and passed.
 *  Only a file the build left as the tester's tip held it has nothing to read: the same blob holds the same cases. */
const asWritten = async (cwd: string, ends: Ends, path: string): Promise<SuiteChange> => {
  const [was, wrote, now] = await Promise.all([caseTextsAt(cwd, ends.from, path), caseTextsAt(cwd, ends.to, path), caseTextsAt(cwd, 'HEAD', path)]);
  if (typeof was === 'string' || typeof wrote === 'string' || typeof now === 'string') {
    const unread = (await sameBlob(cwd, ends.to, path)) ? '' : [was, wrote, now].filter((s): s is string => typeof s === 'string').join('; ');
    return { path, cases: 0, neutralised: 0, changed: 0, unread };
  }
  return { path, cases: 0, neutralised: 0, changed: without(without(wrote, was), now).length, unread: '' };
};

/** One change per file from the readings, the worse of each: a file read from the base, from the tester's tip and by
 *  its cases' text is one file, and a case lost in it is said once. */
const worseOf = (fromBase: readonly SuiteChange[], fromTip: readonly SuiteChange[]): readonly SuiteChange[] => {
  const byPath = new Map(fromBase.map((d) => [d.path, d]));
  for (const d of fromTip) {
    const was = byPath.get(d.path);
    byPath.set(d.path, was === undefined ? d : { path: d.path, cases: Math.min(was.cases, d.cases), neutralised: Math.max(was.neutralised, d.neutralised), changed: Math.max(was.changed, d.changed), unread: was.unread === '' ? d.unread : was.unread });
  }
  return [...byPath.values()];
};

const NAME_CHARS = 90;
const clip = (text: string): string => (text.length <= NAME_CHARS ? text : `${text.slice(0, NAME_CHARS)}…`);

/** The tester's commits as the row holds them: git's range, so what they hold and where they end are both read
 *  from git. One spelling, written by the tester's leg and read here (R7). */
const RANGE = '..';
export const testedRange = (from: string, to: string): string => `${from}${RANGE}${to}`;
type Ends = { readonly from: string; readonly to: string };
export const endsOf = (tested: string): Ends => { const [from = '', to = ''] = tested.split(RANGE); return { from, to }; };
export const tipOf = (tested: string): string => endsOf(tested).to;

/** **The builder may not edit the tester's files** (P10). The tests were written before it started, by a mind
 *  that never saw its code, and a builder that edits them is not passing them — it is moving the bar. That is a
 *  **rejection**, not a warning: the whole value of writing the tests first is that they are not negotiable
 *  afterwards. Adding tests in files of its own is not this; changing or deleting a file the tester committed for the tests
 *  is — a test, or what one reads beside it (`hollow.ts` `testerWrote`). Only those: a stub the tester left so its import
 *  resolves is the builder's to fill in, and guarding that would refuse every honest builder for doing the task.
 *
 *  **A file is held whole**, a case the tester added to an existing test file included. Holding only the tester's
 *  lines was measured and refused: every way round them — an early `return`, a `vi.mock` of the module under test —
 *  is an addition that keeps each of those lines byte for byte.
 *
 *  **One reading of what the builder did to the tests, and it is their content** (R20 pass 8, B2–B3). The first
 *  guard compared the paths a diff listed, and a diff is the wrong instrument three ways: it lists a rename only by
 *  its new name, so `git mv`, a plain `mv` and a case-only rename all passed as "none edited"; and it cannot see an
 *  edit an index bit hides. So each file the tester committed is read as bytes, three times — at the tester's tip,
 *  at HEAD, and on the disk the checks run on — and the three must be one blob. A rewritten history is the same
 *  reading: the blob at HEAD differs whatever the log says. A range that cannot be read refuses: a guard that passes
 *  when it cannot look is not one. */
const editedSince = async (cwd: string, tip: string, wrote: readonly string[]): Promise<readonly string[]> => {
  // Missing from the disk is edited here without exception: a tester's file was on this disk when it was committed, so a
  // sparse checkout that leaves it out now was narrowed past it — and the checks cannot run a test that is not there.
  const read = await Promise.all(wrote.map(async (path) => { const [was, now, disk] = await Promise.all([blobAt(cwd, tip, path), blobAt(cwd, 'HEAD', path), blobOnDisk(cwd, path)]); return now === was && onDisk(disk, was) === 'same' ? [] : [path]; }));
  return read.flat();
};

type Kept = { readonly cwd: string; readonly changed: readonly string[]; readonly tested: string; /** Every command the checks run, so the scripts behind them are guarded too. */ readonly commands: readonly string[] };

/** What the builder did to the tester's files and to the runner that runs them, as the one verdict (§25.79 row 5,
 *  `hollow.ts` `scriptsMoved`): an edited test file, or a check's script that no longer runs a test runner, is a
 *  refusal; any other change to those scripts, and a runner's configuration, is named on the pass. The passing
 *  sentence names the files — it is what the tester's tests proved. */
/** A script that ran a test runner at the tester's tip and runs none now: the one script change that is refused. */
const unran = (m: ScriptMove): boolean => runsTests({ name: '', run: m.was }) && !runsTests({ name: '', run: m.is });

const keptVerdict = (o: Kept, wrote: readonly string[], touched: readonly string[], moved: readonly ScriptMove[]): Check => {
  if (touched.length > 0) return { name: TESTS_KEPT, ok: false, evidence: `the builder edited ${touched.join(', ')} — the tester committed those before the build began, and making them pass is the task; change the code, not the tests` };
  const stopped = moved.filter(unran);
  if (stopped.length > 0) return { name: TESTS_KEPT, ok: false, evidence: `the builder changed package.json’s ${stopped.map((m) => `\`${m.name}\` script to \`${m.is}\``).join(', ')}, which runs no test runner — the tester’s tests are judged by the runner they were written against; change the code, not the runner` };
  const changed = [...moved.map((m) => `package.json’s \`${m.name}\` script`), ...o.changed.filter(isRunnerConfig)];
  const named = changed.length === 0 ? '' : ` · the builder changed ${changed.join(', ')}, which decides what the runner runs — read it before you merge`;
  return { name: TESTS_KEPT, ok: true, evidence: `${String(wrote.length)} test file${wrote.length === 1 ? '' : 's'} the tester committed before the build, none edited: ${wrote.join(', ')}${named}` };
};

const testsKept = async (o: Kept): Promise<readonly Check[]> => {
  if (o.tested === '') return [];
  const committed = await changedIn(o.cwd, o.tested);
  if (committed === null) return [{ name: TESTS_KEPT, ok: false, evidence: `could not read the tester’s commits ${o.tested}` }];
  const wrote = testerWrote(committed); if (wrote.length === 0) return [];
  return [keptVerdict(o, wrote, await editedSince(o.cwd, tipOf(o.tested), wrote), await scriptsMoved(o.cwd, tipOf(o.tested), o.commands))];
};

/** Half the assumption's own words, and never fewer than two: a report that restates it in its own words passes,
 *  one that never mentions it does not. */
const MIN_OVERLAP = 2;
const HALF = 2;

const restates = (said: ReadonlySet<string>, assumption: string): boolean => {
  const words = contentWords(assumption);
  if (words.length === 0) return true;
  const hit = words.filter((w) => said.has(w)).length;
  return hit >= Math.min(MIN_OVERLAP, words.length) && hit * HALF >= words.length;
};

/** The assumptions the brief carried, against the report that came back. A spec built under full-auto answers
 *  its own open questions rather than asking the developer (`spec-expand.ts`), so the assumption is the only
 *  record of a decision nobody made deliberately — and a worker that quietly worked to a different one, and did
 *  not say so, is how the owner finds out a week later. Restating is the whole obligation; the verifier does not
 *  judge the assumption, only that the report carried it back — and says so, rather than failing a round on it. */
const assumptions = (spec: Spec | null, report: Report): readonly Check[] => {
  // The developer's own answers are carried back too (T58): they no longer stand under `Assumed:`, and a report
  // that never mentions what its Accept lines were re-derived from is the same silence by another name.
  const carried = [...(spec?.assumptions ?? []), ...(spec?.answers ?? [])];
  if (carried.length === 0) return [];
  const said = new Set([report.summary, ...report.decisions, ...report.open_questions, ...report.done_when.map((d) => d.criterion)].flatMap((t) => contentWords(t)));
  const missing = carried.filter((a) => !restates(said, a));
  return [warned('assumptions', missing.length === 0 ? null : `the report does not restate: ${missing.join(' · ')}`, `${String(carried.length)} assumption${carried.length === 1 ? '' : 's'} restated`)];
};

/** What the branch changed, judged: the summary check first — it is the one the caller places among the others —
 *  then the tester's files and the hollow pass. Both are deterministic.
 *  A diff that could not be read is one check and no deeper pass.
 *
 *  `from` is where the builder's own work starts (the tester's tip, or the base). **The hollow pass reads from the
 *  base** (R20 pass 8, B4): started at the tester's tip, a tester that dropped one of the repo's existing cases was
 *  caught by nothing, where the same commit without a tester is refused. What the report must account for is still
 *  the builder's, so the summary reads from `from`. */
const whatChanged = async (o: { readonly cwd: string; readonly base: string; readonly from: string; readonly report: Report; readonly tested: string; readonly commands: readonly string[]; readonly brief: string }): Promise<readonly Check[]> => {
  const changed = o.from === '' ? null : await changedIn(o.cwd, `${o.from}..HEAD`);
  if (changed === null) return [{ name: 'summary', ok: o.from === '', evidence: o.from === '' ? 'no base recorded' : 'could not read the diff' }];
  const whole = o.from === o.base ? changed : await changedIn(o.cwd, `${o.base}..HEAD`);
  // The owner's file rules against the builder's own commits, a renamed file under both names (`constraints-kept.ts`).
  const kept = await constraintsKept({ cwd: o.cwd, base: o.base, brief: o.brief, touched: () => touchedIn(o.cwd, `${o.from}..HEAD`) });
  return [summarised(changed, o.report), ...kept, ...(await testsKept({ ...o, changed })), ...(await hollow({ cwd: o.cwd, base: o.base, report: o.report, changed: whole ?? changed, tested: o.tested, brief: o.brief }))];
};

export type VerifyInput = { readonly cwd: string; readonly base: string; readonly mode: Mode; readonly report: Report; readonly jail: Jail; /** The task's own brief: its constraints and its request's lines. */ readonly brief?: string; /** What the rules compile to (M12): run beside the repo's own. */ readonly ruleChecks?: readonly { readonly name: string; readonly run: string; readonly rule: string }[]; /** This task's signed identity (§5): a report may answer this brief or say nothing, never another one. */ readonly briefId?: string; /** The tester's commits (P10, `testedRange`): the builder is judged from their tip, and editing a file they hold is a rejection. */ readonly tested?: string; /** The repository the checkout was cut from (`Worktree.repo`, Briefy's own record): the one place a sparse checkout is read from. Absent — an eval, a daemon with no goals — and a run task verifies as it always did. */ readonly repo?: string; /** A run task's checks in the paired Chrome (T5, `browse-run.ts`): the app on the task's port, driven on the brief. Absent — an eval, a daemon with no goals — and a run task verifies as it always did. */ readonly browse?: () => Promise<readonly Check[]>; /** Every check's full form, its scoped form never — what `/merge` runs on the merged tree (`merge-after.ts`). */ readonly full?: true; /** Goal-only files still needing the declared test check; an empty scope means task runs covered them all. */ readonly goalTests?: readonly string[]; /** The commit the checks are read at — the tip of the branch the task lands on (`checks.ts taskChecks`); absent, the base. */ readonly checksRef?: string; /** A task's own checkout: its packages brought to its lockfile before its checks run (`worktree.ts freshenInstalls`), said on the contract's line; `before` is called just before what it holds is swapped. A goal's is reinstalled by its caller (`goal-check.ts`); a room's is left as it is, for nothing tells Briefy what the person runs there. */ readonly ownInstall?: { readonly before: () => void } };

/** Is this report an answer to the brief that was sent? The signature is HMAC'd with a key that never leaves the
 *  install, so a worker cannot mint one for a brief it was not given — it can only copy the string it was handed,
 *  or say nothing. Saying nothing passes: a worker on a terminal is given no schema at all, and failing every one
 *  of those would be a gate on the adapter rather than on the work. Naming a *different* brief does not pass, and
 *  that is the whole of what a hash buys — it binds the report to a brief, never to the truth of what it claims.
 *  Everything the report says about the work is still re-run below, which is where "done" comes from. */
const answersIts = (id: string, report: Report): readonly Check[] => {
  if (id === '') return [];
  const claimed = (report.brief ?? '').trim();
  const ok = answersBrief(claimed, id);
  return [{ name: 'brief', ok, evidence: ok ? (namesABrief(claimed) ? 'the report answers this brief' : 'the report names no brief') : `the report answers ${clip(claimed)}, not this brief` }];
};

/** What the mode asks of the log — and, when it asks for a commit, how many changes the report claimed, so the
 *  refusal can name the files that are not there. A docs pass that reports no changes may leave no commit (S225). */
type Wants = { readonly wants: 'no commit' } | { readonly wants: 'a commit'; readonly claimed: number; readonly brief: string };

/** The files a report claims: its commits' list and what it named besides them (`unheld`), so a docs pass on an empty
 *  branch that names files is still told they are not on it. */
const claimedBy = (report: Report): number => report.changes.length + (report.unheld?.length ?? 0);

const EMPTY_BRANCH = 'nothing was committed — the branch is exactly its base';
/** Commits that come to no change. Their count is left out: a worker that takes its work out once more is one failure
 *  twice, so one retry (`arbiter.ts mayRetry`), and an undo that was asked for ends the way `recourse.ts` reads. */
const NO_CHANGE = 'no change was committed — the branch has commits, and every file is as its base has it';
const UNDONE = 'where taking the change out is what was asked, commit nothing more and report no changes, its summary beginning `Nothing to do: ` and why';

/** The two ways a branch can hold nothing beyond its base: with a report that claims changes anyway, and honestly. Both
 *  are a refusal, and the sentence says which one it is rather than accusing every empty branch of lying. `count`: its
 *  commits, where it has any and they come to no change. Its opening is `recourse.ts`'s too (`noChangeReason`). */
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

/** An implement task's log: its commits must change something, except a docs pass reporting no changes. */
const changedSince = async (o: { readonly cwd: string; readonly base: string; readonly claimed: number; readonly brief: string }, count: number, commits: string): Promise<Verdict> => {
  const changed = count === 0 ? ok(false) : await changesSince(o.cwd, o.base);
  if (!changed.ok) return { ok: false, evidence: changed.error };
  if (changed.value) return { ok: true, evidence: `working tree clean, ${commits} on the branch` };
  if (o.claimed === 0 && isDocsTask(o.brief)) return { ok: true, evidence: 'no shared doc to change, as the report says' };
  return { ok: false, evidence: nothingCommitted(o.claimed, count) };
};

/** What a branch added since it forked, read in the direction the mode asks for: a review must add nothing, an
 *  implement task must add something, except a docs pass reporting no changes. The polarity belongs to the caller:
 *  sharing one `ok` between the contracts is how this went wrong — until 2026-09-05 the count was asked only on the review path, so
 *  "branch has a commit" (plan.md §0.1) was never asked of the one mode that writes code. A branch with zero
 *  commits passed with "working tree clean" and "0 changed paths all reported", reached `done`, and was merged as a
 *  no-op with its invented `changes[]` believed wholesale (R29: the gate was a promise no caller fed).
 *
 *  No base recorded refuses nothing in either direction: without a fork point the question cannot be asked, and the
 *  base is the harness's to record, never the worker's to choose — the same answer the summary check gives. */
const committedSince = async (o: { readonly cwd: string; readonly base: string } & Wants): Promise<Verdict> => {
  if (o.base === '') return { ok: true, evidence: 'no base recorded' };
  const r = await daemonGit(o.cwd, ['rev-list', '--count', `${o.base}..HEAD`]);
  if (!r.ok) return { ok: false, evidence: r.error.message };
  const count = Number(r.value); const commits = `${String(count)} commit${count === 1 ? '' : 's'}`;
  if (o.wants === 'no commit') return { ok: count === 0, evidence: count === 0 ? 'working tree clean, nothing committed' : `${commits} on a branch that was only to be read` };
  return changedSince(o, count, commits);
};

/** The working tree and the commit log as one verdict, for the two modes that both read them (R7). An uncommitted
 *  edit is said first because it is the thing to do next; what the log holds only means anything once the tree has
 *  nothing left in it. */
const treeAndLog = (name: string, tree: Check, commits: Verdict): Check => ({ name, ok: tree.ok && commits.ok, evidence: tree.ok ? commits.evidence : tree.evidence });

/** A review is verified too, by its own contract (A3): it read the change, it changed nothing, and every finding
 *  says where it is — a blocker without a file and a line is not something a fix task can act on.
 *
 *  **`read the change` is the whole gate on a review** (2026-09-22 drive, row 4). Every other mode is held to the
 *  repo, and what a report says about itself is only a warning there, because the checks are the truth. A review
 *  commits nothing for a check to run on — so the two checks below passed a review the sandbox had refused every
 *  read to: zero commits and zero findings, both trivially true. `done` is what a blocked review has been stored
 *  as five times across this machine's homes. The report's own crosses are read instead (`reviewed.ts`). */
const reviewed = async ({ cwd, base, report, repo }: Pick<VerifyInput, 'cwd' | 'base' | 'report'> & { readonly repo: string | undefined }): Promise<Verification> => {
  // Committing is changing: a reviewer that commits its edits would otherwise pass the gate meant to stop it.
  const commits = await committedSince({ cwd, base, wants: 'no commit' });
  const placed = report.findings.filter((f) => f.path !== '' && f.line > 0).length;
  const ran = reviewRan(report);
  const found = `${String(report.findings.length)} finding${report.findings.length === 1 ? '' : 's'} at confidence ${confidenceOf(report.confidence)}`;
  const checks = [
    { name: 'read the change', ok: ran, evidence: ran ? `the reviewer stands behind its reading — ${found}` : notRead(report) },
    treeAndLog('changed nothing', await clean(cwd, repo), commits),
    { name: 'findings placed', ok: placed === report.findings.length, evidence: `${String(placed)} of ${String(report.findings.length)} findings name a file and a line` },
  ];
  return { passed: checks.every((c) => c.ok), checks };
};

/** The gate: the checks the base declares, and the contract row that says where they came from.
 *
 *  **A project the task itself created has its own gate** (tasks 2026-09-17 row 11): the base declares none —
 *  there was nothing to detect in an empty repo when the task was filed, and briefy then wrote `{"checks": []}` — so
 *  #76 and #77 went verify → done with `checks: []` and vitest never ran. What the branch brought is detected at
 *  its tip and run as the gate: a test script the work added is the work's own contract, and red there refuses
 *  the report as a declared red would. Where the base declares checks, they are the developer's: the branch may add
 *  checks of its own, which only add proof, and may never narrow or replace the project's.
 *
 *  **What the branch brought includes the checks it declares** (the owner, 2026-11-29: "always think as a new user").
 *  A person who opens Briefy in a folder of clips and asks for a Reel has no checks; the task that sets the project up
 *  declares the render that keeps the film. Detected alone, nothing ran it, so the first Reel was never rendered,
 *  measured or kept by Briefy, and no video reached the person.
 *
 *  **So does what it adds beside the project's** (2026-11-29, the same person's second film). The project declared the
 *  render of its first Reel; the task for a 30-second Short declared `render-short` to keep the Short. Only the base's
 *  ran, so the Short was never rendered, measured or kept, and the take offered the old Reel's very bytes for a
 *  30-second ask. A check the branch declares at its tip under a name the base does not declare now runs beside the
 *  base's, as a declared check runs (`checks.ts addedAt`). One under a base check's name is the base's, a base check
 *  the branch deleted still runs, and a declaration that does not read adds nothing. A branch adds three at most, each
 *  in the longest time a project check may run, and `added` names them (`gate-run.ts`): **an added check only adds
 *  proof** — red, it refuses the work; green, it keeps its files — and what it says is the verdict's `own`, never among
 *  its `checks` (`Verification`), so it never vouches: where none of the project's ran for real the verdict is
 *  `ungated` and full-auto holds it (the read of the first build: a worker's own `"run": "true"` beside a project check
 *  that did not apply had full-auto merge a diff no project check ran on). */
/** How a gate's line says the work brought its own checks (`no-checks.ts` reads it back). */
export const BROUGHT = 'the branch brought';
export const gateOf = async (cwd: string, base: string, at?: string): Promise<{ readonly contract: Check; readonly gate: readonly DeclaredCheck[]; readonly declared: readonly DeclaredCheck[]; readonly added: readonly DeclaredCheck[]; readonly byProject: boolean }> => {
  const declared = await declaredChecks(cwd, at ?? base);
  const brought = declared.checks.length === 0 && contractHolds(declared) ? await broughtAt(cwd) : { checks: [], declared: false }, added = await addedAt(cwd, { declared, base, at });
  const said = brought.checks.length > 0 ? `${BROUGHT} ${brought.checks.map((c) => c.name).join(' · ')}, run as the gate` : added.said;
  return { contract: { name: 'checks', ok: contractHolds(declared), evidence: said === '' ? declared.note : `${declared.note} · ${said}` }, gate: [...declared.checks, ...brought.checks, ...added.checks], declared: declared.checks, added: added.checks, byProject: brought.checks.length > 0 ? brought.declared : declared.source === 'declared' };
};

/** The contract, as what ran says it held: gated by whatever of the project's and the rules' ran for real (`ran`) —
 *  never by the task's own (`own`) — and where nothing did — no check, or only pytest collecting nothing — `ungated`, in
 *  words a reader of the verdict cannot take for a pass: where the task's own ran for real, that none of the project's
 *  did (`UNGATED_OWN`), never that no check ran beside a green one. */
const gatedBy = (contract: Check, ran: readonly Check[], own: readonly Check[]): Check => (ran.some((c) => c.ungated !== true) ? contract : { ...contract, ungated: true, evidence: `${own.some((c) => c.ungated !== true) ? UNGATED_OWN : UNGATED} · ${contract.evidence}` });
/** **The verifier's row for a refusal by the task's own checks** (`Verification.own`), and none where they all passed:
 *  red, so it vouches for nothing, and what a refusal names and sends back — each red one by its name on one line, then
 *  its words. Never one of theirs among the project's rows. Red only by running past their time, it is marked timed out:
 *  the owner's to run again or take, as a project check's is, never the judge's (`verify-scope.ts lateAlone`). */
const OWN_REFUSED = 'the task’s own checks';
const ownRefused = (own: readonly Check[]): readonly Check[] => (own.every((c) => c.ok) ? [] : [{ name: OWN_REFUSED, ok: false, declared: true, evidence: own.filter((c) => !c.ok).map((c) => `${nameSaid(c.name)}: ${c.evidence}`).join('\n'), ...(own.filter((c) => !c.ok).every(lateAlone) ? { timedOut: true as const } : {}) }]);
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

/** Implement mode is verified by the repo: something committed and nothing left uncommitted, every declared check
 *  green, every change reported.
 *  The checks come from the base commit (M11.3), and a declaration that cannot be read fails the gate. Nothing to run
 *  used to fail it too — a green by absence was how every non-Node repo passed with red tests — and the front then
 *  committed `{"checks": []}` to get past it, which was a green by absence with the person's name on it (row 41).
 *  Now the repo's markers find its tests (`detect.ts`), and a gate that runs nothing holds and says so: `ungated` on
 *  the contract and on the verdict, never a plain pass. Investigate and browse produce reports, not code. */
/** A run task is asked to run something and say what happened; there is nothing to commit and nothing to diff —
 *  and, where it asked for a test, the browser's findings ride along as checks that never refuse (T5, D9).
 *  Investigate and browse produce reports, not code. */
const reported = async (mode: Mode, browse: VerifyInput['browse']): Promise<Verification> => ({ passed: true, checks: mode === 'run' && browse !== undefined ? await browse() : [] });


/** A task's checkout brought to its lockfile before its checks (`VerifyInput.ownInstall`): the line said. */
const installedFor = (cwd: string, repo: string | undefined, own: VerifyInput['ownInstall']): Promise<string> => (own !== undefined && repo !== undefined ? freshenInstalls({ repo, path: cwd }, own) : Promise.resolve(''));
/** The contract's line, with what was installed for the checks where anything was. */
const saidInstalled = (contract: Check, installed: string): Check => (installed === '' ? contract : { ...contract, evidence: `${contract.evidence} · ${installed}` });

export const verifyWorktree = async ({ cwd, base, mode, report, jail, brief = '', ruleChecks = [], briefId = '', tested = '', repo, browse, full, goalTests, checksRef, ownInstall }: VerifyInput): Promise<Verification> => {
  // What no amount of work can fix, asked before any is looked at: a report answering some other brief. It ends it
  // here; it is no thing to send a worker back to try again.
  const answers = answersIts(briefId, report);
  if (answers.some((c) => !c.ok)) return { passed: false, checks: answers };
  if (mode === 'review') return reviewed({ cwd, base, report, repo });
  if (mode !== 'implement') return reported(mode, browse);
  // A worker that added a package changed the lockfile under the packages the checkout was cut with: the right ones
  // first, or the checks run on the old (`kept-install.ts freshenedFor`). A receipt names the install it ran on.
  const installed = await installedFor(cwd, repo, ownInstall);
  // The tree is read before any check runs, so what a check leaves behind (`.build/`, `__pycache__`) is never the work's.
  // The checks read the checkout and never the report (`gate-run.ts`), each pass on this tree taken from its receipt.
  const tidy = await clean(cwd, repo), { from, contract, gate, touched, exists, run, ran, own, keep } = await gateChecks({ cwd, base, jail, ruleChecks, tested, repo, full, goalTests, checksRef });
  // The tester's tests against deliberate breaks of the work, once all is green (`mutants.ts`): a warning, never a refusal.
  // Only the test files the task wrote — the tester's among them — never the near set (`ownForm`).
  // The project's test checks alone: one of the task's own that fails on any edit would "catch" every deliberate break.
  const mutated = await mutantsFor({ cwd, from, tested, green: [...ran, ...own].every((c) => c.ok), tests: gate.filter((c) => runsTests(c) && !own.some((o) => o.name === c.name)).flatMap((c) => { const form = ownForm(c, touched, exists); return form === null ? [] : [async () => (await run(c, form.run)).ok]; }) });
  // Every command this verification runs — the contract's — so the scripts behind them are guarded.
  const [summary, ...deeper] = await whatChanged({ cwd, base, from, report, tested, brief, commands: [...[...gate, ...ruleChecks].map((c) => c.run), ...gate.flatMap((c) => [c.scoped, c.wider, c.select].filter((line) => line !== undefined))] });
  const committed = treeAndLog('committed', tidy, await committedSince({ cwd, base: from, wants: 'a commit', claimed: claimedBy(report), brief })); const said = gatedBy(saidInstalled(contract, installed), ran, own);
  const checks = [...answers, committed, ...(summary === undefined ? [] : [summary]), said, ...ran, ...ownRefused(own), ...assumptions(parseSpec(brief), report), ...deeper, ...mutated, ...(await lookedAt(said, browse))];
  await keep(ran, checks); return { passed: [...checks, ...own].every((c) => c.ok), checks, ...(own.length === 0 ? {} : { own }), ...ungatedIf(said), ...timedOutBeside(checks, own) };
};

/** How a report the verifier refused for the last time reads as the task's outcome, and how a reader tells that
 *  one failure from every other. One owner (R7): P16's light worker is re-placed on the vendor's worker for
 *  exactly this ending and for no other, and a prefix spelled in two files is a fallback that stops firing the
 *  day somebody rewords the message. */
const REFUSED = CHECKS_REFUSED;

export const refusedBy = (names: readonly string[]): string => `${REFUSED}${names.join(', ')} failed`;

export const wasRefused = (error: string): boolean => error.startsWith(REFUSED);

const listed = (checks: readonly Check[]): string => checks.map((c) => `- ${c.name}: ${c.evidence}`).join('\n');

/** What the next leg reads: what refused the report, then what was only said — the warnings are not why it is
 *  going back, and a worker that fixes them with the rest saves the reader a question. A flaky check is left out: it
 *  went green on its own, and a worker sent after it chases a failure that is not its own (task row 105). */
export const verifierPrompt = (v: Verification): string => {
  const warnings = v.checks.filter((c) => c.warning === true && !isFlaky(c));
  const also = warnings.length === 0 ? '' : `\nAlso, said and not refused — fix it with the rest:\n${listed(warnings.map((c) => ({ ...c, evidence: c.evidence.slice(WARNING.length) })))}`;
  return `The verifier rejected the report. Fix these and report again:\n${listed(v.checks.filter((c) => !c.ok))}${also}`;
};
