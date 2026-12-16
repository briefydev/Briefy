// **This repository's own commit check**: work records (handoffs, logs, task notes) stay out of Git unless the task's brief
// names the file. It is run by `.githooks/pre-commit`, and is no part of the product: a person's merge never meets it.
import { join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { err, ok, tryCatch, type Result } from '../src/core/result.js';
import { git as readGit } from '../src/core/git-output.js';
import { TASK_BRIEF_FILE } from '../src/workers/rules-files.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** One evidence policy for what a commit has staged.
 *  Only new evidence is restricted; edits to existing evidence keep their ordinary review. */
const evidencePath = (path: string): boolean => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return path.startsWith('tasks/') || path.startsWith('notes/') || path.endsWith('.log') ||
  (path.startsWith('src/') && /\.(?:html|png|jpg|jpeg|gif|webp)$/u.test(path)) ||
  ((path.startsWith('src/') || path.startsWith('docs/')) && name.includes('research') && name.endsWith('.md'));
};

/** Literal repo-relative paths, with token boundaries: neither a suffix, a prefix nor a glob authorizes a file.
 *  Searching the whole path preserves spaces, tabs and newlines in Git filenames. */
const namesPath = (brief: string, path: string): boolean => {
  let at = brief.indexOf(path);
  while (at !== -1) {
    const before = at === 0 ? '' : brief[at - 1] ?? '';
    // A sentence's own full stop ends the path too ("Write src/x/frames.html."), but not a longer name (`frames.html.bak`).
    const after = brief.slice(at + path.length).replace(/^\.(?=[\s)"'`*]|$)/u, ' ')[0] ?? '';
    if ((before === '' || /[\s`"'([{<,:=*]/u.test(before)) && (after === '' || /[\s`"')\]}>;,!? :*]/u.test(after))) return true;
    at = brief.indexOf(path, at + 1);
  }
  return false;
};

const DESTINATION = "Evidence belongs in the task's report or a follow-up task.";

/** Per-run records can hide under ordinary documentation names. Read their staged bytes, not the working file.
 *  Product guides can discuss handoffs and planning; the worker's own status and work ledger distinguish its record. */
const recordText = (text: string): boolean =>
  /^#{1,6}[ \t][^\r\n]*\b(?:handoff|checkpoint|investigation|planning|research|follow-up|deferrals?)\b/imu.test(text) &&
  /^(?:Status:|Brief:|#{1,6}\s+(?:Work remaining|Work list|Completed in this worktree|Recorded verification|Follow-up brief)\b)/imu.test(text);
const recordFile = (path: string): boolean => /\.(?:md|txt|html?|rst|adoc)$/iu.test(path);
// Scope investigation records require an explicit product documentation request, regardless of their headings.
const recordName = (path: string): boolean => /(?:^|\/)(?:g\d+|task-?\d+)[-_.]|(?:^|[-_/])(?:handoff|follow-up|deferrals?|instruction-scope)(?:[-_.]|$)/iu.test(path);

/** A cited incident or a Files list is not an instruction to ship that record. An explicit request can authorize a
 *  goal-named product guide or asset, but never a worker's own status ledger (`recordText`). */
const requestedProduct = (brief: string, path: string): boolean => brief.split('\n').some((line) => {
  if (!namesPath(line, path)) return false;
  const before = line.slice(0, line.indexOf(path));
  return /\b(?:write|create|add|update|generate|render|build|publish|document)\b/iu.test(before) &&
    !/\b(?:refuse|reject|block|prevent|remove|delete|never|not|examples?|reported|incidents?)\b/iu.test(before);
});

const operationalRecords = async (git: Git, repo: string, o: { readonly paths: readonly string[]; readonly brief: string }): Promise<Result<readonly string[], string>> => {
  const read = await Promise.all(o.paths.filter(recordFile).map(async (path): Promise<Result<string | null, string>> => {
    const shown = await git(repo, ['show', `:${path}`]);
    if (!shown.ok) return err(`Operational record check could not read ${JSON.stringify(path)}: ${shown.error}`);
    return ok(recordText(shown.value) || (recordName(path) && !requestedProduct(o.brief, path)) ? path : null);
  }));
  const refused: string[] = [];
  for (const one of read) {
    if (!one.ok) return one;
    if (one.value !== null) refused.push(one.value);
  }
  return ok(refused);
};

/** Errors and refusals are caller-visible Results. */
export const checkEvidence = async (git: Git, repo: string, o: { readonly brief: string | null }): Promise<Result<string, string>> => {
  const added = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--cached', '--name-only', '--diff-filter=A', '-z', '--']);
  if (!added.ok) return err(`Evidence check could not read added paths: ${added.error}`);
  const paths = added.value.split('\0').filter((path) => path !== '');
  const brief = o.brief ?? '';
  const records = await operationalRecords(git, repo, { paths, brief });
  if (!records.ok) return records;
  const refused = paths.filter((path) => !records.value.includes(path) && evidencePath(path) && !namesPath(brief, path));
  const messages = refused.map((path) => `Blocked evidence: ${JSON.stringify(path)} — the task's own brief must name this exact path. ${DESTINATION}`);
  messages.push(...records.value.map((path) => `Blocked operational record: ${JSON.stringify(path)} — keep worker research, handoffs and deferrals in the task report or a follow-up task.`));
  return messages.length === 0 ? ok('Evidence policy passed.') : err(messages.join('\n'));
};

/** The brief file the command names, where it names one. */
const briefFile = (): string | undefined => {
  const { values } = parseArgs({ options: { staged: { type: 'boolean' }, brief: { type: 'string' } } });
  if (values.staged !== true) throw new Error('usage: .githooks/pre-commit --staged [--brief <task-brief-file>]');
  return values.brief;
};

/** The task's own brief: the file named, else the one Briefy keeps in this checkout's own Git dir for the task now
 *  in it (`rules-files.ts writeTaskBrief`, replaced on every claim and removed with no task); none, null. */
const briefIn = async (cwd: string, file: string | undefined): Promise<string | null> => {
  if (file !== undefined) return readFile(file, 'utf8');
  const dir = await readGit(cwd, ['rev-parse', '--absolute-git-dir']);
  if (!dir.ok) return null;
  const kept = await tryCatch(() => readFile(join(dir.value.trim(), TASK_BRIEF_FILE), 'utf8'));
  return kept.ok ? kept.value : null;
};

/** Importing the checker runs no command. A plain commit has one
 *  brief, the checkout's own: no variable names another, so no committer can hand the check a brief of their own. */
const evidenceCommand = async (): Promise<void> => {
  const ran = await tryCatch(async () => {
    const brief = await briefIn(process.cwd(), briefFile());
    return checkEvidence(readGit, process.cwd(), { brief });
  });
  const result = ran.ok ? ran.value : err(`Evidence check failed: ${ran.error.message}`);
  // Silent on a pass, as git's own hooks are: every commit runs it, and a line per commit is noise in each caller.
  if (result.ok) return;
  process.stderr.write(`${result.error}\n`);
  process.exitCode = 1;
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await evidenceCommand();
}
