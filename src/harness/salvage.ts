// **Work committed is not lost to a missing report** (the harness research, 2026-10-01, lever 2b). Four of the owner's
// failed tasks ended `worker returned no report or checkpoint`: the session stopped without the structured last word,
// and the task failed — whatever the worker had committed on its branch was never even checked. The report is
// paperwork; the commits are the work. So a leg that ended this way with commits past its base is handed to the
// verifier as a report the harness writes from git — every changed path, a summary that says what happened, and no
// confidence — and the repo's own checks decide, exactly as they would for a report the worker wrote. A leg with
// nothing committed stays the failure it was: there is nothing to judge.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { err, mapErr, ok, tryCatch, type Result } from '../core/result.js';
import { refRootOf } from '../core/branch.js';
import { wholeSubject } from '../core/phrase.js';
import { fileHolds, riskOf } from '../core/secrets.js';
import { keysHeld } from '../providers/keys.js';
import { taskTrace } from '../workers/coauthor.js';
import { daemonGit } from '../workers/daemon-git.js';
import { emptyReport, NO_REPORT, type Report } from '../workers/report.js';
import { ensureCommitIdentity, IDENTITY_FAILED, ownPaths, uncommittedWork } from '../workers/worktree.js';
import { keepRulesOut, leftAlone } from '../workers/rules-files.js';
import { cased, recentSubjects, styleOf, subjectFits, SUBJECT_MAX, type SubjectStyle } from '../workers/subject-style.js';
import { commitOnly, taskChecks, taskDiffBase } from './checks.js';
import { taskIn, type Store } from '../memory/store.js';
import type { Leg, Progress } from './legs.js';
import { named } from './progress.js';
import { pausedBy } from './legs.js';
import { leasedCredit, withCredit, withParagraph, withTrailers } from './credit.js';
import type { EventBus } from '../core/events.js';
import { plural } from '../core/words.js';
import { filedNotToChange } from './modes.js';
import { changedIn } from './verify.js';

type Change = Report['changes'][number];
const KINDS: Readonly<Record<string, Change['kind']>> = { A: 'added', D: 'deleted' };

/** `git diff --name-status` lines as a report's changes: A added, D deleted, anything else (M, R, T…) modified. */
export const changesOf = (nameStatus: string): readonly Change[] =>
  nameStatus
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const [status = '', ...paths] = l.split('\t');
      return { path: paths.at(-1) ?? '', kind: KINDS[status.charAt(0)] ?? 'modified', note: 'read from git: the worker sent no report' };
    });

/** The leg's report, or — when the worker sent none but its work is committed, by it or by `salvageLeg` — one written
 *  from the branch for the verifier. */
export const salvaged = async (report: Result<Report, string>, { cwd, base }: { readonly cwd: string; readonly base: string }): Promise<Result<Report, string>> => {
  if (report.ok || report.error !== NO_REPORT || base === '') return report;
  const count = await daemonGit(cwd, ['rev-list', '--count', `${base}..HEAD`]);
  const commits = count.ok ? Number(count.value) : 0;
  if (commits === 0) return report;
  const names = await daemonGit(cwd, ['diff', '--name-status', `${base}..HEAD`]);
  const changes = changesOf(names.ok ? names.value : '');
  return ok(emptyReport({ summary: `salvaged: the work is in ${String(commits)} commit${commits === 1 ? '' : 's'} touching ${String(changes.length)} path${changes.length === 1 ? '' : 's'}, but the worker sent no report — judged by the repo's checks alone`, changes: [...changes], confidence: 0 }));
};

/** Direct sends, read-only answers and checkpoint asks retain the adapter's ordinary problem handling. */
export const salvageOn = (p: Pick<Progress, 'lease'>, options: { readonly checkpoint?: boolean | undefined }): boolean =>
  p.lease.adapter === 'codex-native' && p.lease.answer !== true && options.checkpoint !== true;

const salvageTask = async (store: Store, p: Progress): Promise<Result<Report, string>> => {
  const row = taskIn(store, p.taskId);
  const base = await taskDiffBase(p.lease, row);
  if (!base.ok) return base;
  const checks = await taskChecks(p.lease, row);
  if (!checks.ok) return checks;
  return salvaged(err(NO_REPORT), { cwd: p.lease.worktree.path, base: base.value });
};

const UNREPORTED = 'Keep the work left without a report';
const NEVER_STOPPED = new AbortController().signal;
/** **What a worker left without a report is kept before anything judges the leg.** Workers are no longer asked to
 *  commit, so the rescue below (`salvaged`) counted no commit and a finished, unreported leg failed with its work on
 *  disk. The same save a report gets (`keepReported`): an implement task's alone, never a read-only session's. A save
 *  git refuses leaves the leg the failure it was, its files where they are. */
const keptUnreported = async (o: { readonly store: Store; readonly bus: EventBus }, p: Progress, leg: Leg): Promise<Leg> => {
  const saved = await tryCatch(() => keepReported(o, p, emptyReport({ summary: UNREPORTED }), NEVER_STOPPED));
  return saved.ok && saved.value.ok && saved.value.value !== null ? { ...leg, kept: saved.value.value } : leg;
};

/** Keep unreported work, then settle only the deferred problem card. Preserve the worker's ending for spec handling
 *  and git provenance. */
export const salvageLeg = async (o: { readonly store: Store; readonly bus: EventBus }, p: Progress, leg: Leg, options: { readonly checkpoint?: boolean }): Promise<Leg> => {
  if (leg.output !== null || leg.error !== NO_REPORT || options.checkpoint === true) return leg;
  const kept = await keptUnreported(o, p, leg);
  if (!salvageOn(p, options)) return kept;
  const tried = await tryCatch(() => salvageTask(o.store, p));
  if (tried.ok && tried.value.ok) return kept;
  p.lease.worker.problem?.(NO_REPORT);
  return kept;
};

const SHORT = 8;

/** What `git add` may be asked for, of the paths on disk. Left out: a rules file git is told to leave alone, whose
 *  index entry already holds the repo's text (`keepRulesOut`) whether or not the worker kept Briefy's block in it, and
 *  a file the worker untracked and ignored, which is staged as a deletion and refused as an addition. `git add`
 *  refuses either by name, and a good report failed on it. */
const addable = async (cwd: string, onDisk: readonly string[]): Promise<Result<readonly string[], string>> => {
  // Without rename pairing: a renamed file's old name is a deletion here too, as the status names it.
  const gone = await daemonGit(cwd, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=D', '-z'], { raw: true });
  if (!gone.ok) return err(gone.error.message);
  const untracked = new Set(gone.value.split('\0')), held = await leftAlone(cwd);
  const asked = onDisk.filter((path) => untracked.has(path));
  // One call for them all. It exits 1 where none is ignored; any other failure reads the same, and `git add` then
  // refuses the path out loud — a failed report, never a wrong commit.
  const said = asked.length === 0 ? null : await daemonGit(cwd, ['check-ignore', '-z', '--stdin'], { raw: true, input: asked.join('\0') });
  const ignored = new Set(said?.ok === true ? said.value.split('\0') : []);
  return ok(onDisk.filter((path) => !held.includes(path) && !ignored.has(path)));
};

/** The report boundary uses the same path selection as salvage, but never runs checkout hooks. A staged secret
 *  holds the save rather than being included or having its staged contents discarded. */
const reportCommit = async (cwd: string, paths: readonly string[], reported: { readonly message: string }): Promise<Result<string, string>> => {
  const entries = await Promise.all(paths.map(async (path) => ({ path, exists: (await tryCatch(() => lstat(join(cwd, path)))).ok })));
  const missing = entries.filter((e) => !e.exists).map((e) => e.path);
  const removed = await daemonGit(cwd, ['--literal-pathspecs', 'update-index', '--remove', '--', ...missing]);
  if (!removed.ok) return err(removed.error.message);
  const present = await addable(cwd, entries.filter((e) => e.exists).map((e) => e.path));
  if (!present.ok) return present;
  if (present.value.length > 0) {
    const added = await daemonGit(cwd, ['--literal-pathspecs', 'add', '-A', '--', ...present.value]);
    if (!added.ok) return err(added.error.message);
  }
  // Include staged deletions and the sanitized rules text from keepRulesOut, never its generated block. A staged
  // deletion is taken whatever its name — untracking a secret-named file is the worker's change to keep — while a
  // staged addition or edit outside the chosen paths still holds the save.
  const staged = await daemonGit(cwd, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=d', '-z'], { raw: true });
  if (!staged.ok) return err(staged.error.message);
  const excluded = staged.value.split('\0').filter((p) => p !== '' && !paths.includes(p));
  if (excluded.length > 0) return err(`excluded files are staged (${excluded.join(', ')}); reported work stays in its worktree`);
  const committed = await daemonGit(cwd, ['commit', '-q', '-m', reported.message]);
  if (!committed.ok) return err(committed.error.message);
  return mapErr(await daemonGit(cwd, ['rev-parse', 'HEAD']), (error) => error.message);
};

/** A report's commit message: its headline as the repo writes subjects, cut whole (`core/phrase.ts wholeSubject`, never
 *  `…`: the third walk's history read `add single HTML page and tested page-logic module for the we…`), and the whole
 *  headline as its body where it was cut. */
const reportSubject = (p: Pick<Progress, 'lease'>, report: Report, style: SubjectStyle): string => {
  const headline = report.summary.replace(/\s+/gu, ' ').trim().replace(/\.$/u, '') || 'Keep reported task work';
  const conventional = style.kind !== 'plain';
  const line = conventional ? `${refRootOf(p.lease.worktree.branch)}: ${headline}` : cased(headline, style);
  const stop = !conventional && style.stop ? '.' : '';
  const subject = `${wholeSubject(line, SUBJECT_MAX - stop.length)}${stop}`;
  return subject === `${line}${stop}` ? subject : `${subject}\n\n${headline}`;
};

/** Briefy's own lines: it writes them after the message, so a worker's wording never carries them in its place — a
 *  `Briefy-Task` the worker wrote would be the first one a landing reads back (`merge-way.ts landedTaskOf`). */
const OWN_LINE = /^Briefy-[\w-]+:/u;
/** Past this a wording is no commit message, and not an argument `git commit -m` takes. */
const WORDING_CHARS = 4000;

/** **The worker's own commit message** (`report.commit`), where it gave one that reads as a message: a subject as the
 *  repo's style asks (`subject-style.ts subjectFits`) within `SUBJECT_MAX`, a blank line before any body, no NUL, and
 *  no more than `WORDING_CHARS`. Null where it gave none or one that does not read so: the headline words the commit
 *  (`reportSubject`). The final race, 2026-12-03: a commit worded from a headline knew nothing of the repo's rule for a
 *  body, and five landings titled by such commits were refused by its hook.
 *  **No hook is asked here** (the third read, 2026-12-03): asked at the report, the worker's own report would start a
 *  program outside its jail, before any review and on every dial, and a hook that hangs would hold the report. The
 *  repo's commit-msg hook reads the message where it always has, at the landing (`merge-way.ts worded`), which takes
 *  this commit's whole message where the hook refuses its bare title. */
const ownWording = (report: Report, style: SubjectStyle): string | null => {
  const text = (report.commit ?? '').replace(/\r\n/gu, '\n').split('\n').filter((line) => !OWN_LINE.test(line)).join('\n').trim();
  const [subject = '', gap = ''] = text.split('\n');
  const reads = subject !== '' && subject.length <= SUBJECT_MAX && gap === '' && text.length <= WORDING_CHARS && !text.includes('\0');
  return reads && subjectFits(subject, style) ? text : null;
};

/** A report's commit message, Briefy's lines on it (`worded`): the worker's own where it reads as one, else its headline's. */
const wordedBy = async (p: Pick<Progress, 'lease'>, report: Report, worded: (text: string) => string): Promise<string> => {
  const style = styleOf(await recentSubjects(p.lease.worktree.repo));
  return worded(ownWording(report, style) ?? reportSubject(p, report, style));
};

/** What `git status --porcelain` marks a file git does not track with: build output, a cache, a note — no changed file. */
const UNTRACKED = '??';
type Left = { readonly uncommitted: number; readonly committed: number };

/** How many tracked files a checkout holds changed: left uncommitted, by the reading a give-back keeps a checkout on
 *  (`worktree.ts uncommittedWork`), and changed by its commits since `base` (`verify.ts changedIn`), which are read
 *  only where there is one. Null where git could not say. */
const leftChangedIn = async (cwd: string, base: string): Promise<Left | null> => {
  const work = await uncommittedWork(cwd);
  const commits = base === '' ? ok('0') : await daemonGit(cwd, ['rev-list', '--count', `${base}..HEAD`]);
  if (!work.ok || !commits.ok) return null;
  const committed = Number(commits.value) === 0 ? [] : await changedIn(cwd, `${base}..HEAD`);
  return committed === null ? null : { uncommitted: work.value.split('\n').filter((l) => l !== '' && !l.startsWith(UNTRACKED)).length, committed: committed.length };
};

/** What is true of each as the line is said, and nothing about later: nothing here changes what becomes of them. Work
 *  left uncommitted by a task that is not a build is not committed by its report (`keepReported`), so the report lands
 *  none of it. A worker that died after it still has kept what the checkout holds as a commit on the branch, whatever
 *  the filing (`keptOn`), so the line promises nothing Briefy will never do. Its own commits are on its branch with no
 *  check run on them (`verify.ts reported` passes every such task), and that branch lands as any finished task's does,
 *  into its goal's branch with nobody asked, or on `/merge` (`landing.ts eligible`). */
const NONE_BY_ITS_REPORT = 'none is committed or landed by this report';
const ON_ITS_BRANCH = 'they can land with its planned work, or on /merge';
const leftSaid = (left: Left): string =>
  [
    left.uncommitted === 0 ? '' : `it left ${plural(left.uncommitted, 'changed file')} uncommitted in its checkout: ${NONE_BY_ITS_REPORT}`,
    left.committed === 0 ? '' : `its commits changed ${plural(left.committed, 'file')}, kept on its branch unchecked: ${ON_ITS_BRANCH}`,
  ].filter((part) => part !== '').join('; ');

/** Whether the task's row already carries a filing line: a second teaches nothing the first did not, in this run of
 *  the daemon or a later one. A store that cannot be read is no reason to stay quiet. */
const toldItsFiling = (store: Pick<Store, 'events'>, taskId: string): boolean => {
  const alerts = store.events(taskId, Number.MAX_SAFE_INTEGER, ['task.alert']);
  return alerts.ok && alerts.value.some((e) => e.type === 'task.alert' && e.kind === 'misfiled');
};

/** **A task filed to read that changed tracked files says so** (the owner, 2026-11-25: "Briefy says so if it changed
 *  files"). Said where its work is looked at as it ends, once a task: how many files, and where they stand as it is said. A
 *  task that changed nothing says nothing. */
const sayChanged = async (o: { readonly store: Pick<Store, 'events' | 'task'>; readonly bus: EventBus }, p: Pick<Progress, 'lease' | 'mode' | 'taskId'>): Promise<void> => {
  const filed = p.lease.answer === true ? null : filedNotToChange(p.mode);
  if (filed === null) return;
  const base = await taskDiffBase(p.lease, taskIn(o.store, p.taskId));
  const left = await leftChangedIn(p.lease.worktree.path, base.ok ? base.value : '');
  if (left === null || left.uncommitted + left.committed === 0 || toldItsFiling(o.store, p.taskId)) return;
  o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'misfiled', detail: `${filed} — ${leftSaid(left)}` });
};

/** Save before the report's committed-file list and the tester/verifier capture HEAD. Only an implement task is
 *  saved: reviews, answer sessions, run, investigate and browse tasks commit nothing, and one filed to read that
 *  changed tracked files is told so (`sayChanged`) — a line that could not be said never fails the report it is
 *  about. An aborted or replaced owner cannot start this save. */
export const keepReported = async (o: { readonly store: Pick<Store, 'byKind' | 'events' | 'task'>; readonly bus: EventBus }, p: Pick<Progress, 'lease' | 'mode' | 'taskId' | 'briefId'>, report: Report, signal: AbortSignal): Promise<Result<string | null, string>> => {
  // Only an implement task claims committed work (`verify.ts`, `task-completion.ts completionTidy`): a run task's
  // changed lockfile, an investigation's notes or a browse's downloads are reported, never committed and landed.
  if (p.mode !== 'implement' || p.lease.answer === true) return tryCatch(() => sayChanged(o, p)).then(() => ok(null));
  const credit = await leasedCredit({ ...o, repo: p.lease.worktree.repo }, p.taskId);
  const lines = credit.attribution === 'none' ? [] : [taskTrace(p.taskId), `Briefy-Brief: ${p.briefId}`, ...(credit.attribution === 'model' ? [`Briefy-Model: ${p.lease.model ?? p.lease.adapter}`] : [])];
  const message = await wordedBy(p, report, (text) => withCredit(withTrailers(text, lines), credit));
  const allowed = p.lease.ownerCheck?.();
  if (allowed !== undefined && !allowed.ok) return allowed;
  if (signal.aborted) return err('reported work stays in its worktree: the turn stopped');
  return keep(p.lease.worktree.path, p.taskId, { message, told: (said) => { if (said !== '') o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: said }); } });
};

/** How the work's session ended: stopped by a cap or the watch, or its worker died (an exit, a signal, a silence). */
type Ended = 'stopped' | 'died';
/** The kept commit's words. A worker that died left work nobody checked: its subject says it is work in progress. */
const KEPT_AS: Readonly<Record<Ended, { readonly subject: string; readonly why: string }>> = {
  stopped: { subject: 'Keep the work a cap stopped before it was committed', why: 'The cap or the watch stopped it with this uncommitted, kept so the work is on its branch.' },
  died: { subject: 'Work in progress: kept when its worker stopped', why: 'The worker ended before it reported, with this uncommitted; nothing checked it. Kept so a correction or a person can take it up.' },
};

/** The changed paths to keep past those `omitted`, and the secret-named ones (`riskOf`) left out, named; or why none is:
 *  git's refusal, or a file of any name whose bytes hold a key Briefy holds (`keys.ts keysHeld`). */
const toKeep = async (cwd: string, omitted: readonly string[]): Promise<Result<{ readonly paths: readonly string[]; readonly unkept: string }, string>> => {
  const status = await daemonGit(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { raw: true });
  if (!status.ok) return err(status.error.message);
  const changed = named(status.value, true).filter((p) => !omitted.includes(p));
  const [left, paths] = [changed.filter((p) => riskOf(p) === 'secret'), changed.filter((p) => riskOf(p) !== 'secret')];
  const keys = keysHeld();
  // One file at a time: a save with thousands of files never opens them all at once.
  const keyed = await paths.reduce<Promise<readonly string[]>>(async (found, p) => {
    const before = await found;
    return (await fileHolds(join(cwd, p), keys)) ? [...before, p] : before;
  }, Promise.resolve([]));
  if (keyed.length > 0) return err(`${keyed.join(', ')} ${keyed.length === 1 ? 'holds' : 'hold'} a key Briefy holds, so nothing is committed: take the key out and read it from the environment`);
  return ok({ paths, unkept: left.length === 0 ? '' : ` Left in the worktree as secrets by their names: ${left.join(', ')}.` });
};

/** **Work left uncommitted is not lost to a cap** (S110, with S61). #250 was stopped at a cap with twelve files
 *  changed and nothing committed, so its branch held nothing to merge or review. A task the budget or the watch stops
 *  keeps what its worktree holds as one commit on the detached HEAD its branch follows (`head.ts`) — never main's,
 *  never the landing branch's — with none of the checkout's hooks run. An ignored file never shows in the
 *  status, a secret's file (`riskOf`) is left out and named even where staged, and a key Briefy holds stops the keep.
 *  The kept commit's sha, null where nothing was left to keep, or why it could not be kept. */
export const keep = async (cwd: string, taskId: string, reported?: { readonly message: string; readonly told: (said: string) => void }, ended: Ended = 'stopped'): Promise<Result<string | null, string>> => {
  if (cwd === '' || taskId === '') return err('no worktree or task to keep work from');
  // A report leaves out Briefy's own files, past the rules text git keeps (`keepRulesOut`), read first.
  const omitted = reported === undefined ? [] : await keepRulesOut(cwd).then(async (tracked) => (await ownPaths(cwd)).filter((p) => !tracked.includes(p)));
  const kept = await toKeep(cwd, omitted);
  if (!kept.ok) return kept;
  const { paths, unkept } = kept.value;
  reported?.told(unkept.trim());
  if (paths.length === 0) return ok(null);
  const identity = await ensureCommitIdentity(cwd);
  if (!identity.ok) return err(`${IDENTITY_FAILED}: ${identity.error.message}`);
  if (reported !== undefined) return reportCommit(cwd, paths, { message: withParagraph(reported.message, unkept.trim()) });
  // The repo's hooks read this like any message: a plain subject, and a body citing a rule and the milestone it serves.
  // Which work it was is its trace, as every commit of a task's carries it — never a number in the subject (2026-10-29).
  const { subject, why } = KEPT_AS[ended];
  const message = `${subject}\n\n${why}${unkept} R29. Toward M17.\n\n${taskTrace(taskId)}`;
  return commitOnly(cwd, paths, message, { worker: true });
};

/** What a stopped task's failure text says of it: nothing where nothing was left, the sha, or why it is not kept. */
export const keptLine = (kept: Result<string | null, string>): string => {
  if (!kept.ok) return ` — its uncommitted work was not kept (${kept.error}); it is still in its worktree`;
  return kept.value === null ? '' : ` — its uncommitted work is kept as ${kept.value.slice(0, SHORT)} on its branch`;
};

type Ending = { readonly byYou: ReadonlyMap<string, string>; readonly taskId: string; readonly died?: boolean };
/** Why a failed task's work is kept, or null where it is left as it is. */
const keptFor = (error: string, at: Ending): Ended | null => {
  if (at.byYou.has(at.taskId)) return null;
  return at.died === true && pausedBy(error) === null ? 'died' : null;
};
/** A build task's worker that did something before its session ended: what `keptOn` reads as `died` on a failure. */
export const diedBuilding = (p: Pick<Progress, 'mode' | 'lease'>, tried: { readonly touched: boolean }): boolean => tried.touched && p.mode === 'implement' && p.lease.answer !== true;
/** A build whose worker **died** keeps the work its worktree holds (`died`: it did
 *  something, then its session ended in a failure that is not a pause). Bench task h-7f106085 (2026-12-03): the worker
 *  made the fix and its test passed 6/6, then a chained check hung under load and its CLI was ended (exit 143); nothing
 *  was committed, the task failed and its branch held nothing. A kill you asked for, and a pause, leave it as it is. */
export const keptOn = async <T>(outcome: Result<T, string>, at: Ending & { readonly cwd: string; readonly reported?: string | null | undefined }): Promise<Result<T, string>> => {
  const ended = outcome.ok ? null : keptFor(outcome.error, at);
  if (outcome.ok || ended === null) return outcome;
  const kept = await keep(at.cwd, at.taskId, undefined, ended);
  if (kept.ok && pausedBy(outcome.error) !== null) return outcome;
  // A report may have saved the files before this leg's final usage crossed the cap. Keep that receipt in the failure.
  const saved = kept.ok && kept.value === null ? ok(at.reported ?? null) : kept;
  return err(`${outcome.error}${keptLine(saved)}`);
};
