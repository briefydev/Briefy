// How a finished branch lands, in the way the repo asked for (§5, `.briefy.json` `merge`) — and what landed.
//
// The default is per unit, not per repo. A **task** squashes: that is what GitHub defaults to, and one task is
// one commit on the developer's branch saying what it did. A **goal** keeps `--no-ff`, so the goal stays one
// node in the history with its tasks' commits under it, which is the whole shape `/merge <goal>` exists to
// preserve. A repo that wants something else says so once, in a file its whole team shares.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { wholeSubject } from '../core/phrase.js';
import { withRulesAside } from '../workers/rules-files.js';
import { BRIEFY_COAUTHOR, sameTrailer, taskTrace, tracedId } from '../workers/coauthor.js';
import { isGoalId } from '../core/goal.js';
import { inWords, namesWork } from '../ui/links.js';
import { DECLARATION, declaredIdentity } from './checks.js';
import type { MergeWay } from '../core/prefer.js';
import { loosens, movedBy, putBack, type Ratchet } from './declared-ratchet.js';
import { settleDocs } from './docs-append.js';
import { checkoutAt } from './throwaway.js';

/** Enough of a row to land it: which branch, the checkout to replay in where it still has one, and what to call it
 *  in a sentence the developer reads. */
export type Landable = { readonly branch: string; readonly worktree: string | null; readonly kind: 'task' | 'goal'; readonly label: string };

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;
/** git in the developer's repo, and git in the task's own checkout — the worker's directory, whose git is the
 *  pinned one with no hook or program that tree names (§1.51, `daemon-git.ts`): a replay run through a `.git` the
 *  worker pointed elsewhere ran that repo's hooks as the user, and under Husky 9 (`core.hooksPath=.husky/_`, an
 *  ignored folder) its pre-rebase, post-checkout and post-rewrite (measured). */
export type Gits = { readonly repo: Git; readonly checkout: Git };

/** A subject's width as a commit-msg hook may count it (R20: 60): its UTF-8 bytes, which a shell's `${#subject}` counts
 *  where no UTF-8 locale is set — a daemon started with none — and never fewer than its columns. */
const SUBJECT_COLS = 60;
const hookWidth = (text: string): number => Buffer.byteLength(text);
const SENTENCE_END = /(?<=[.!?])\s/;

/** **A task's merge onto its goal's branch is titled apart from the commit it brings** (goal g306, 2026-12-04: `git log`
 *  read each part twice, its own commit and the `--no-ff` merge of it under the very same subject). The merge says it is
 *  one, in git's own word, and names no id or branch (`subjectOf`); the task's commit keeps its subject. */
const MERGING = 'Merge: ';

/** A landing's commit message — a `/merge`'s and a task's landing on its goal alike. **The subject says what changed, in
 *  words** (the owner, 2026-10-29: "the commits, PRs etc should look meaningfull instead of just g123"; it read
 *  `Merge goal g187: Fix the root cause of…`, three said `One task`): `summary`, the work's own commit (`workSubject`),
 *  else the first sentence of what it was asked — a goal's is its ask — cut whole to the 60 columns a commit-msg hook
 *  holds it to (`hookWidth`, `core/phrase.ts wholeSubject`), the whole line leading the body when it was cut (drive
 *  2026-09-22 row 17). A goal's body is what it landed (`landedList`). Which work it was is the trace on its last line
 *  (`Briefy-Task: <id>`), as a worker's own commits carry it: the goal check, the goal's base and the edits reader find a
 *  landing's task by it (`goal-check.ts`, `goal-base.ts`, `edits-read.ts`). */
export const landingMessage = (id: string, brief: string, summary: string, merging = false): string => {
  const asked = (brief.split('\n')[0] ?? '').trim();
  const [first = '', ...rest] = isGoalId(id) ? [] : unhinted(summary).trim().split('\n');
  const line = first.trim() !== '' ? first.trim() : (asked.split(SENTENCE_END)[0] ?? asked).replace(/\.$/, '');
  const { said, whole } = subjectLine(line, asked, { merging });
  const body = isGoalId(id) ? doneOf(unhinted(summary)) : rest.join('\n').trim();
  return judged([said, whole, body, taskTrace(id)].filter((part) => part !== '').join('\n\n'));
};

/** The subject a landing's `line` makes, a merge's said as one (`MERGING`), cut whole to the hook's width — and the
 *  whole line for the body where the subject is not it. */
const subjectLine = (line: string, asked: string, o: { readonly merging: boolean }): { readonly said: string; readonly whole: string } => {
  const lead = o.merging ? MERGING : '';
  const said = wholeSubject(`${lead}${subjectOf(line, asked)}`, SUBJECT_COLS, hookWidth);
  return { said, whole: said === `${lead}${line}` ? '' : line };
};


/** git, read: its output, or no word where it failed. */
type Read = (args: readonly string[]) => Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false }>;

/** **A task's landing is titled by the work, never by a leg's story** (the third walk, 2026-11-28). The title came from
 *  the worker's last report, so a task that had a correction leg landed as `add CLI test for search; review failure was
 *  the proof test's bogus call`, and a CLI you drove landed as its chat answer, `The line is added and committed ("add
 *  typecheck line to…`, over its own commit `add typecheck line to README tests section`. A report is a leg's account to
 *  you; git keeps the work. So the one rule, for `/merge` and a landing on its goal alike (the owner, 2026-11-28: a landing
 *  has the title of the commit it lands): the subject of the first of the work's own commits, oldest first — the agent's
 *  own, or the one Briefy made of its report (`salvage.ts reportSubject`) — so a correction leg after it never titles it.
 *  Its own: on its branch and on none of `past` (the branch it lands on, and where that lands) nor its base, so neither
 *  work it was cut from that landed by squash nor what a merge brought in titles it (the sixth walk: an "Update from main"
 *  task landed on main titled by main's own commit). Where that leaves none — a branch whose one commit since its base
 *  is the merge of an update — the first it brings past `past`; '' where it brings none, so the landing says what the task
 *  was asked (`landingMessage`). */
const workSubject = async (read: Read, row: { readonly base?: string | null; readonly branch: string }, past: readonly string[]): Promise<string> => {
  const first = async (left: readonly string[]): Promise<string> => {
    const own = await read(['log', '--no-merges', '--reverse', '--format=%s', row.branch, ...left.filter((ref) => ref !== '').map((ref) => `^${ref}`), '--']);
    return own.ok ? (own.value.split('\n').map((s) => s.trim()).find((s) => s !== '') ?? '') : '';
  };
  const base = row.base ?? '';
  const own = base === '' ? '' : await first([base, ...past]);
  return own === '' ? first(past) : own;
};

/** **What a goal landed, a line a task** (the third walk: a goal's merge body listed its reviews' verdicts — "…no defect is
 *  visible in the evidence shown" — beside its changes, read off the goal's summary of every step): each task's landing
 *  on the goal's branch since `from`, by its trace, in the order they first landed, under the subject it last landed with.
 *  Briefy's own steps that land nothing — reviews, the plan, the final check — are not in it. '' where none can be read. */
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

/** A landing's message, its words read from git: a goal's ask over what it landed (`landedList`), a task's first own
 *  commit (`workSubject`), else its ask. `onto`: the branch it lands on; `beyond`: the branch that one lands on, where it
 *  is a goal's — its commits are no task's own work either; `merging`: a task's `--no-ff` merge onto its goal's branch. */
export const messageFor = async (read: Read, row: { readonly id: string; readonly brief: string; readonly base?: string | null; readonly branch: string }, onto: string, at: { readonly beyond?: string | undefined; readonly merging?: boolean } = {}): Promise<string> =>
  landingMessage(row.id, row.brief, isGoalId(row.id) ? await landedList(read, onto, row.branch) : await workSubject(read, row, [onto, at.beyond ?? '']), at.merging);

/** **A subject never names an id, a branch or an id placeholder** (goal g241, 2026-10-30: main took "Starting from branch
 *  carry/g165 (this goal's work so…" from a goal's first sentence, word for word): `line` as it is where it names none,
 *  else in words as the board titles the work (`ui/work-title.ts`, `inWords`), else the first sentence of what was
 *  asked that says something in words, else what the landing does. */
const subjectOf = (line: string, asked: string): string => {
  if (!namesWork(line)) return line;
  const sentences = [line, ...asked.split(SENTENCE_END).map((s) => s.trim().replace(/\.$/u, ''))];
  return sentences.map(inWords).find((s) => s !== '') ?? 'Land the work';
};

/** The task a landing on a goal's branch landed: the one its trace names (`landingMessage`; `traced`, the trace's values),
 *  or, from before 2026-10-29, the one its subject named (`Land task #7 on goal/x: …`). */
export const landedTaskOf = (subject: string, traced: string | undefined): string | undefined =>
  /^Land task #(\d+) on /u.exec(subject.trim())?.[1] ?? traced?.split(' ').find((id) => id !== '');

/** A summary with none of Briefy's own command hints (` — /recheck g187 to judge completion again`): a commit is read in
 *  git and on GitHub, where no Briefy command runs. */
const unhinted = (summary: string): string => summary.replace(/ — \/[a-z]+ [^\n]*$/gmu, '');
const DONE = /^#\d+ done: /u;
/** A goal's summary as a commit body: each task it finished a line of its own, in its own words (`#2651 done: …` reads
 *  `- …`), as a change log lists them; a summary that lists none, as it is. */
const doneOf = (summary: string): string => {
  const done = summary.split(' · ').map((s) => s.trim()).filter((s) => DONE.test(s));
  return done.length === 0 ? summary.trim() : done.map((s) => `- ${s.replace(DONE, '')}`).join('\n');
};

/** **No line of a landing starts with `#`** (goals g197, g199, g205, 2026-10-29): a `#` line is a comment only in git's
 *  editor, so a commit-msg hook skips it, while a landing is committed with `-m`, which keeps it. A goal's summary starts
 *  "#2651 done: …", its hold line named the reviewer's vendor tool, the hook passed it unread, and only the push's whole
 *  reading refused it. Set in by one space, the line is judged as it lands. */
const judged = (message: string): string => message.replace(/^#/gmu, ' #');

/** Git's own width for a short subject, which the short form keeps to. */
export const SHORT_COLS = 50;
const TASK_NO = /#\d+\b/gu;
const CITED = /\b(?:[RM]\d+|UNLOCK)\b/gu;
/** A line git reads as a trailer, as `credit.ts withTrailers` reads one: `Token: value`, the token one word. */
const TRAILER = /^[A-Za-z][\w-]*: \S/u;

/** Every rule and milestone ID a branch's commits cite — commits this same hook already passed (the owner, on #215's
 *  card) — on one line: the rule IDs, then the milestones and `UNLOCK` (`R6, R9. M11.`); '' where they cite none. */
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
/** **A landing the hook refuses by its bare title lands with the whole message of the commit it is titled by** (the
 *  owner's go, 2026-12-03; the final race lost five landings to a hook that asks the body for a rule ID). A landing has
 *  the title of the work's own first commit (`workSubject`) and none of its body, so a repo whose hook asks the body
 *  for something — a ticket, a sign-off, an ID — refused the landing of work it had passed commit by commit, and
 *  `citedBy` reads this repo's old IDs alone. So: that commit's message as the one who knew the repo's rule wrote it,
 *  with each trailer of the landing's that it lacks — its trace, Briefy's co-author line — and judged as it lands
 *  (`judged`). '' where no commit of the branch's has the landing's title (a goal's, a title Briefy put in words), the
 *  one that has says no more than it, or **more than one has it** (the third read, 2026-12-03): the log read here is
 *  wider than the work's own commits (`workSubject`), so of two with one title — "Keep reported task work" twice, or
 *  work the branch was cut from — the older one's body and trace would land. */
const ownMessage = (message: string, log: string): string => {
  const [title = '', ...rest] = message.split('\n');
  const [own = '', ...others] = log.split(NEXT).map((m) => m.trim()).filter((m) => m.split('\n')[0] === title);
  if (others.length > 0 || !own.includes('\n')) return '';
  const lacking = rest.filter((l) => TRAILER.test(l) && !own.split('\n').includes(l));
  const paragraphs = own.split('\n\n');
  const trailed = paragraphs.length > 1 && (paragraphs.at(-1) ?? '').split('\n').every((l) => TRAILER.test(l));
  return judged(lacking.length === 0 ? own : `${own}${trailed ? '\n' : '\n\n'}${lacking.join('\n')}`);
};

/** The forms that drop no line of the message, tried before any short one: with the IDs its commits cite, then as the
 *  commit it is titled by wrote it. */
const wholeForms = async (git: Git, repo: string, o: { readonly message: string; readonly from: string; readonly branch: string }, cited: string): Promise<readonly Omit<Worded, 'why'>[]> => {
  const log = await git(repo, ['log', '--no-merges', '--reverse', '--format=%B%x1e', `${o.from}..${o.branch}`]);
  const own = log.ok ? ownMessage(o.message, log.value) : '';
  return [...(cited === '' ? [] : [{ message: withCited(o.message, cited), dropped: [] }]), ...(own === '' ? [] : [{ message: own, dropped: [], own: true as const }])];
};

/** The short form of a landing message the repo's commit-msg hook refused (task #214: one word its brief quoted, while
 *  every task commit had passed): the subject cut to git's 50, the task numbers the message names, and the IDs the
 *  branch's own commits cite (`citedBy`) — and, last, each line of the message that says a trailer of `keep`
 *  (`sameTrailer`): Briefy's co-author line, where the credit put it in (`credit.ts creditOf`). `dropped`: each line of
 *  the first message that the short form does not keep as it was. `subject` replaces the title on the final attempt. */
export const fallbackOf = (message: string, commits: string, keep: readonly string[] = [], subject?: string): { readonly message: string; readonly dropped: readonly string[] } => {
  const lines = message.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const tasks = [...new Set(message.match(TASK_NO) ?? [])];
  const trailers = lines.slice(1).filter((l) => tracedId(l) !== undefined || keep.some((k) => sameTrailer(l, k))).join('\n');
  const kept = [subject ?? wholeSubject(lines[0] ?? '', SHORT_COLS), tasks.length === 0 ? '' : `${tasks.length === 1 ? 'Task' : 'Tasks'} ${tasks.join(', ')}.`, citedBy(commits), trailers].filter((part) => part !== '');
  const said = kept.flatMap((part) => part.split('\n'));
  return { message: kept.join('\n\n'), dropped: lines.filter((l) => !said.includes(l)) };
};

/** Keep the existing short forms first; only after both are refused, try what the landing does alone, in words. */
const shortForms = (message: string, commits: string, keep: readonly string[]): readonly Omit<Worded, 'why'>[] => {
  const credited = fallbackOf(message, commits, keep);
  const bare = fallbackOf(message, commits);
  const traced = tracedId(message);
  // The last resort says what the landing does and leaves which work it was to the trace: a subject names no id (`subjectOf`).
  const goal = /^Merge goal g\d+\b/u.test(message) || (traced !== undefined && isGoalId(traced));
  const task = /^(?:Land|Merge) task #\d+\b/u.test(message) || traced !== undefined;
  const last = goal ? "Land the goal's work" : task ? "Land the task's work" : undefined;
  return [...(credited.message === bare.message ? [bare] : [credited, bare]), ...(last === undefined ? [] : [fallbackOf(message, commits, keep, last)])];
};

/** What the repo's own commit-msg hook says of `message`: '' where it passes it, or the repo has none, its words where it
 *  refuses — and an error where it could not be asked at all, which says nothing of the message. Run as git runs it for
 *  a commit (`git hook run`, `core.hooksPath` and all), on a copy of the message: never around it. */
export const hookRefusal = async (git: Git, repo: string, message: string): Promise<Result<string, string>> => {
  const dir = await tryCatch(() => mkdtemp(join(tmpdir(), 'briefy-landing-')));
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

/** The message a landing commits with: `message` where the repo's commit-msg hook passes it; else `message` whole with
 *  the IDs the branch's commits since `from` cite (`citedBy`, `withCited`) where the hook passes that — this repo's
 *  hook refuses a body that cites no rule ID (R20), and four task merges of 2026-10-22 lost every line but the subject
 *  to it — else the whole message of the commit it is titled by (`ownMessage`), else its short form (`fallbackOf`),
 *  then its verb and work number alone, where the hook passes that.
 *  The short form keeps Briefy's co-author line
 *  where the message carries it — the line as the repo's `identity` names it, the one the credit puts in (`credit.ts
 *  creditOf`) — and goes without it only where the hook refuses it with the line and takes it without: the hook has
 *  the last word on the line. Refused every way, it says the first refusal and the last, and nothing lands. */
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
  // The body is the work's own commit's, which no card showed: said, so the owner knows whose words landed.
  if (l.why !== '' && l.own === true) return `${refused}, so it landed with the whole message of the work's own commit`;
  return l.why === '' || l.dropped.length === 0 ? '' : `${refused}, so it landed in short — dropped: ${l.dropped.map(droppedAs).join(' · ')}`;
};

/** `rebase` replays rather than merges, and it replays **in the task's own checkout**, never in the developer's:
 *  `git rebase` checks the branch out where it runs, and doing that in their tree would move them off their own
 *  branch to land somebody else's work. **One given back is replayed in a throwaway** cut from its branch (task row
 *  83): a task gives its checkout back the moment it ends (`reclaim.ts`), and the branch is all a replay
 *  reads. Cut by Briefy that moment, with every hook off, it is a tree no worker has written. */
const replay = async (git: Gits, repo: string, o: { readonly row: Landable; readonly keep: boolean }): Promise<Result<string, string>> => {
  const where = o.row.worktree ?? '';
  if (where !== '' && existsSync(where)) return replayIn(git, repo, where, o);
  // A checkout gone from disk without git's word still holds its branch for git (`already checked out`).
  await git.repo(repo, ['worktree', 'prune']);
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
  const replayed = await withRulesAside(where, async () => {
    const r = await git.checkout(where, ['rebase', onto.value.trim(), o.row.branch]);
    if (!r.ok) await git.checkout(where, ['rebase', '--abort']);
    return r;
  });
  if (!replayed.ok) return err(replayed.error);
  // A replay has no commit of its own to put your declaration back into, so it is one more on the branch, made in
  // the task's checkout like the replay (no hook of that tree runs), before your branch moves up to it.
  const put = o.keep ? await putBack(git.checkout, where, onto.value.trim()) : ok('');
  const kept = put.ok && o.keep ? await git.checkout(where, ['commit', '-q', '-m', `Keep ${DECLARATION} as the branch it lands on has it`]) : put;
  return kept.ok ? git.repo(repo, ['merge', '--ff-only', o.row.branch]) : kept;
};

/** The merge — or, stopped only on docs both sides added lines to, the same merge with both kept (`docs-append.ts`).
 *  True where git already made the commit (`-m`). */
const mergeOrSettle = async (git: Git, repo: string, args: readonly string[]): Promise<Result<boolean, string>> => {
  const merged = await git(repo, args);
  if (merged.ok) return ok(args.includes('-m'));
  return (await settleDocs(git, repo)) ? ok(false) : merged;
};

/** `keep`: the branch loosened the declaration, so yours goes back in before the commit that lands the rest
 *  (`declared-ratchet.ts`) — which is why `--no-ff` then stops short of committing, and only then. */
const by = async (git: Gits, repo: string, way: MergeWay, o: { readonly row: Landable; readonly message: string; readonly keep: boolean }): Promise<Result<string, string>> => {
  const { row, message, keep } = o;
  if (way === 'rebase') return replay(git, repo, o);
  const merged = await mergeOrSettle(git.repo, repo, way === 'merge' ? ['merge', '--no-ff', ...(keep ? ['--no-commit'] : ['-m', message]), row.branch] : ['merge', '--squash', row.branch]);
  if (!merged.ok) return err(merged.error);
  if (merged.value) return ok('');
  const kept = keep ? await putBack(git.repo, repo, 'HEAD') : ok('');
  return kept.ok ? git.repo(repo, ['commit', '-m', message]) : kept;
};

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

/** **How this branch lands** (§5, task row 93): the team's word in `.briefy.json`, then your rule — `always squash
 *  merges` (`core/prefer.ts`) — then the unit's own default: a task squashes, a goal keeps its merge commit. */
export const wayFor = async (repo: string, row: Pick<Landable, 'kind'>, preferred: MergeWay | null): Promise<MergeWay> =>
  (await declaredIdentity(repo)).merge ?? preferred ?? (row.kind === 'goal' ? 'merge' : 'squash');

/** What landed: its paths, which way it moved the declaration, and — where yours was kept — the worker's own tip,
 *  whose version is then offered (`declared-offer.ts`); '' where nothing was kept. `dropped`, `why` and `own`: the lines the
 *  repo's commit-msg hook kept out of its message, the hook's words, and whose message landed instead (`worded`). */
export type Landed = { readonly files: readonly string[]; readonly moved: Ratchet | null; readonly theirs: string } & Pick<Worded, 'dropped' | 'why' | 'own'>;

/** Land it, and answer with what landed. The paths are read here because only this knows what shape the landing
 *  took: `ORIG_HEAD` is the commit the checkout was on for every one of the three — `HEAD^1` is a worker's commit
 *  after a rebase of more than one — which is what makes one reading serve them all. Read before the caller emits
 *  its event, so the event carries them too (R29). */
export const landWork = async (git: Gits, repo: string, row: Landable, how: { readonly message: string; readonly preferred?: MergeWay | null }): Promise<Result<Landed, string>> => {
  const { message } = how;
  const way = await wayFor(repo, row, how.preferred ?? null);
  const moved = await movedBy(git.repo, repo, row.branch);
  const keep = loosens(moved);
  const theirs = keep ? await git.repo(repo, ['rev-parse', row.branch]) : ok('');
  if (!theirs.ok) return theirs;
  const landed = await by(git, repo, way, { row, message, keep });
  const said: Result<Worded, string> = landed.ok ? ok({ message, dropped: [], why: '' }) : await reworded(git, repo, way, { row, message, keep, failed: landed.error });
  if (!said.ok) return said;
  const files = await git.repo(repo, ['diff', '--name-only', 'ORIG_HEAD', 'HEAD']);
  return ok({ files: files.ok ? files.value.trim().split('\n').filter((l) => l !== '') : [], moved, theirs: theirs.value.trim(), dropped: said.value.dropped, why: said.value.why, ...(said.value.own === true ? { own: true as const } : {}) });
};
