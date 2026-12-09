import { managedTargets } from './rules-targets.js';
// The compiled rules, written under every vendor's file name into a worktree at spawn (R15, R18 §6b) — beside the repo's
// own text, where the checkout keeps a file of that name (row 52).
import { lstatSync, readFileSync } from 'node:fs';
import { constants, lstat, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { hashOf } from '../core/prefix.js';
import { refRootOf } from '../core/branch.js';
import { BRIEFY_COAUTHOR } from './coauthor.js';
import type { Compiled } from '../memory/compile.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import type { Mode } from '../core/intent.js';
import { daemonGit, pinnedGitdir } from './daemon-git.js';
import { recentSubjects, styleOf, SUBJECT_MAX, UNKNOWN_STYLE, type SubjectStyle } from './subject-style.js';

/** Written into every worktree at spawn — Briefy's own file, or Briefy's block in the repo's own — and never committed:
 *  an untracked one is in the repo's `info/exclude`, a tracked one git is told to leave alone (`keepRulesOut`). */
export const RULES_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'] as const;

/** Where a room's CLI reads its branch and where it lands, kept current by Briefy (task row 123, `own-files.ts`). */
export const BRANCH_FILE = '.briefy-branch';

/** Literal task text for local commit checks, separate from the signed Briefy-Brief identity. */
export const TASK_BRIEF_FILE = 'briefy-task-brief';

/** Use the recorded worktree-local git dir, never the shared store or a worker-rewritten .git pointer. */
export const writeTaskBrief = async (dir: string, brief: string | undefined): Promise<Result<void, string>> => {
  const gitdir = pinnedGitdir(dir);
  if (gitdir === undefined) return err(`Cannot write task brief: no recorded Git directory for ${dir}`);
  const wrote = await tryCatch(() => writeTaskBriefAt(gitdir, brief));
  return wrote.ok ? ok(undefined) : err(`Cannot write task brief: ${wrote.error.message}`);
};

/** The same brief into a Git dir Briefy just read from a checkout no worker has touched (a merge's trial,
 *  `merge-into.ts landHere`), so its commit hook judges the merge's evidence by the brief the merge carries. */
export const writeTaskBriefAt = async (gitdir: string, brief: string | undefined): Promise<void> => {
  const file = join(gitdir, TASK_BRIEF_FILE);
  if (brief === undefined) await rm(file, { force: true });
  else await writeOwnFile(file, brief);
};

const orNone = (text: string): string => (text === '' ? '- (none yet)' : text);

/** What a report has to carry, said in the worktree rather than only in the spawn's prompt (M17 E1). The
 *  verifier runs the repo's own checks and keeps their output, so a report says only what they cannot: the lines it
 *  did not meet or that do not apply, and why (2026-11-16, `EVIDENCE_RULE`). The assumptions
 *  sentence is the one obligation nothing can re-derive from the repo, because an assumption the worker silently
 *  worked to a different answer on leaves no trace in it at all; the verifier says when one is missing. */
const REPORTING = `When this task carries a Spec, ${EVIDENCE_RULE}`;

/** What a worker needs to write a commit anyone else can read: the convention, and the two trailers that make
 *  "which brief produced this commit" answerable out of `git log` alone, on any machine, without Briefy's store
 *  (§5). The model trailer is a third and is a **setting**, not a rule — `.briefy.json` `attribution`, empty
 *  when the repo asked for none. Its text arrives from the adapter's own reported identity, so nothing here has
 *  to know whose worker it is (R18).
 *
 *  Written into the worktree rather than into the brief: it has to hold for every commit of a long task, and the
 *  brief is read once. A warm slot with no task yet gets no section at all — there is nothing true to put in it. */
export type CommitRules = {
  readonly taskId: string;
  readonly brief: string;
  readonly type: string;
  readonly model: string;
  /** **Whether Briefy's lines go in at all** (task row 107): only where the repo asked (`attribution` `briefy` or `model`).
   *  They rode every commit, rooms too, and an open-source fix carried them upstream; nothing of Briefy's reads them. */
  readonly trailers: boolean;
  /** **Whether Briefy's co-author line goes in beside the CLI's own** (the owner, 2026-10-15): read once, where the lease
   *  is asked for (`harness/credit.ts creditOf`) — your rule on the line and the repo's `attribution` — never here, so
   *  it stands on its own, with or without `trailers`. The line itself, as the repo's `identity` names it. */
  readonly coauthor?: string;
  /** A room's checkout, driven by you: no brief, so no Spec to report on — told the Reporting rule, your own CLI
   *  ended its replies with "the task had no Spec, so there are no Accept … lines to report" (live, 2026-09-30). */
  readonly driven?: true;
  /** A review's checkout (root-cause:3bb5be7a): the reviewer reads the report against the spec and writes none. Told
   *  the Reporting rule, it ran a command per Accept line — the verifier's checks again, inside the review's 2 min. */
  readonly review?: true;
};

/** What the worker is told to write into its commits (§5): the task, the brief it answers, the convention's word
 *  for this branch, and — only where the repo asked for it — the model. The model text is the one the role named
 *  or the adapter's own reported id; no file here spells a vendor's name (R18). Moved here from the pool, which
 *  was at its size (rooms task row 4). */
export const commitRules = (o: { readonly taskId: string; readonly branch: string; readonly model: string; readonly commit: { readonly brief: string; readonly attribution: string; readonly coauthor?: boolean; readonly line?: string } | undefined; readonly driven?: true; readonly mode?: Mode }): CommitRules | null =>
  o.commit === undefined ? null : { taskId: o.taskId, brief: o.commit.brief, type: refRootOf(o.branch), model: o.commit.attribution === 'model' ? o.model : '', trailers: o.commit.attribution !== 'none', ...(o.commit.coauthor === true ? { coauthor: o.commit.line ?? BRIEFY_COAUTHOR } : {}), ...(o.driven === undefined ? {} : { driven: o.driven }), ...(o.mode === 'review' ? { review: true } : {}) };

/** Said before it can be found out the hard way (1.40). This checkout's HEAD is detached on purpose: the worker
 *  commits into its own git directory and Briefy moves the branch from outside, which is what keeps a worker out
 *  of the developer's ref store altogether. A worker that reaches for `git checkout -b` gets git's own words back
 *  — `fatal: cannot lock ref 'refs/heads/…': Unable to create '….lock': Permission denied` — a sentence that
 *  names a path inside somebody else's `.git` and says nothing about us. That is exactly the failure that reads
 *  as the tool's rather than as ours, so it is pre-empted here rather than left to the refusal to explain.
 *
 *  "Refused before it runs" holds on every route that asks `forbid` before a call (2026-11-16): the plan worker, its
 *  terminal, the Codex exec worker, the raw API workers and native Codex (`native-asks.ts`). A switch inside a script a
 *  command runs is read on none, and lets Briefy move the task's branch onto the moved HEAD (`head.ts`): hence "or else". */
const HANDS_OFF = [
  'Do not run `git switch`, `git checkout <branch>`, `git checkout -b`, `git branch` or `git push`: a switch is refused',
  'before it runs, or else takes your commits off the task’s branch, and the sandbox refuses a new branch with git',
  'complaining about a lock file, not about you. If you commit yourself, keep the HEAD you are on.',
];
const DETACHED = [
  '',
  '## Your branch',
  'This checkout is on a detached HEAD on purpose, and that is not a mistake to fix.',
  'Briefy moves the branch with HEAD for you; the branch is what the developer reads, merges and reverts.',
  ...HANDS_OFF,
];

/** **A room's CLI is asked which branch it is on** (task row 123; the owner, 2026-10-10: Codex answered "I committed on the
 *  detached HEAD … Briefy moves the branch", and the owner asked what that meant). Its branch is named after your first
 *  request and you may land its work elsewhere, both after the CLI read this file — so the names are in a file Briefy
 *  keeps current (`own-files.ts`), and a CLI whose prompt hook can carry words is told them as they change. */
const ROOM_BRANCH = [
  '',
  '## Your branch',
  `Your work here is on a branch of its own, and it lands on the branch the developer merges it into. Both names are in`,
  `\`${BRANCH_FILE}\` in this folder, kept current by Briefy: it names the branch after the developer's first request, and`,
  'the developer may pick another branch to land on. Asked which branch you are on or where your work goes, read that',
  'file and answer from it. `git status` says "detached HEAD": that is only how Briefy keeps the branch out of your hands,',
  'and it moves the branch to your commits for you.',
  ...HANDS_OFF,
];

/** Said where Briefy's block sits in the repo's own file (row 52), for the same reason. git is told to leave that file
 *  alone, so the worker's own `git add` passes it by, and `git add <file>` answers with sparse-checkout advice — a
 *  worker asked to edit the repo's text that went looking for why would find the skip-worktree bit, clear it, and
 *  commit Briefy's block along with its edit. */
const KEPT_OUT = [
  '',
  '## This file',
  'Outside this block, this file is the repo’s own. The block is Briefy’s: git is told to leave the file alone',
  '(skip-worktree), so the block never reaches a commit and your own `git add` passes the file by. Edit the repo’s',
  'text where the task asks you to: when your work is checked, Briefy stages that edit for you, without the block.',
  'Do not clear the skip-worktree bit.',
  '',
].join('\n');

/** Said where a name the repo does not keep carries the text of one it does (`writeRulesFiles`): the copy is never
 *  committed, so an edit made there would be lost. */
const copyOf = (name: string): string =>
  ['', '## This file', `Outside this block, this file is a copy of the repo’s own ${name}, for an agent that reads only this name.`, `Edit the repo’s text in ${name}, never here: this copy is never committed.`, ''].join('\n');

/** The convention's word for this branch — or, in a room, the word for the change: a room opens before anything names
 *  its work, and its branch is named after it later (task row 92), so the word cannot be known when this is written. */
const typeSaid = (c: CommitRules): string => (c.driven === true ? '<feat|fix|refactor|docs|test|chore>' : c.type);

/** Said beside Briefy's co-author line: the CLI's own stays as it writes it, and a hook's no is taken once, not fought. */
const COAUTHOR_TOO = [
  '',
  'Your CLI’s own co-author line stays exactly as your CLI writes it, beside Briefy’s. If the repo’s commit-msg hook',
  'refuses Briefy’s co-author line, commit once more without it, say so once in your report, and do not try it again.',
];

/** Briefy's lines in the repo's commits: the task, the brief and the model where the repo asked for them, and Briefy's
 *  co-author line where the credit allows it — which a repo that asked for none of the others still may (`creditsBriefy`). */
const trailersOf = (c: CommitRules): readonly string[] => {
  const lines = [...(c.trailers ? [`Briefy-Task: ${c.taskId}`, `Briefy-Brief: ${c.brief}`, ...(c.model === '' ? [] : [`Briefy-Model: ${c.model}`])] : []), ...(c.coauthor === undefined ? [] : [c.coauthor])];
  if (lines.length === 0) return [];
  return ['End every commit message you write here with these trailers, last, one per line, exactly as they are:', '', ...lines.map((t) => `    ${t}`), ...(c.coauthor === undefined ? [] : COAUTHOR_TOO)];
};

/** The subject, in the style the repo's own log keeps (`subject-style.ts`) and never past `SUBJECT_MAX`. A repo with no
 *  history to read is told the convention Briefy names its branches by, as every repo was before. */
const subjectSaid = (c: CommitRules, s: SubjectStyle): string => {
  const rest = `in the imperative, at most ${String(SUBJECT_MAX)} characters, and a body when the change needs one.`;
  if (s.kind === 'plain') return `Write subjects as this repo’s history does: ${s.capital ? 'a capital' : 'a lower-case'} first letter, ${s.stop ? 'ending in a full stop' : 'no full stop at the end'}, ${rest}`;
  return `Write Conventional Commits${s.kind === 'conventional' ? ', as this repo’s history does' : ''}: a subject \`${typeSaid(c)}: <summary>\` ${rest}`;
};

const committing = (c: CommitRules, s: SubjectStyle): readonly string[] => [
  '',
  ...(c.driven === true || c.review === true ? [] : ['Briefy commits when you report, with your report’s `commit` as its message; you do not need git add or git commit. These rules apply to it, and to a commit you make yourself.']),
  '## Committing',
  subjectSaid(c, s),
  ...trailersOf(c),
  ...(c.driven === true ? ROOM_BRANCH : DETACHED),
];

const rulesFile = (c: Compiled, project: string, commit: CommitRules | null = null, o: { readonly style: SubjectStyle } = { style: UNKNOWN_STYLE }): string =>
  [
    `# ${project} — rules (compiled by Briefy; edit memory, not this file)`,
    '',
    '## Rules',
    orNone(c.rules),
    '',
    '## Feedback',
    orNone(c.feedback),
    '', '## Project card', orNone(c.card),
    ...(commit?.driven === true || commit?.review === true ? [] : ['', '## Reporting', REPORTING]),
    ...(commit === null ? [] : committing(commit, o.style)),
    '',
  ].join('\n');

/** A rules file Briefy writes is Briefy's own file, never a link to someone else's. `writeFile` follows a symlink
 *  at the last component, and a worktree is a directory the *worker* owns: `ln -s ~/.zshrc AGENTS.md` planted in
 *  its own checkout had Briefy write the compiled rules over that file, from outside the jail, on the next spawn
 *  or rotation — and `rules.write` did the same over the wire, past a `realpath` guard that saw only a directory
 *  genuinely under `<worktrees>` (driven 2026-09-05, bugs.md). O_NOFOLLOW refuses instead, and every caller comes
 *  through here. `exportManagedSection` deliberately does not: its target is the developer's own AGENTS.md in
 *  their own checkout, where a symlink is theirs to mean. */
export const NO_FOLLOW = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW;

export const writeOwnFile = async (file: string, body: string): Promise<void> => {
  const handle = await open(file, NO_FOLLOW);
  try {
    await handle.writeFile(body);
  } finally {
    await handle.close();
  }
};

/** **What Briefy wrote, said by the file itself** (R20 pass 7): a rules file written into a checkout opens on the
 *  digest of the rest. The files are Briefy's to rewrite and to give back only while they still hold what Briefy
 *  wrote — a worker asked to improve its own rules writes here, and a reclaim that reset the file lost that for
 *  good. On the file, not in memory, so a restart or the sweep a week later reads it the same way. First, not
 *  last: an edit appends far more often than it touches the top line. Where the repo's own text is kept (row 52) the
 *  seal opens Briefy's block instead, and covers the block alone: the text around it is the repo's, and an edit
 *  there is git's to show and the worker's to commit (`keepRulesOut`). */
const SEAL = /^<!-- briefy:rules ([0-9a-f]+) -->\n/u;
const SEAL_CHARS = 16;
const digestOf = (body: string): string => hashOf(body).slice(0, SEAL_CHARS);
const sealOf = (body: string): string => `<!-- briefy:rules ${digestOf(body)} -->\n${body}`;

/** **A rules file with one sentence of Briefy's said anew** and the seal made again over it (`kept-install.ts
 *  rewordRules`), or null where the file does not still hold what Briefy wrote, or does not say `from`. */
export const resealed = (text: string, from: string, to: string): string | null => {
  const own = sealed(text);
  return own?.body.includes(from) === true && digestOf(own.body) === own.seal ? text.replace(sealOf(own.body), () => sealOf(own.body.replace(from, () => to))) : null;
};

/** Briefy's part of a rules file and the seal over it — its block where the repo's text is kept around it, else the
 *  file after its first line — or null where the file carries no seal. */
const sealed = (text: string): { readonly seal: string; readonly body: string } | null => {
  const block = BLOCK.exec(text)?.[0];
  const own = block === undefined ? text : block.slice(START.length + 1).replace(END_LINE, '');
  const seal = SEAL.exec(own);
  return seal === null ? null : { seal: seal[1] ?? '', body: own.slice(seal[0].length) };
};

/** Whether a rules file still holds what Briefy wrote. Only a regular file is read: a link is not writing, and
 *  what it points at is not the checkout's. A file with no seal was written before there was one, and stays
 *  Briefy's, as it always was — a whole-file rewrite that drops the first line reads the same way. */
const asWritten = async (file: string): Promise<boolean> => {
  const stat = await tryCatch(() => lstat(file));
  if (!stat.ok || !stat.value.isFile()) return true;
  const text = await tryCatch(() => readFile(file, 'utf8'));
  if (!text.ok) return false;
  const own = sealed(text.value);
  return own === null || digestOf(own.body) === own.seal;
};

/** The rules files in a checkout that no longer hold what Briefy wrote there: the worker's own writing. */
export const rulesEditedIn = async (dir: string): Promise<readonly string[]> => {
  const read = await Promise.all(RULES_FILES.map(async (name) => ({ name, written: await asWritten(join(dir, name)) })));
  return read.filter((f) => !f.written).map((f) => f.name);
};

/** A rules file the checkout's index holds: `S` where git is told to leave it alone, its mode, its blob, its name. */
type Indexed = { readonly bit: string; readonly mode: string; readonly blob: string; readonly name: string };
const ENTRY = /^(\S) (\d+) ([0-9a-f]+) 0\t(.+)$/su;

/** The rules files the checkout tracks, as its index holds them; none in a directory git does not know. */
const indexed = async (dir: string): Promise<readonly Indexed[]> => {
  const listed = await daemonGit(dir, ['ls-files', '-v', '-s', '-z', '--', ...RULES_FILES], { raw: true });
  return (listed.ok ? listed.value.split('\0') : []).flatMap((line) => {
    const m = ENTRY.exec(line);
    return m === null ? [] : [{ bit: m[1] ?? '', mode: m[2] ?? '', blob: m[3] ?? '', name: m[4] ?? '' }];
  });
};

/** A regular file's text; null for one that is missing, a link or unreadable — a link is never followed. */
export const regularText = (file: string): string | null => {
  const read = attempt(() => (lstatSync(file).isFile() ? readFileSync(file, 'utf8') : null));
  return read.ok ? read.value : null;
};

/** The repo's own text of a rules file, as the worker left it: Briefy's block taken back out, and — where the repo's
 *  file had a managed section of its own (`/export`), which the block stands in for — that section put back. `merged`
 *  trims the trailing blank lines of the text it appends a block to; they come back from the index's copy. A file that
 *  is Briefy's whole — written over the repo's before its text was kept — says nothing of the repo's: the index stands. */
const repoPart = (disk: string, index: string): string => {
  const block = BLOCK.exec(disk);
  if (block === null) return SEAL.test(disk) ? index : disk;
  const [before, after] = [disk.slice(0, block.index), disk.slice(block.index + block[0].length)];
  const theirs = MANAGED.exec(index)?.[0];
  return theirs === undefined ? `${before.trimEnd()}${index.slice(index.trimEnd().length)}${after}` : `${before}${theirs}${after}`;
};

/** The repo's part of one tracked rules file as it stands on disk, and what the index holds; null on a git that refused. */
const repoTextOf = async (dir: string, e: Indexed): Promise<{ readonly own: string; readonly index: string } | null> => {
  const index = await daemonGit(dir, ['cat-file', 'blob', e.blob], { raw: true });
  if (!index.ok) return null;
  const disk = regularText(join(dir, e.name));
  return { own: disk === null ? index.value : repoPart(disk, index.value), index: index.value };
};

/** The blob of the repo's text, hashed as git hashes the file at its path — stored where `keep` says, else only reckoned.
 *  At its path, so a checkout git wrote with other line endings than the repo keeps (`eol=crlf`, `core.autocrlf`) is the
 *  repo's text again: hashed as it stood, every line ending was an edit, and no finished task's checkout was given back
 *  (R20 review, row 52). The same conversion `git status` makes here. Null on a git that refused. */
const blobOf = (dir: string, e: Indexed, t: { readonly own: string; readonly index: string }, o: { readonly keep: boolean }): Promise<string | null> =>
  t.own === t.index ? Promise.resolve(e.blob) : daemonGit(dir, ['hash-object', ...(o.keep ? ['-w'] : []), '--stdin', `--path=${e.name}`], { input: t.own }).then((r) => (r.ok ? r.value : null));

/** Whether Briefy has written into a tracked rules file: git leaves it alone on Briefy's word, or it holds Briefy's seal. */
const written = (dir: string, e: Indexed): boolean => {
  const disk = regularText(join(dir, e.name));
  return e.bit === 'S' || (disk !== null && sealed(disk) !== null);
};

/** One tracked rules file taken into Briefy's keeping: the repo's part of what is on disk staged where it is not what
 *  the index holds, and git told to leave the file alone. The repo's text, as the index now holds it; null on a git
 *  that refused. */
const take = async (dir: string, e: Indexed): Promise<string | null> => {
  const t = await repoTextOf(dir, e);
  const blob = t === null ? null : await blobOf(dir, e, t, { keep: true });
  if (t === null || blob === null) return null;
  if (blob !== e.blob || e.bit !== 'S') await daemonGit(dir, ['update-index', '--cacheinfo', `${e.mode},${blob},${e.name}`, '--skip-worktree', '--', e.name]);
  return t.own;
};

/** **The tracked rules files whose repo text holds an edit nobody staged, asked read only** (R20 review, row 52): no
 *  object stored and nothing staged, for a caller that promised the repo's `.git` untouched (`repo-holdings.ts`).
 *  `keepRulesOut` is the same question with the edit taken. */
export const repoTextEdited = async (dir: string): Promise<readonly string[]> => {
  const edited = await Promise.all(
    (await indexed(dir)).filter((e) => written(dir, e)).map(async (e) => {
      const t = await repoTextOf(dir, e);
      return t !== null && (await blobOf(dir, e, t, { keep: false })) !== e.blob ? [e.name] : [];
    }),
  );
  return edited.flat();
};

/** **Briefy's block kept out of git** (row 52) in every rules file the checkout tracks that Briefy has written: git is
 *  told to leave the file alone (skip-worktree), so `git add -A`, `git add <file>`, `git commit -a` and a commit naming
 *  the file all pass it by — measured on git 2.50 and 2.55, 2026-10-03, where a worker's `git add -A && git commit`
 *  had put the compiled rules on its branch over the repo's own. An edit the worker made to the repo's text there is
 *  staged without the block, so `git status` names it and the next commit takes it. A tracked file Briefy never wrote
 *  stays git's to read. Every tracked rules file's name comes back. */
export const keepRulesOut = async (dir: string): Promise<readonly string[]> => {
  const tracked = await indexed(dir);
  for (const e of tracked) if (written(dir, e)) await take(dir, e);
  return tracked.map((e) => e.name);
};

/** The tracked rules files git is told to leave alone here: after `keepRulesOut` each one's index entry already holds
 *  the repo's text, an edit of the worker's included, and `git add` refuses the file by name. */
export const leftAlone = async (dir: string): Promise<readonly string[]> => (await indexed(dir)).filter((e) => e.bit === 'S').map((e) => e.name);

/** Whether git leaves `path` alone on Briefy's word: a rules file holding Briefy's sealed text, whose index entry is the
 *  repo's own (`keepRulesOut`), so that what the file holds besides is Briefy's — no edit of the worker's hidden. */
export const keptByBriefy = (dir: string, path: string): boolean => {
  const text = RULES_FILES.some((name) => name === path) ? regularText(join(dir, path)) : null;
  return text !== null && sealed(text) !== null;
};

/** The mode git keeps a link at. A repo that links one rules name to another — `CLAUDE.md -> AGENTS.md` — got no
 *  checkout at all: Briefy will not write through a link, and that refusal failed the cut (ELOOP, 2026-10-03). The
 *  link is the repo's, it reads the file Briefy writes its block into, and it is left as it is. */
const LINK = '120000';

/** The repo's own text under each name the checkout tracks — taken into Briefy's keeping first, so an edit the worker
 *  made there is staged and a rewrite never takes it back — and null under a name it keeps as a link. One at a time:
 *  each writes the checkout's one index. */
const reposOwn = async (dir: string): Promise<ReadonlyMap<string, string | null>> => {
  const own = new Map<string, string | null>();
  for (const e of await indexed(dir)) {
    const text = e.mode === LINK ? null : await take(dir, e);
    if (text !== null || e.mode === LINK) own.set(e.name, text);
  }
  return own;
};

/** Briefy's files out of the way of a checkout of another ref (`worktree.ts`): git refuses one that would overwrite a
 *  file it does not track, and the files are written again from that ref's text straight after. A link the repo keeps
 *  is the repo's, and git moves it. */
export const clearRulesFiles = async (dir: string): Promise<void> => {
  const links = new Set((await indexed(dir)).filter((e) => e.mode === LINK).map((e) => e.name));
  await Promise.all(RULES_FILES.filter((name) => !links.has(name)).map((name) => rm(join(dir, name), { force: true })));
};

/** The file under a name the repo keeps: its own text, with Briefy's rules in it as the managed section `/export`
 *  writes, sealed inside. Under a name it does not keep, Briefy's own file, as ever. */
const bodyOf = (compiled: string, theirs: string | undefined, said: string = KEPT_OUT): string => (theirs === undefined ? sealOf(compiled) : merged(theirs, `${START}\n${sealOf(`${compiled}${said}`)}${END}\n`));

/** The compiled rules into a checkout under every name (row 52): beside the repo's own text where the checkout keeps
 *  a file of that name — its rules are the worker's too, and they used to be written over — and nothing under a name
 *  the repo keeps as a link. Under a name it does not keep, beside a copy of the first one it does: each CLI reads one
 *  of these names, and a repo that keeps only `AGENTS.md` told a worker whose CLI reads `CLAUDE.md` or `GEMINI.md`
 *  none of its rules. Else Briefy's rules on their own. */
export const writeRulesFiles = async (c: Compiled, dir: string, project: string, commit: CommitRules | null = null): Promise<Result<readonly string[], Error>> =>
  tryCatch(async () => {
    // Only where there is a commit to write: a warm slot is told nothing about commits, so its history goes unread.
    const style = commit === null ? UNKNOWN_STYLE : styleOf(await recentSubjects(dir));
    const compiled = inert(rulesFile(c, project, commit, { style }));
    const theirs = await reposOwn(dir);
    const kept = RULES_FILES.find((name) => typeof theirs.get(name) === 'string');
    const bodyFor = (name: string): string => {
      const own = theirs.get(name);
      return own !== undefined || kept === undefined ? bodyOf(compiled, own ?? undefined) : bodyOf(compiled, theirs.get(kept) ?? undefined, copyOf(kept));
    };
    await Promise.all(RULES_FILES.filter((name) => theirs.get(name) !== null).map((name) => writeOwnFile(join(dir, name), bodyFor(name))));
    return RULES_FILES.map((name) => join(dir, name));
  });

/** A tracked rules file set aside for git (`withRulesAside`): its name, and Briefy's block in it — null where none was. */
type Aside = { readonly name: string; readonly block: string | null };

/** Briefy's block out of every tracked rules file it wrote: an edit the worker made to the repo's text there staged first
 *  (`take`), so none is lost, then the file made the repo's text, git's leave-alone bit cleared, and the file read again
 *  — a command that does not read it for itself, `reset --keep`, refused it as "not uptodate" after a rewrite (git 2.50
 *  and 2.55, 2026-10-03). A link is the repo's, and a file git gives no text for, or a link in its place, stays as it is. */
const setBlockAside = async (dir: string): Promise<readonly Aside[]> => {
  const aside: Aside[] = [];
  for (const e of (await indexed(dir)).filter((i) => i.mode !== LINK && written(dir, i))) {
    const file = join(dir, e.name);
    const block = BLOCK.exec(regularText(file) ?? '')?.[0] ?? null;
    const own = await take(dir, e);
    if (own === null || !(await tryCatch(() => writeOwnFile(file, own))).ok) continue;
    await daemonGit(dir, ['update-index', '--no-skip-worktree', '--', e.name]);
    await daemonGit(dir, ['update-index', '--', e.name]);
    aside.push({ name: e.name, block });
  }
  return aside;
};

/** The same block back beside each file's new repo text, and git told again to leave the file alone — the bit first, and
 *  the block only where git took it, so a stop or a refusal between the two leaves the repo's text alone in the file,
 *  never the block where `git add` takes it. A name the index no longer holds as a file of its own — gone upstream, a
 *  link now, or mid-conflict — stays as git left it. */
const putBlockBack = async (dir: string, aside: readonly Aside[]): Promise<void> => {
  const now = await indexed(dir);
  for (const { name, block } of aside) {
    if (!now.some((e) => e.name === name && e.mode !== LINK)) continue;
    const kept = await daemonGit(dir, ['update-index', '--skip-worktree', '--', name]);
    const text = regularText(join(dir, name));
    if (kept.ok && block !== null && text !== null) await tryCatch(() => writeOwnFile(join(dir, name), merged(text, block)));
  }
};

/** **Git's way cleared of Briefy's block** for `work` in a checkout — a rebase, a merge, a checkout of another commit
 *  (row 53). A tracked rules file holds the block where git is told to leave it alone, and git refused every such move
 *  that would change the file: "Your local changes to the following files would be overwritten by checkout: AGENTS.md"
 *  (git 2.50 and 2.55, 2026-10-03), which stopped a rebase landing and every goal landing of a task that edited it.
 *  While `work` runs the file is the repo's text as the index holds it, a file like any other to git; after it — landed,
 *  conflicted or aborted — the same block goes back beside the file's new repo text. */
export const withRulesAside = async <T>(dir: string, work: () => Promise<T>): Promise<T> => {
  const aside = await setBlockAside(dir);
  try {
    return await work();
  } finally {
    await putBlockBack(dir, aside);
  }
};

/** Whether a rules file holds any of the repo's own text: one Briefy never wrote does, one with Briefy's block in it
 *  does where there is text around the block, and Briefy's own file does not. */
const holdsTheRepos = (text: string): boolean => {
  const rest = text.replace(BLOCK, '');
  return (MANAGED.test(rest) ? rest.replace(MANAGED, '') : SEAL.test(rest) ? '' : rest).trim() !== '';
};

/** What a room carries of its checkout's instruction files (`room-home.ts`): the first of `names` holding the repo's own
 *  text — the first there at all where none does — and Briefy's rules once: in it, or, where it is a file Briefy never
 *  writes (`QWEN.md`, `AGENTS.override.md`), from the checkout's own rules file. A link is never followed. */
export const carriedRules = (cwd: string, names: readonly string[]): readonly string[] => {
  const there = names.flatMap((name) => {
    const text = regularText(join(cwd, name));
    return text === null || text.trim() === '' ? [] : [text];
  });
  const carried = there.find(holdsTheRepos) ?? there[0];
  if (carried === undefined) return [];
  if (sealed(carried) !== null) return [carried];
  const rules = RULES_FILES.map((name) => regularText(join(cwd, name))).find((text): text is string => text !== null && sealed(text) !== null);
  return rules === undefined ? [carried] : [carried, BLOCK.exec(rules)?.[0] ?? rules];
};

/** Cursor reads rules from .cursor/rules; the same managed section goes there with the frontmatter it expects. */
const CURSOR_FILE = '.cursor/rules/briefy.mdc';
const CURSOR_FRONTMATTER = '---\ndescription: Briefy managed rules (compiled from memory)\nalwaysApply: true\n---\n';

const START = '<!-- briefy:managed start -->';
const END = '<!-- briefy:managed end -->';

/** A marker is a whole line of Briefy's own, and the managed section runs from the first one to the *last* —
 *  the reading half of the defect that grew a hand-written AGENTS.md by six lines every three exports
 *  (bugs.md open 8, 2026-09-05). The old match stopped at the first end marker in the file, so an end marker
 *  that had landed *inside* the section orphaned everything after it — the tail of the card, and the section's
 *  own end marker with it — and the orphan was still there, one copy longer, after the next export. Greedy to
 *  the last marker line, so a file an earlier export already broke is made whole again the next time /export
 *  runs instead of staying broken for ever; anchored to whole lines, so a sentence of the developer's own prose
 *  that merely names a marker is prose, and is left where they wrote it. */
const MANAGED = new RegExp(`^${START}$[\\s\\S]*^${END}$\\n?`, 'mu');

/** **Briefy's own block in a checkout**: the managed section whose first line is its seal — found by that line, never
 *  by the first start line in the file. A repo's own text may hold a start line with no end (an `/export` section whose
 *  end line was deleted), and a block read from there took the repo's text after it, which the next commit cut from the
 *  file (R20 review, row 52). Everything inside is inert, so the first end line after the seal is the block's own. */
const BLOCK = new RegExp(`^${START}\\n<!-- briefy:rules [0-9a-f]+ -->\\n[\\s\\S]*?^${END}$\\n?`, 'mu');
/** The end marker closing a section, and the line break after it. */
const END_LINE = new RegExp(`${END}\\n?$`, 'u');

/** The writing half: the section may not carry a marker Briefy does not mean. The repo scan takes the README's
 *  first paragraph into the card verbatim (`fit` in memory/scan.ts collapses whitespace, it does not escape),
 *  and a paragraph is free to name a marker — as is a rule, a piece of feedback, or the directory the project
 *  is named after. The words stay, so the developer still reads their own sentence; only the comment that made
 *  them a marker goes (2026-09-05). */
const MARKER_IN_TEXT = /<!-- (briefy:managed (?:start|end)) -->/gu;

const inert = (text: string): string => text.replace(MARKER_IN_TEXT, '[$1]');

export const managedSection = (c: Compiled, project: string): string => `${START}\n${inert(rulesFile(c, project))}${END}\n`;

/** The section in place of the one `current` has, or after its text. Put in by a function, so a `$&` or `$'` a rule
 *  happens to spell is the rule's words and never a pattern of `replace`'s own. */
const merged = (current: string, section: string): string => (MANAGED.test(current) ? current.replace(MANAGED, () => section) : `${current.trimEnd()}\n\n${section}`.replace(/^\n+/u, ''));

/** **What of a rules file is the person's own** (`/import`, task row 52): nothing of one Briefy wrote whole — it opens
 *  on its seal — and all of one but the section `/export` put in it. What Briefy compiled out of memory is never read
 *  back into memory as though somebody had taught it. */
export const ownPart = (text: string): string => (SEAL.test(text) ? '' : text.replace(MANAGED, '').trim());

/** The managed section goes into the rules files the main checkout already has (or AGENTS.md if none), between
 *  markers, leaving every hand-written line alone — so a vendor session opened by hand still gets the rules (pain 3). */

export const managedExportFiles = async (dir: string): Promise<readonly string[]> => [...(await managedTargets(dir, RULES_FILES)).map((f) => join(dir, f.name)), join(dir, CURSOR_FILE)];

export const exportManagedSection = async (c: Compiled, dir: string, project: string): Promise<Result<readonly string[], Error>> =>
  tryCatch(async () => {
    const section = managedSection(c, project);
    const files = await managedTargets(dir, RULES_FILES);
    await Promise.all(files.map((f) => writeFile(join(dir, f.name), merged(f.current ?? '', section))));
    await mkdir(dirname(join(dir, CURSOR_FILE)), { recursive: true });
    await writeFile(join(dir, CURSOR_FILE), `${CURSOR_FRONTMATTER}${rulesFile(c, project)}`);
    return [...files.map((f) => join(dir, f.name)), join(dir, CURSOR_FILE)];
  });
