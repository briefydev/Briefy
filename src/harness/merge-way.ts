// How a finished branch lands (`wayFor`), and what landed. By default a **task** squashes: one commit saying what it did.
// A **goal** keeps `--no-ff`, so it stays one node in the history with its tasks' commits under it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { hookWidth, shortened } from '../core/phrase.js';
import { withRulesAside } from '../workers/rules-files.js';
import { BRIEFY_COAUTHOR, sameTrailer, taskTrace, tracedId } from '../workers/coauthor.js';
import { isGoalId } from '../core/goal.js';
import { DECLARATION, declaredIdentity } from './checks.js';
import { oneAtATime } from '../core/serialize.js';
import { settingIn } from '../core/setting.js';
import type { MergeWay } from '../core/prefer.js';
import { movedBetween, putBack, type Ratchet } from './declared-ratchet.js';
import { keepFor, type Keep } from '../core/declared-keep.js';
import { settleDocs } from './docs-append.js';
import { placeOfOrigin } from './lands-on.js';
import type { Separate } from '../memory/task-filing.js';
import { checkoutAt } from './throwaway.js';
import { worktreesPruned } from '../workers/daemon-git.js';
import { ownTemp } from '../workers/own-temp.js';

/** Enough of a row to land it: which branch, the checkout to replay in where it still has one, and what to call it
 *  in a sentence the developer reads. */
export type Landable = { readonly branch: string; readonly worktree: string | null; readonly kind: 'task' | 'goal'; readonly label: string; readonly origin?: { readonly kind: string; readonly ref: string } | undefined } & Partial<Separate>;

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;
/** git in the developer's repo, and git in the task's own checkout — the worker's directory, whose git is the
 *  pinned one with no hook or program that tree names (§1.51, `daemon-git.ts`): a replay run through a `.git` the
 *  worker pointed elsewhere ran that repo's hooks as the user, and under Husky 9 (`core.hooksPath=.husky/_`, an
 *  ignored folder) its pre-rebase, post-checkout and post-rewrite (measured). */
export type Gits = { readonly repo: Git; readonly checkout: Git };

/** The width a commit-msg hook may hold a subject to. */
const SUBJECT_COLS = 60;
const SENTENCE_END = /(?<=[.!?])\s/;

/** **A task's merge onto its goal's branch is titled apart from the commit it brings**: `git log` lists both, and under
 *  one subject the part reads twice. The merge says it is one, in git's own word. */
const MERGING = 'Merge: ';

/** A landing's commit message — a `/merge`'s and a task's landing on its goal alike. **The subject says what changed, in
 *  words**: `summary`, the work's own (`workSubject`), else the first sentence of what it was asked, a goal's being its
 *  ask, shortened to the columns a hook holds it to, the whole line leading the body where it was cut. A goal's body is
 *  what it landed (`landedList`). The last line traces the work (`Briefy-Task: <id>`), as a worker's own commits do: the
 *  goal check, the goal's base and the edits reader find a landing's task by it. */
export const landingMessage = (id: string, brief: string, summary: string, merging = false): string => {
  const asked = (brief.split('\n')[0] ?? '').trim();
  const [first = '', ...rest] = isGoalId(id) ? [] : summary.trim().split('\n');
  const line = first.trim() !== '' ? first.trim() : (asked.split(SENTENCE_END)[0] ?? asked).replace(/\.$/, '');
  const { said, whole } = subjectLine(line, { merging });
  const body = isGoalId(id) ? summary.trim() : rest.join('\n').trim();
  return judged([said, whole, body, taskTrace(id)].filter((part) => part !== '').join('\n\n'));
};

/** The subject a landing's `line` makes, a merge's said as one (`MERGING`), shortened to the hook's width — and the
 *  whole line for the body where the subject is not it. */
const subjectLine = (line: string, o: { readonly merging: boolean }): { readonly said: string; readonly whole: string } => {
  const lead = o.merging ? MERGING : '';
  const said = shortened(`${lead}${line}`, SUBJECT_COLS, hookWidth);
  return { said, whole: said === `${lead}${line}` ? '' : line };
};

/** git, read: its output, or no word where it failed. */
type Read = (args: readonly string[]) => Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false }>;

/** **A task's landing is titled by the work, never by a leg's story**: a report is a leg's account, git keeps the work.
 *  One commit of its own is the whole work, its subject the title. Of several none speaks for the rest: a landing given
 *  the task's `title` says it, over a list of them; one given none says the first, oldest first.
 *  Its own: on its branch and on none of `past` (the branch it lands on, and where that lands) nor its base, so neither
 *  work it was cut from nor what a merge brought in titles it. Where that leaves none, an update's branch, what it
 *  brings past `past`; '' where it brings none, so the landing says what the task was asked (`landingMessage`). */
const workSubject = async (read: Read, row: { readonly base?: string | null; readonly branch: string }, past: readonly string[], titled: (commits: readonly string[]) => string): Promise<string> => {
  const subjects = async (left: readonly string[]): Promise<readonly string[]> => {
    const own = await read(['log', '--no-merges', '--reverse', '--format=%s', row.branch, ...left.filter((ref) => ref !== '').map((ref) => `^${ref}`), '--']);
    return own.ok ? own.value.split('\n').map((s) => s.trim()).filter((s) => s !== '') : [];
  };
  const own = await subjects([row.base ?? '', ...past]), brought = own.length > 0 ? own : await subjects(past);
  const title = brought.length > 1 ? titled(brought) : '';
  return title === '' ? brought[0] ?? '' : [title, ...brought.map((s) => `- ${s}`)].join('\n');
};

/** **What a goal landed, a line a task**: each task's landing on the goal's branch since `from`, by its trace, in the
 *  order they first landed, under the subject it last landed with. Briefy's own steps that land nothing — reviews, the
 *  plan, the final check — are not in it. '' where none can be read. */
const landedList = async (read: Read, from: string, branch: string): Promise<string> => {
  const log = await read(['log', '--first-parent', '--reverse', '--format=%s%x09%(trailers:key=Briefy-Task,valueonly,separator=%x20)', `${from}..${branch}`]);
  const byTask = new Map<string, string>();
  for (const line of log.ok ? log.value.split('\n') : []) {
    const [subject = '', traced = ''] = line.split('\t');
    const id = landedTaskOf(subject, traced.trim() === '' ? undefined : traced.trim());
    const titled = subject.trim().startsWith(MERGING) ? subject.trim().slice(MERGING.length) : subject.trim();
    if (id !== undefined && !isGoalId(id) && titled !== '') byTask.set(id, titled);
  }
  return [...byTask.values()].map((subject) => `- ${subject}`).join('\n');
};

/** A landing's message, its words read from git: a goal's ask over what it landed (`landedList`), a task's own work
 *  (`workSubject`, its `title`), else its ask. `onto`: the branch it lands on; `beyond`: the branch that one lands on, where
 *  it is a goal's — its commits are no task's own work either; `merging`: a task's `--no-ff` merge onto its goal's branch. */
export const messageFor = async (read: Read, row: { readonly id: string; readonly brief: string; readonly base?: string | null; readonly branch: string }, onto: string, at: { readonly beyond?: string | undefined; readonly merging?: boolean; readonly title?: (commits: readonly string[]) => string } = {}): Promise<string> =>
  landingMessage(row.id, row.brief, isGoalId(row.id) ? await landedList(read, onto, row.branch) : await workSubject(read, row, [onto, at.beyond ?? ''], at.title ?? (() => '')), at.merging);

/** The task a landing on a goal's branch landed: the one its trace names (`landingMessage`; `traced`, the trace's values),
 *  or, from before 2026-10-29, the one its subject named (`Land task #7 on goal/x: …`). */
export const landedTaskOf = (subject: string, traced: string | undefined): string | undefined =>
  /^Land task #(\d+) on /u.exec(subject.trim())?.[1] ?? traced?.split(' ').find((id) => id !== '');

/** **No line of a landing starts with `#`**: git's editor alone reads such a line as a comment, so a commit-msg hook skips
 *  it while `-m` keeps it. Set in by one space, the line is judged as it lands. */
const judged = (message: string): string => message.replace(/^#/gmu, ' #');

/** Git's own width for a short subject, which the short form keeps to. */
export const SHORT_COLS = 50;
const TASK_NO = /#\d+\b/gu;
const CITED = /\b(?:[RM]\d+|UNLOCK)\b/gu;
/** A line git reads as a trailer, as `credit.ts withTrailers` reads one: `Token: value`, the token one word. */
const TRAILER = /^[A-Za-z][\w-]*: \S/u;

/** Every rule and milestone ID a branch's commits cite — commits this same hook already passed — on one line: the rule
 *  IDs, then the milestones and `UNLOCK` (`R6, R9. M11.`); '' where they cite none. */
const citedBy = (commits: string): string => {
  const cited = [...new Set(commits.match(CITED) ?? [])];
  const ids = [cited.filter((id) => id.startsWith('R')), cited.filter((id) => !id.startsWith('R'))].map((group) => group.join(', ')).filter((group) => group !== '');
  return ids.length === 0 ? '' : `${ids.join('. ')}.`;
};

/** `message` whole with `ids` as a paragraph of their own: last, or before the trailer block it ends with, so git still
 *  reads Briefy's co-author line as a trailer. */
const withCited = (message: string, ids: string): string => {
  const paragraphs = message.trimEnd().split('\n\n');
  const at = paragraphs.length > 1 && (paragraphs.at(-1) ?? '').split('\n').every((l) => TRAILER.test(l)) ? -1 : paragraphs.length;
  return [...paragraphs.slice(0, at), ids, ...paragraphs.slice(at)].join('\n\n');
};

/** One commit's message from the next in a log read for `ownMessage`: a mark no message holds. */
const NEXT = '\u001e';
/** **A landing the hook refuses by its bare title lands with the whole message of the commit it is titled by**: a title
 *  carries none of that commit's body, so a repo whose hook asks the body for something, a ticket or a sign-off, refused
 *  the landing of work it had passed commit by commit. That message as it was written, with each trailer of the landing's
 *  that it lacks, and judged as it lands (`judged`). '' where no commit of the branch's has the landing's title (a
 *  goal's, a title Briefy put in words), the one that has says no more than it, or **more than one has it**: the log read
 *  here is wider than the work's own commits (`workSubject`), so the older one's body and trace would land. */
const ownMessage = (message: string, log: string): string => {
  const [title = '', ...rest] = message.split('\n');
  const [own = '', ...others] = log.split(NEXT).map((m) => m.trim()).filter((m) => m.split('\n')[0] === title);
  if (others.length > 0 || !own.includes('\n')) return '';
  const lacking = rest.filter((l) => TRAILER.test(l) && !own.split('\n').includes(l));
  const paragraphs = own.split('\n\n');
  const trailed = paragraphs.length > 1 && (paragraphs.at(-1) ?? '').split('\n').every((l) => TRAILER.test(l));
  return judged(lacking.length === 0 ? own : `${own}${trailed ? '\n' : '\n\n'}${lacking.join('\n')}`);
};

/** A landing of several commits, titled by the first it lists instead of by the task: a repo whose hook holds a subject to
 *  a form of its own (`feat: …`) passed that one. Null for a goal's, whose list is of its tasks. */
const byFirstListed = (message: string, log: string): Omit<Worded, 'why'> | null => {
  const at = message.indexOf('\n- ');
  const first = isGoalId(tracedId(message) ?? '') ? undefined : log.split(NEXT).map((m) => m.trim().split('\n')[0] ?? '').find((t) => t !== '' && message.startsWith(`\n- ${t}\n`, at));
  return first === undefined ? null : { message: `${subjectLine(first, { merging: false }).said}\n${message.slice(at)}`, dropped: message.slice(0, at).trim().split('\n').slice(-1) };
};

/** The forms that keep every line of the message but a title, tried before any short one: with the IDs its commits cite,
 *  titled by the first commit it lists, then as the commit it is titled by wrote it. */
const wholeForms = async (git: Git, repo: string, o: { readonly message: string; readonly from: string; readonly branch: string }, cited: string): Promise<readonly Omit<Worded, 'why'>[]> => {
  const log = await git(repo, ['log', '--no-merges', '--reverse', '--format=%B%x1e', `${o.from}..${o.branch}`]);
  const listed = log.ok ? byFirstListed(o.message, log.value) : null, own = log.ok ? ownMessage(listed?.message ?? o.message, log.value) : '';
  return [...(cited === '' ? [] : [{ message: withCited(o.message, cited), dropped: [] }]), ...(listed === null ? [] : [listed]), ...(own === '' ? [] : [{ message: own, dropped: [], own: true as const }])];
};

/** The short form of a landing message the repo's commit-msg hook refused (task #214: one word its brief quoted, while
 *  every task commit had passed): the subject cut to git's 50, the task numbers the message names, and the IDs the
 *  branch's own commits cite (`citedBy`) — and, last, each line of the message that says a trailer of `keep`
 *  (`sameTrailer`): Briefy's co-author line, where the credit put it in (`credit.ts creditOf`). `dropped`: each line of
 *  the first message that the short form does not keep as it was, a cut subject said by its whole line alone. `subject`
 *  replaces the title on the final attempt. */
export const fallbackOf = (message: string, commits: string, keep: readonly string[] = [], subject?: string): { readonly message: string; readonly dropped: readonly string[] } => {
  const lines = message.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const tasks = [...new Set(message.match(TASK_NO) ?? [])];
  const trailers = lines.slice(1).filter((l) => tracedId(l) !== undefined || keep.some((k) => sameTrailer(l, k))).join('\n');
  const kept = [subject ?? shortened(lines[0] ?? '', SHORT_COLS, hookWidth), tasks.length === 0 ? '' : `${tasks.length === 1 ? 'Task' : 'Tasks'} ${tasks.join(', ')}.`, citedBy(commits), trailers].filter((part) => part !== '');
  const said = kept.flatMap((part) => part.split('\n'));
  const cutOf = (whole: string, cut: string): boolean => whole !== cut && [true, false].some((merging) => subjectLine(whole, { merging }).said === cut);
  return { message: kept.join('\n\n'), dropped: lines.filter((l) => !said.includes(l) && !lines.some((whole) => cutOf(whole, l))) };
};

/** Keep the existing short forms first; only after both are refused, try what the landing does alone, in words. */
const shortForms = (message: string, commits: string, keep: readonly string[]): readonly Omit<Worded, 'why'>[] => {
  const credited = fallbackOf(message, commits, keep);
  const bare = fallbackOf(message, commits);
  const traced = tracedId(message);
  // The last resort says what the landing does and leaves which work it was to the trace.
  const goal = /^Merge goal g\d+\b/u.test(message) || (traced !== undefined && isGoalId(traced));
  const task = /^(?:Land|Merge) task #\d+\b/u.test(message) || traced !== undefined;
  const last = goal ? "Land the goal's work" : task ? "Land the task's work" : undefined;
  return [...(credited.message === bare.message ? [bare] : [credited, bare]), ...(last === undefined ? [] : [fallbackOf(message, commits, keep, last)])];
};

/** What the repo's own commit-msg hook says of `message`: '' where it passes it, or the repo has none, its words where it
 *  refuses — and an error where it could not be asked at all, which says nothing of the message. Run as git runs it for
 *  a commit (`git hook run`, `core.hooksPath` and all), on a copy of the message: never around it. */
export const hookRefusal = async (git: Git, repo: string, message: string): Promise<Result<string, string>> => {
  const dir = await tryCatch(() => ownTemp('landing'));
  if (!dir.ok) return err(`the commit-msg hook could not be asked: ${dir.error.message}`);
  try {
    const file = join(dir.value, 'COMMIT_EDITMSG');
    const ran = await tryCatch(async () => {
      await writeFile(file, `${message}\n`);
      return git(repo, ['hook', 'run', '--ignore-missing', 'commit-msg', '--', file]);
    });
    if (!ran.ok) return err(`the commit-msg hook could not be asked: ${ran.error.message}`);
    return ok(ran.value.ok ? '' : ran.value.error.trim() || 'the commit-msg hook refused it');
  } finally {
    await rm(dir.value, { recursive: true, force: true });
  }
};

/** A landing's message as the repo's commit-msg hook takes it, the lines that fell out of it, and the hook's words why
 *  ('' where none did). */
export type Worded = { readonly message: string; readonly dropped: readonly string[]; readonly why: string; /** It is the whole message of the work's own commit (`ownMessage`). */ readonly own?: true };
/** No message the hook passes: the words why, and whether the hook was asked at all — false where it never ran. */
type Unworded = { readonly said: string; readonly asked: boolean };

/** The message a landing commits with, the first of these the repo's commit-msg hook passes: `message` whole; with the IDs
 *  the branch's commits since `from` cite (`citedBy`, `withCited`), for a hook that asks for them; the whole message of
 *  the commit it is titled by (`ownMessage`); its short form (`fallbackOf`); its verb and work number alone.
 *  The short form keeps the co-author line the message carries (`credit.ts creditOf`), and goes without it only where the
 *  hook refuses it with the line and takes it without. Refused every way, it says the first refusal and the last, and
 *  nothing lands. */
export const worded = async (git: Git, repo: string, o: { readonly message: string; readonly from: string; readonly branch: string }): Promise<Result<Worded, Unworded>> => {
  const why = await hookRefusal(git, repo, o.message);
  if (!why.ok) return err({ said: why.error, asked: false });
  if (why.value === '') return ok({ message: o.message, dropped: [], why: '' });
  const refused = `the repo's commit-msg hook refused the landing message (${why.value})`;
  const commits = await git(repo, ['log', '--format=%B', `${o.from}..${o.branch}`]);
  if (!commits.ok) return err({ said: `${refused}, and ${o.branch}'s commits could not be read for the IDs they cite: ${commits.error.trim()}`, asked: true });
  const cited = citedBy(commits.value);
  const whole = await wholeForms(git, repo, o, cited);
  const { coauthor } = await declaredIdentity(repo);
  const short = await shortTaken(git, repo, [...whole, ...shortForms(o.message, commits.value, coauthor.ok ? [coauthor.value] : [])]);
  if (!short.ok) return err({ said: short.error, asked: false });
  return short.value.taken === null ? err({ said: `${refused}, ${cited === '' ? '' : `with the IDs its commits cite (${cited}) too, `}and its short form too (${short.value.why})`, asked: true }) : ok({ ...short.value.taken, why: why.value });
};

/** The first of `shorts` the repo's commit-msg hook takes, or null and its words on the last; an error where it could
 *  not be asked. The message whole with its IDs is the first, where the branch cites any. */
const shortTaken = async (git: Git, repo: string, shorts: readonly Omit<Worded, 'why'>[]): Promise<Result<{ readonly taken: Omit<Worded, 'why'> | null; readonly why: string }, string>> => {
  const [first, ...rest] = shorts;
  if (first === undefined) return ok({ taken: null, why: '' });
  const why = await hookRefusal(git, repo, first.message);
  if (!why.ok || why.value === '') return why.ok ? ok({ taken: first, why: '' }) : why;
  return rest.length === 0 ? ok({ taken: null, why: why.value }) : shortTaken(git, repo, rest);
};

/** A dropped line as the merge's own line names it: Briefy's co-author line by that name, the rest as they were. */
const droppedAs = (line: string): string => (line === BRIEFY_COAUTHOR ? 'Briefy’s co-author line' : `"${line}"`);

/** The merge's own line where the hook refused its message: what fell out of it, and the hook's words why. '' where
 *  nothing did — a message that landed whole with its IDs (`worded`) lost no line to say. One that landed as its
 *  commit's whole message (`ownMessage`) says that. */
export const droppedLine = (l: Pick<Worded, 'dropped' | 'why' | 'own'>): string => {
  const refused = `the repo's commit-msg hook refused the landing message (${l.why})`;
  // The body is the work's own commit's, which no card showed: said, so the user knows whose words landed.
  if (l.why !== '' && l.own === true) return `${refused}, so it landed with the whole message of the work's own commit`;
  return l.why === '' || l.dropped.length === 0 ? '' : `${refused}, so it landed in short — dropped: ${l.dropped.map(droppedAs).join(' · ')}`;
};

/** `rebase` replays rather than merges, and it replays **in the task's own checkout**, never in the developer's:
 *  `git rebase` checks the branch out where it runs, and doing that in their tree would move them off their own
 *  branch to land somebody else's work. **One given back is replayed in a throwaway** cut from its branch (task row
 *  83): a task gives its checkout back the moment it ends (`reclaim.ts`), and the branch is all a replay
 *  reads. Cut by Briefy that moment, with every hook off, it is a tree no worker has written. The replay and the
 *  give-back take turns at the checkout (`results.ts reclaim`): neither works in it under the other.
 *  The fast-forward runs after that turn, so a slow `post-merge` hook of yours holds no give-back, and goes to the commit
 *  the replay made, so work that reaches the task's branch in between is seen as moved (`merge-wait.ts tipMoved`). */
const replay = async (git: Gits, repo: string, o: { readonly row: Landable; readonly keep: boolean }): Promise<Result<string, string>> => {
  const tip = await replayed(git, repo, o);
  return tip.ok ? git.repo(repo, ['merge', '--ff-only', tip.value.trim()]) : tip;
};

/** The task's branch replayed onto yours, as the commit it then ends on. */
const replayed = async (git: Gits, repo: string, o: { readonly row: Landable; readonly keep: boolean }): Promise<Result<string, string>> => {
  const where = o.row.worktree ?? '';
  const own = where === '' ? null : await oneAtATime(where, async () => (existsSync(where) ? replayIn(git, repo, where, o) : null));
  if (own !== null) return own;
  await worktreesPruned(git.repo, repo); // A checkout gone from disk still holds its branch for git (`already checked out`).
  const cut = await checkoutAt(git.repo, repo, o.row.branch, { packages: false });
  if (!cut.ok) return err(`this repo asks for a rebase merge and ${o.row.label}'s checkout was given back; one could not be cut from ${o.row.branch} to replay in: ${cut.error}`);
  try {
    return await replayIn(git, repo, cut.value.dir, o);
  } finally {
    await cut.value.drop();
  }
};

/** The replay itself, in `where`: the task's own checkout, or a throwaway of its branch. */
const replayIn = async (git: Gits, repo: string, where: string, o: { readonly row: Landable; readonly keep: boolean }): Promise<Result<string, string>> => {
  const onto = await git.repo(repo, ['rev-parse', 'HEAD']);
  if (!onto.ok) return onto;
  // Briefy's block in a rules file the repo tracks is set aside for the replay and put back after it (`withRulesAside`,
  // row 53): git refused to replay onto a commit that changed that file.
  const moved = await withRulesAside(where, async () => {
    const r = await git.checkout(where, ['rebase', onto.value.trim(), o.row.branch]);
    if (!r.ok) await git.checkout(where, ['rebase', '--abort']);
    return r;
  });
  if (!moved.ok) return err(moved.error);
  // A replay has no commit of its own to put your declaration back into, so it is one more on the branch, made in
  // the task's checkout like the replay (no hook of that tree runs), before your branch moves up to it.
  const put = o.keep ? await putBack(git.checkout, where, onto.value.trim()) : ok('');
  const kept = put.ok && o.keep ? await git.checkout(where, ['commit', '-q', '-m', `Keep ${DECLARATION} as the branch it lands on has it`]) : put;
  return kept.ok ? git.repo(repo, ['rev-parse', '--verify', o.row.branch]) : kept;
};

/** The merge — or, stopped only on docs both sides added lines to, the same merge with both kept (`docs-append.ts`).
 *  True where git already made the commit (`-m`). */
const mergeOrSettle = async (git: Git, repo: string, args: readonly string[]): Promise<Result<boolean, string>> => {
  const merged = await git(repo, args);
  if (merged.ok) return ok(args.includes('-m'));
  return (await settleDocs(git, repo)) ? ok(false) : merged;
};

/** What a landing answers where it made no commit: yours put back left nothing of the branch to land. */
const NOTHING = 'nothing';
/** `keep`: yours goes back in before the commit that lands the rest
 *  (`declared-ratchet.ts`) — which is why `--no-ff` then stops short of committing, and only then. */
const by = async (git: Gits, repo: string, way: MergeWay, o: { readonly row: Landable; readonly message: string; readonly keep: boolean }): Promise<Result<string, string>> => {
  const { row, message, keep } = o;
  if (way === 'rebase') return replay(git, repo, o);
  const merged = await mergeOrSettle(git.repo, repo, way === 'merge' ? ['merge', '--no-ff', ...(keep ? ['--no-commit'] : ['-m', message]), row.branch] : ['merge', '--squash', row.branch]);
  if (!merged.ok) return err(merged.error);
  if (merged.value) return ok('');
  const kept = keep ? await putBack(git.repo, repo, 'HEAD') : ok('');
  return kept.ok ? committed(git.repo, repo, { message, empty: keep && way === 'squash' }) : kept;
};
/** With yours put back, a squash of a branch that changed only the declaration stages nothing: it lands no commit. */
const committed = async (git: Git, repo: string, o: { readonly message: string; readonly empty: boolean }): Promise<Result<string, string>> =>
  o.empty && (await git(repo, ['diff', '--cached', '--quiet'])).ok ? ok(NOTHING) : git(repo, ['commit', '-m', o.message]);

/** **A landing the repo's own commit-msg hook refused** (task #214): undone, and made once more in its short form
 *  (`worded`), never around the hook. A failure the hook had no part in — or one it could not be asked about — stays
 *  the first one's. A replay commits no landing message, so it has none to shorten. */
const reworded = async (git: Gits, repo: string, way: MergeWay, o: { readonly row: Landable; readonly message: string; readonly keep: boolean; readonly failed: string }): Promise<Result<Worded, string>> => {
  const { failed, ...landing } = o;
  if (way === 'rebase') return err(failed);
  const asked = await worded(git.repo, repo, { message: o.message, from: 'HEAD', branch: o.row.branch });
  if (!asked.ok) return err(asked.error.asked ? asked.error.said : `${failed} (${asked.error.said})`);
  if (asked.value.why === '') return err(failed);
  await git.repo(repo, ['reset', '--merge']);
  const again = await by(git, repo, way, { ...landing, message: asked.value.message });
  return again.ok ? asked : err(again.error);
};

type Way = { readonly way: MergeWay; readonly by: 'repo' | 'asked' | 'unread' | 'setting' | 'default' };
/** **How this branch lands, and what decides it**: the team's word in `.briefy.json`, then separate commits asked for this
 *  work, then your `way` setting, then the unit's own default: a task squashes, a goal keeps its merge commit. A `rebase`
 *  setting keeps the commits separate already, so it stands over the request. The setting is for merges made here, not on GitHub. */
const decided = async (repo: string, row: Pick<Landable, 'kind' | keyof Separate>, o: { readonly onGitHub?: true } = {}): Promise<Way> => {
  const { merge } = await declaredIdentity(repo);
  if (merge !== null) return { way: merge, by: 'repo' };
  const set = o.onGitHub === true ? null : settingIn('way', repo);
  if (row.separate === true && set?.value !== 'rebase') return { way: 'merge', by: row.unread === undefined ? 'asked' : 'unread' };
  return set === null ? { way: row.kind === 'goal' ? 'merge' : 'squash', by: 'default' } : { way: set.value, by: 'setting' };
};
export const wayFor = async (...at: Parameters<typeof decided>): Promise<MergeWay> => (await decided(...at)).way;

const LANDS: Readonly<Record<MergeWay, string>> = { squash: 'as one squashed commit', merge: 'as separate commits under a merge commit', rebase: 'as separate commits replayed onto the branch, with no merge commit' };
const DECIDED: Readonly<Record<Way['by'], string>> = { repo: `set by \`merge\` in this repository’s ${DECLARATION}`, asked: 'as the user asked', unread: 'Briefy’s choice', setting: 'the user’s Merge method setting; a pull request merged on GitHub does not use it', default: 'Briefy’s default' };
/** How work will land, said as it is filed and decided as its landing decides it, an overridden request named. */
export const landingSaid = async (repo: string, row: Pick<Landable, 'kind' | keyof Separate>): Promise<string> => {
  const { way, by: decider } = await decided(repo, row);
  const forPr = decider === 'asked' && (await placeOfOrigin(repo)) === 'github' ? '; a pull request needs merge commits allowed on GitHub' : '';
  const overridden = row.separate === true && way === 'squash' ? ' — this overrides the separate commits the user asked for' : '';
  return `lands ${LANDS[way]} (${DECIDED[decider]}${forPr})${row.unread === undefined ? overridden : ` — ${row.unread}`}`;
};

/** What landed: its paths, which way it moved the declaration, and — where yours was kept — the worker's own tip,
 *  whose version is then offered (`declared-offer.ts`); '' where nothing was kept. `dropped`, `why` and `own`: the lines the
 *  repo's commit-msg hook kept out of its message, the hook's words, and whose message landed instead (`worded`). */
export type Landed = { readonly files: readonly string[]; readonly moved: Ratchet | null; readonly keep: Keep; readonly theirs: string } & Pick<Worded, 'dropped' | 'why' | 'own'>;

/** Land it, and answer with what landed. The paths are read here because only this knows what shape the landing
 *  took: `ORIG_HEAD` is the commit the checkout was on for every one of the three — `HEAD^1` is a worker's commit
 *  after a rebase of more than one — which is what makes one reading serve them all. Read before the caller emits
 *  its event, so the event carries them too (R29). */
export const landWork = async (git: Gits, repo: string, row: Landable, how: { readonly message: string; /** As it was decided for the repo itself, where `repo` is a trial of it. */ readonly way?: MergeWay }): Promise<Result<Landed, string>> => {
  const { message } = how;
  const way = how.way ?? await wayFor(repo, row);
  const { moved, keep: kept } = await keepFor({ git: (args) => git.repo(repo, args), moved: (from, to) => movedBetween(git.repo, repo, from, to) }, row), keep = kept !== 'land';
  const theirs = kept === 'ask' ? await git.repo(repo, ['rev-parse', row.branch]) : ok('');
  if (!theirs.ok) return theirs;
  const landed = await by(git, repo, way, { row, message, keep });
  const said: Result<Worded, string> = landed.ok ? ok({ message, dropped: [], why: '' }) : await reworded(git, repo, way, { row, message, keep, failed: landed.error });
  if (!said.ok) return said;
  const files = landed.ok && landed.value === NOTHING ? ok('') : await git.repo(repo, ['diff', '--name-only', 'ORIG_HEAD', 'HEAD']);
  return ok({ files: files.ok ? files.value.trim().split('\n').filter((l) => l !== '') : [], moved, keep: kept, theirs: theirs.value.trim(), dropped: said.value.dropped, why: said.value.why, ...(said.value.own === true ? { own: true as const } : {}) });
};
