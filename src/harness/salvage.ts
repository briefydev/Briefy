// **Work committed is not lost to a missing report**: the commits are the work. A leg that ended with no report but
// commits past its base is handed to the verifier as a report written from git, and the repo's own checks decide.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { err, mapErr, ok, tryCatch, type Result } from '../core/result.js';
import { hookWidth, shortened } from '../core/phrase.js';
import { secretFiles, type SecretFile } from '../core/secrets.js';
import { keysHeld, secretsHidden, secretsKnown } from '../providers/keys.js';
import { taskTrace } from '../workers/coauthor.js';
import { daemonGit } from '../workers/daemon-git.js';
import { askedKept } from '../workers/secret-yes.js';
import { emptyReport, NO_REPORT, type Report } from '../workers/report.js';
import { ensureCommitIdentity, IDENTITY_FAILED, ownPaths, uncommittedFiles } from '../workers/worktree.js';
import { keepRulesOut, leftAlone } from '../workers/rules-files.js';
import { cased, recentSubjects, reworded, styleOf, subjectFits, SUBJECT_MAX, typedAs, wordsAt, type SubjectStyle } from '../workers/subject-style.js';
import { commitOnly, ON_STDIN, taskChecks, taskDiffBase } from './checks.js';
import { taskIn, type Store } from '../memory/store.js';
import type { Leg, Progress, TaskRunnerOptions } from './legs.js';
import { cardId } from './ask.js';
import { cardSaid, type Task } from './recourse.js';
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
  return ok(emptyReport({ summary: `salvaged: the work is in ${String(commits)} commit${commits === 1 ? '' : 's'} touching ${String(changes.length)} path${changes.length === 1 ? '' : 's'}, but the worker sent no report — this line was read from git`, changes: [...changes], confidence: 0 }));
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
/** **What a worker left without a report is kept before anything judges the leg**, by the save a report gets
 *  (`keepReported`). A save git refuses leaves the leg the failure it was, its files where they are. Only a build's: with
 *  no report, any other task has not given its answer, and a commit would read as one. */
const keptUnreported = async (o: { readonly store: Store; readonly bus: EventBus } & Asking, p: Progress, leg: Leg): Promise<Leg> => {
  if (p.mode !== 'implement') { await tryCatch(() => sayChanged(o, p, NO_REPORT)); return leg; }
  const saved = await tryCatch(() => keepReported(o, p, emptyReport({ summary: UNREPORTED }), NEVER_STOPPED));
  return saved.ok && saved.value.ok && saved.value.value !== null ? { ...leg, kept: saved.value.value } : leg;
};

/** Keep unreported work, then settle only the deferred problem card. Preserve the worker's ending for spec handling
 *  and git provenance. */
export const salvageLeg = async (o: { readonly store: Store; readonly bus: EventBus } & Asking, p: Progress, leg: Leg, options: { readonly checkpoint?: boolean }): Promise<Leg> => {
  if (leg.output !== null || leg.error !== NO_REPORT || options.checkpoint === true) return leg;
  const kept = await keptUnreported(o, p, leg);
  if (!salvageOn(p, options)) return kept;
  const tried = await tryCatch(() => salvageTask(o.store, p));
  if (tried.ok && tried.value.ok) return kept;
  p.lease.worker.problem?.(NO_REPORT);
  return kept;
};

const SHORT = 8;

/** What `git add` may be asked for, of the paths on disk: not a rules file git leaves alone (`keepRulesOut`), nor a
 *  file the worker untracked and ignored, either of which `git add` refuses by name. */
const addable = async (cwd: string, onDisk: readonly string[]): Promise<Result<readonly string[], string>> => {
  // Without rename pairing: a renamed file's old name is a deletion here too, as the status names it.
  const gone = await daemonGit(cwd, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=D', '-z'], { raw: true });
  if (!gone.ok) return err(gone.error.message);
  const untracked = new Set(gone.value.split('\0')), held = await leftAlone(cwd);
  const asked = onDisk.filter((path) => untracked.has(path));
  // It exits 1 where none is ignored; any other failure reads the same, and `git add` then refuses the path out loud.
  const said = asked.length === 0 ? null : await daemonGit(cwd, ['check-ignore', '-z', '--stdin'], { raw: true, input: asked.join('\0') });
  const ignored = new Set(said?.ok === true ? said.value.split('\0') : []);
  return ok(onDisk.filter((path) => !held.includes(path) && !ignored.has(path)));
};

/** The report boundary uses the same path selection as salvage, but never runs checkout hooks. A staged secret
 *  holds the save rather than being included or having its staged contents discarded. */
const reportCommit = async (cwd: string, paths: readonly string[], reported: { readonly message: string }): Promise<Result<string, string>> => {
  const entries = await Promise.all(paths.map(async (path) => ({ path, exists: (await tryCatch(() => lstat(join(cwd, path)))).ok })));
  const missing = entries.filter((e) => !e.exists).map((e) => e.path);
  const removed = await daemonGit(cwd, ['update-index', '--remove', '-z', '--stdin'], { input: missing.join('\0') });
  if (!removed.ok) return err(removed.error.message);
  const present = await addable(cwd, entries.filter((e) => e.exists).map((e) => e.path));
  if (!present.ok) return present;
  if (present.value.length > 0) {
    const added = await daemonGit(cwd, ['--literal-pathspecs', 'add', '-A', ...ON_STDIN], { input: present.value.join('\0') });
    if (!added.ok) return err(added.error.message);
  }
  // Staged deletions are taken whatever their name, with the rules text from keepRulesOut; a staged addition or edit
  // outside the chosen paths still holds the save.
  const staged = await daemonGit(cwd, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=d', '-z'], { raw: true });
  if (!staged.ok) return err(staged.error.message);
  const excluded = staged.value.split('\0').filter((p) => p !== '' && !paths.includes(p));
  if (excluded.length > 0) return err(`excluded files are staged (${excluded.join(', ')}); reported work stays in its worktree`);
  const committed = await daemonGit(cwd, ['commit', '-q', '-m', reported.message]);
  if (!committed.ok) return err(committed.error.message);
  return mapErr(await daemonGit(cwd, ['rev-parse', 'HEAD']), (error) => error.message);
};

/** A report's commit message: its headline as the repo writes subjects, shortened (`core/phrase.ts`), and the whole headline as its body where it was cut. */
const reportSubject = (p: Pick<Progress, 'lease'>, report: Report, style: SubjectStyle): string => {
  const headline = report.summary.replace(/\s+/gu, ' ').trim().replace(/\.$/u, '') || 'Keep reported task work';
  const line = style.kind === 'plain' ? cased(headline, style) : typedAs(headline, style, p.lease.worktree);
  const whole = style.kind === 'plain' && style.stop ? `${line}.` : line;
  const subject = shortened(whole, SUBJECT_MAX, hookWidth);
  return subject === whole ? subject : `${subject}\n\n${headline}`;
};

/** Briefy's own lines: it writes them after the message, so a worker's wording never carries them in its place — a
 *  `Briefy-Task` the worker wrote would be the first one a landing reads back (`merge-way.ts landedTaskOf`). */
const OWN_LINE = /^Briefy-[\w-]+:/u;
/** Past this a wording is no commit message, and not an argument `git commit -m` takes. */
const WORDING_CHARS = 4000;

/** **The worker's own commit message** (`report.commit`), where it reads as one: a subject as the repo's history asks
 *  (`subject-style.ts subjectFits`, its own length rule), a blank line before any body, no NUL, and no more than
 *  `WORDING_CHARS`; else null. No hook is asked here: a worker's report would start a program outside its jail, so the
 *  repo's commit-msg hook reads it at the landing (`merge-way.ts worded`). */
const ownWording = (report: Report, style: SubjectStyle): string | null => {
  const text = (report.commit ?? '').replace(/\r\n/gu, '\n').split('\n').filter((line) => !OWN_LINE.test(line)).join('\n').trim();
  const [subject = '', gap = ''] = text.split('\n');
  const reads = subject !== '' && gap === '' && text.length <= WORDING_CHARS && !text.includes('\0');
  return reads && subjectFits(subject, style) ? text : null;
};

type Saves = { readonly store: Pick<Store, 'byKind' | 'events' | 'task'>; readonly bus: EventBus } & Asking;
type Saved = Pick<Progress, 'lease' | 'mode' | 'taskId' | 'briefId'>;
/** A report's commit message, with the repo's style: the worker's own words where they read as one, else its headline's. */
const wordedBy = async (o: Saves, p: Saved, report: Report) => {
  const credit = await leasedCredit({ ...o, repo: p.lease.worktree.repo }, p.taskId), style = styleOf(await recentSubjects(p.lease.worktree.repo));
  const lines = credit.attribution === 'none' ? [] : [taskTrace(p.taskId), `Briefy-Brief: ${p.briefId}`, ...(credit.attribution === 'model' ? [`Briefy-Model: ${p.lease.model ?? p.lease.adapter}`] : [])];
  // The worker's words reach a commit that lands: a secret in them is hidden as it is in a brief.
  return { style, credit, message: withCredit(withTrailers(secretsHidden(ownWording(report, style) ?? reportSubject(p, report, style)), lines), credit) };
};
/** The message Briefy's commit of this report has at HEAD, where the repo types its subjects and it has no type; else ''. */
export const untypedCommit = async (o: Saves, p: Saved, report: Report): Promise<string> => {
  const { style, message } = await wordedBy(o, p, report);
  return p.mode !== 'implement' || subjectFits(message, style) || (await wordsAt(p.lease.worktree.path)) !== message.trim() ? '' : message;
};
/** …given the words of the report its worker was asked for (`readied.ts`). */
export const retyped = async (o: Saves, p: Saved, first: Report, again: Report): Promise<void> => reworded(p.lease.worktree.path, await untypedCommit(o, p, first), (await wordedBy(o, p, again)).message);

type Left = { readonly uncommitted: number; readonly committed: number };

/** How many files a checkout holds uncommitted (`worktree.ts uncommittedFiles`), and how many the repo had its commits
 *  since `base` changed (`verify.ts changedIn`), read only where there is one. Saved, what is
 *  still uncommitted is a secret's file, which the save has said. Null where git could not say. */
const leftChangedIn = async (cwd: string, base: string, unsaved: string): Promise<Left | null> => {
  const work = await uncommittedFiles(cwd);
  const commits = base === '' ? ok('0') : await daemonGit(cwd, ['rev-list', '--count', `${base}..HEAD`]);
  if (!work.ok || !commits.ok) return null;
  const committed = Number(commits.value) === 0 ? [] : await changedIn(cwd, `${base}..HEAD`, ['--diff-filter=a']);
  return committed === null ? null : { uncommitted: unsaved === '' ? 0 : work.value.length, committed: committed.length };
};

/** What is true of its commits as the line is said: they are on its branch unchecked (`verify.ts reported`), and land as
 *  any finished task's do (`landing.ts eligible`). */
const ON_ITS_BRANCH = 'they can land with its planned work, or on /merge';
const leftSaid = (left: Left, unsaved: string): string =>
  [
    left.uncommitted === 0 ? '' : `it left ${plural(left.uncommitted, 'changed file')} uncommitted in its checkout: ${unsaved}`,
    left.committed === 0 ? '' : `its commits changed ${plural(left.committed, 'file')}, kept on its branch unchecked: ${ON_ITS_BRANCH}`,
  ].filter((part) => part !== '').join('; ');

/** Whether the task's row already carries a filing line, in this run of the daemon or a later one. A store that
 *  cannot be read is no reason to stay quiet. */
const toldItsFiling = (store: Pick<Store, 'events'>, taskId: string): boolean => {
  const alerts = store.events(taskId, Number.MAX_SAFE_INTEGER, ['task.alert']);
  return alerts.ok && alerts.value.some((e) => e.type === 'task.alert' && e.kind === 'misfiled');
};

/** **A task filed to read that changed the repo's files says so**, once, as it ends: how many files, and where they stand;
 *  and so does one whose work could not be saved, with why (`unsaved`). One that only wrote new files says nothing. */
const sayChanged = async (o: { readonly store: Pick<Store, 'events' | 'task'>; readonly bus: EventBus }, p: Pick<Progress, 'lease' | 'mode' | 'taskId'>, unsaved: string): Promise<void> => {
  const filed = p.lease.answer === true ? null : filedNotToChange(p.mode);
  if (filed === null) return;
  const base = await taskDiffBase(p.lease, taskIn(o.store, p.taskId));
  const left = await leftChangedIn(p.lease.worktree.path, base.ok ? base.value : '', unsaved);
  if (left === null || left.uncommitted + left.committed === 0 || toldItsFiling(o.store, p.taskId)) return;
  o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'misfiled', detail: `${filed} — ${leftSaid(left, unsaved)}` });
};

/** **What a finished task wrote is committed, whatever it was filed to do**, before the report's committed-file list and
 *  the tester/verifier capture HEAD: a merge and a diff read commits alone. A review and an answer session may not write
 *  their checkout (`pool.ts`), so nothing there is theirs. An answer stands where its files could not be saved, and says
 *  so (`sayChanged`); a build's report does not. */
export const keepReported = async (o: Saves, p: Saved, report: Report, signal: AbortSignal): Promise<Result<string | null, string>> => {
  if (p.mode === 'review' || p.lease.answer === true) return ok(null);
  const saved = await savedReport(o, p, report, signal);
  if (p.mode === 'implement') return saved;
  await tryCatch(() => sayChanged(o, p, saved.ok ? '' : saved.error));
  return saved.ok ? saved : ok(null);
};

/** An aborted or replaced owner cannot start this save, nor finish it past a card. */
const savedReport = async (o: Saves, p: Saved, report: Report, signal: AbortSignal): Promise<Result<string | null, string>> => {
  const { message } = await wordedBy(o, p, report);
  const still = (): Result<null, string> => { const allowed = p.lease.ownerCheck?.() ?? ok(undefined); return !allowed.ok ? allowed : signal.aborted ? err('reported work stays in its worktree: the turn stopped') : ok(null); };
  const now = still();
  if (!now.ok) return now;
  return keep(p.lease.worktree.path, p.taskId, { message, asked: askedToCommit(o, p), still, told: (left) => { if (left.length > 0) o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: leftOut(left).trim() }); } });
};

/** How the work's session ended: stopped by a cap or the watch, or its worker died (an exit, a signal, a silence). */
type Ended = 'stopped' | 'died';
/** The kept commit's words. A worker that died left work nobody checked: its subject says it is work in progress. */
const KEPT_AS: Readonly<Record<Ended, { readonly subject: string; readonly why: string }>> = {
  stopped: { subject: 'Keep the work a cap stopped before it was committed', why: 'The cap or the watch stopped it with this uncommitted, kept so the work is on its branch.' },
  died: { subject: 'Work in progress: kept when its worker stopped', why: 'The worker ended before it reported, with this uncommitted; nothing checked it. Kept so a correction or a person can take it up.' },
};

/** Who a card goes to, and whether nobody is asked here (`never.ts nobodyAskedFor`). */
type Asking = { readonly asker?: TaskRunnerOptions['asker'] | undefined; readonly nobodyAsked?: TaskRunnerOptions['nobodyAsked'] };
/** Whether to commit these files too: a yes on the card, and nothing else. */
type AskedToCommit = (left: readonly SecretFile[]) => Promise<boolean>;
const LEAVE_OUT = 'leave out', COMMIT = 'commit';
const saidLeft = (left: readonly SecretFile[]): string => left.map((l) => `${l.path} (${l.why})`).join(', ');
const leftOut = (left: readonly SecretFile[]): string => (left.length === 0 ? '' : ` Left in the worktree as secrets: ${saidLeft(left)}.`);

/** **A secret's file is committed only on a yes**: one card names them, and every other ending — nobody there, its
 *  clock, a stop, full-auto — leaves them out. */
const askedToCommit = (o: Asking, { taskId, lease }: Pick<Task, 'taskId' | 'lease'>): AskedToCommit => async (left) => {
  if (left.length === 0 || o.asker === undefined || o.nobodyAsked?.(lease) === true) return false;
  const them = left.length === 1 ? 'it' : 'them';
  const said = await cardSaid({ asker: o.asker, ...(o.nobodyAsked === undefined ? {} : { nobodyAsked: o.nobodyAsked }) }, { taskId, lease }, { here: lease?.open, id: cardId('secret-files', taskId), text: `This task’s commit leaves out ${saidLeft(left)}. Commit ${them} too?`, choices: [LEAVE_OUT, COMMIT], does: { [LEAVE_OUT]: 'stays uncommitted in the worktree', [COMMIT]: 'committed on the task’s branch, and lands with it' } });
  return said === COMMIT;
};

const keyedSaid = (keyed: readonly string[]): string => `${keyed.join(', ')} ${keyed.length === 1 ? 'holds' : 'hold'} a key Briefy holds, so nothing is committed: take the key out and read it from the environment`;

type Found = { readonly changed: readonly string[]; readonly secret: readonly SecretFile[]; readonly values: { readonly known: readonly string[]; readonly held: readonly string[] } };
/** The secrets left out: all but those the card said to commit, never one holding a key Briefy holds; and, as the worker
 *  may still be writing while the card is up, any of the rest found holding one once it is answered, unasked. */
const leftBy = async (cwd: string, asked: AskedToCommit | undefined, f: Found): Promise<Result<readonly SecretFile[], string>> => {
  const offered = f.secret.filter((s) => s.held !== true);
  if (offered.length === 0) return ok(f.secret);
  const yes = await askedKept(cwd, offered.map((s) => s.path), async () => (await asked?.(offered)) === true), later = await secretFiles(cwd, f.changed.filter((p) => !f.secret.some((s) => s.path === p)), f.values);
  return later.keyed.length > 0 ? err(keyedSaid(later.keyed)) : ok([...(yes ? f.secret.filter((s) => s.held === true) : f.secret), ...later.secret]);
};

/** The changed paths to keep past those `omitted`, and the secrets (`core/secrets.ts secretFiles`) `leftBy` the card,
 *  `told` once `still` lets the keep go on; or why none is kept: a key Briefy holds in a file not named as a secret. */
const toKeep = async (cwd: string, omitted: readonly string[], o: Keeping): Promise<Result<{ readonly paths: readonly string[]; readonly left: readonly SecretFile[] }, string>> => {
  const status = await daemonGit(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { raw: true });
  if (!status.ok) return err(status.error.message);
  // A file untracked but still on disk is named twice: as deleted, and as new.
  const changed = [...new Set(named(status.value, true))].filter((p) => !omitted.includes(p)), values = { known: secretsKnown().map((k) => k.value), held: keysHeld() };
  const { secret, keyed } = await secretFiles(cwd, changed, values);
  if (keyed.length > 0) return err(keyedSaid(keyed));
  const chosen = await leftBy(cwd, o.asked, { changed, secret, values });
  if (!chosen.ok) return chosen;
  const left = chosen.value, still = o.still?.() ?? ok(null);
  if (!still.ok) return still;
  o.told?.(left);
  return ok({ paths: changed.filter((p) => !left.some((l) => l.path === p)), left });
};

/** **Work left uncommitted is not lost**: kept as one commit on the detached HEAD its branch follows (`head.ts`), no
 *  hook run, worded by a report's `message` or how the task `ended`, its secrets as `toKeep` leaves them. The kept
 *  commit's sha, null where nothing was left to keep, or why it could not be kept. */
type Keeping = { readonly message?: string; readonly ended?: Ended; readonly asked?: AskedToCommit; readonly told?: (left: readonly SecretFile[]) => void; readonly still?: () => Result<null, string> };
export const keep = async (cwd: string, taskId: string, o: Keeping = {}): Promise<Result<string | null, string>> => {
  if (cwd === '' || taskId === '') return err('no worktree or task to keep work from');
  const kept = await toKeep(cwd, await omittedBy(cwd, o.message), o);
  if (!kept.ok) return kept;
  const { paths, left } = kept.value, unkept = leftOut(left);
  if (paths.length === 0) return ok(null);
  const identity = await ensureCommitIdentity(cwd);
  if (!identity.ok) return err(`${IDENTITY_FAILED}: ${identity.error.message}`);
  return o.message === undefined ? stoppedCommit(cwd, taskId, paths, { ended: o.ended, unkept }) : reportCommit(cwd, paths, { message: withParagraph(o.message, unkept.trim()) });
};

/** A report leaves out Briefy's own files, past the rules text git keeps (`keepRulesOut`), read first. */
const omittedBy = async (cwd: string, message: string | undefined): Promise<readonly string[]> =>
  message === undefined ? [] : keepRulesOut(cwd).then(async ({ tracked }) => (await ownPaths(cwd)).filter((p) => !tracked.includes(p)));

/** A stopped task's commit, in words for how it ended. Which work it was is its trace, never a number in the subject. */
const stoppedCommit = (cwd: string, taskId: string, paths: readonly string[], o: { readonly ended: Ended | undefined; readonly unkept: string }): Promise<Result<string, string>> => {
  const { subject, why } = KEPT_AS[o.ended ?? 'stopped'];
  return commitOnly(cwd, paths, `${subject}\n\n${why}${o.unkept} R29. Toward M17.\n\n${taskTrace(taskId)}`, { worker: true });
};

/** What a stopped task's failure text says of it: the sha or why it is not kept, and the secrets' files `left` out of
 *  it, by name; nothing where nothing was left. */
export const keptLine = (kept: Result<string | null, string>, left: readonly SecretFile[] = []): string => {
  if (!kept.ok) return ` — its uncommitted work was not kept (${kept.error}); it is still in its worktree`;
  const named = left.length === 0 ? '' : ` — left uncommitted in its worktree as secrets: ${saidLeft(left)}`;
  return `${kept.value === null ? '' : ` — its uncommitted work is kept as ${kept.value.slice(0, SHORT)} on its branch`}${named}`;
};

/** An ending that commits nothing says how many files it left uncommitted, where it left any. */
const asLeft = async <T>(outcome: Result<T, string>, cwd: string): Promise<Result<T, string>> => {
  const left = await uncommittedFiles(cwd);
  return outcome.ok || !left.ok || left.value.length === 0 ? outcome : err(`${outcome.error} — ${plural(left.value.length, 'changed file')} uncommitted, kept in its worktree`);
};
/** A build task's worker that did something before its session ended: what `keptOn` reads as `died` on a failure. */
export const diedBuilding = (p: Pick<Progress, 'mode' | 'lease'>, tried: { readonly touched: boolean }): boolean => tried.touched && p.mode === 'implement' && p.lease.answer !== true;
/** A build whose worker **died** keeps the work its worktree holds (`died`: it did something, then its session ended
 *  in a failure that is not a pause). A pause leaves it as it is, and so does a kill you asked for, which says what it
 *  left (`asLeft`), also one made while its card was up. */
export const keptOn = async <T>(outcome: Result<T, string>, at: Asking & Pick<Task, 'taskId' | 'lease'> & { readonly byYou: ReadonlyMap<string, string>; readonly died?: boolean; readonly cwd: string; readonly reported?: string | null | undefined }): Promise<Result<T, string>> => {
  if (outcome.ok || pausedBy(outcome.error) !== null) return outcome;
  const byYou = (): boolean => at.byYou.has(at.taskId);
  if (byYou()) return asLeft(outcome, at.cwd);
  if (at.died !== true) return outcome;
  let left: readonly SecretFile[] = [];
  const kept = await keep(at.cwd, at.taskId, { ended: 'died', asked: askedToCommit(at, at), told: (named) => { left = named; }, still: () => (byYou() ? err('stopped by you while its card was up') : ok(null)) });
  if (!kept.ok && byYou()) return asLeft(outcome, at.cwd);
  // A report may have saved the files before this leg's final usage crossed the cap. Keep that receipt in the failure.
  const saved = kept.ok && kept.value === null ? ok(at.reported ?? null) : kept;
  return err(`${outcome.error}${keptLine(saved, left)}`);
};
