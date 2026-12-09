// **Two rules a heal is filed under, beside its dial** (the architecture plan, "Controls that apply at every step"; the
// 2026-11-16 audit of `main-watch.ts` and the throw-probe's heals).
//
// *The same failure repeats*: "Repeating the same action requires changed evidence or conditions; a new task or session
// does not reset the limit." A failed heal counted as ended, and only open heals were looked for, so the next tip, or the
// next task's probe, filed the same heal again. Now the newest heal of a red, once it failed, blocks another until the
// evidence changes: a different set of failing cases or first error line, or a newer commit of the failing file.
//
// *Tool, service or quota is unavailable*: "Do not modify application code merely to conceal an environment failure."
// The heal's brief says "make it green again with the smallest change", and heals were filed for reds the jail alone
// makes (bench 2026-11-15/16: `ps` refused in `pool.test.ts`, a case of `throwaway.test.ts` the jail cannot pass). A red
// whose own error says the jail, or a tool or service it lacks, refused it is reported as an environment limit instead.
import { withoutAnsi } from '../workers/filter.js';
import { saidLines } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { numbersMasked } from './arbiter.js';
import { healAsk, healedAt, healOf, healTask, isHealLine, type Red } from './heal-line.js';
import { redCasesOf, redLinesOf } from './red-alone.js';
import { git } from './results.js';

/** The words a run says when the jail refused it, or a tool or service it needs is not there. */
const LIMIT = /\bEPERM\b|Operation not permitted|\bEACCES\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bECONNREFUSED\b|\bspawn \S+ ENOENT\b|command not found/u;
/** A line that says something failed, where a run names no FAIL line of its own. */
const FAILED = /error|fail|✗|✖|not ok/iu;

const ofFile = (header: string, file: string): boolean => redCasesOf(header).some((c) => c.file === file);

/** One file's FAIL lines and the first error under them, as the run printed them. */
const fileLines = (evidence: string, file: string): readonly string[] => {
  const kept: string[] = [];
  let headers: string[] = [];
  let open = false;
  for (const line of redLinesOf(evidence)) {
    if (!line.startsWith(' ')) {
      headers = open ? [...headers, line] : [line];
      open = true;
    } else if (open) {
      const mine = headers.filter((h) => ofFile(h, file));
      if (mine.length > 0) kept.push(...mine, line.trim());
      open = false;
    }
  }
  return open ? [...kept, ...headers.filter((h) => ofFile(h, file))] : kept;
};
/** What a run said, line by line, by the one reader of a text's lines (`saidLines`). */
const plainLines = (evidence: string): readonly string[] => saidLines(withoutAnsi(evidence)).map((l) => l.trim());

/** **The line that shows the jail, or a tool or service it lacks, refused this red**, or null: the file's own FAIL block
 *  where the run printed one, else every line. A slow verdict ran on the host, so it is never one. */
export const environmentLimit = (c: Red, file: string | null): string | null => {
  if (c.slow !== undefined) return null;
  const own = file === null ? [] : fileLines(c.evidence, file);
  return (own.length > 0 ? own : plainLines(c.evidence)).find((l) => LIMIT.test(l)) ?? null;
};

/** What a red is compared on across heals: its failing cases and their first error, else the first line that says it
 *  failed, else all it said — numbers masked, as the verifier compares a refusal across rounds (`failureKey`). */
const fingerprint = (said: string, file: string | null): string => {
  const own = file === null ? [] : fileLines(said, file);
  const lines = plainLines(said);
  const first = lines.find((l) => FAILED.test(l));
  return [...new Set((own.length > 0 ? own : first === undefined ? lines : [first]).map(numbersMasked))].sort().join('\n');
};

/** What a heal's brief quoted of one red check: the lines under its `- \`name\` fails` line, past its file list and its
 *  `Run only them` line, up to the next red's. */
const saidIn = (task: string, name: string): string | null => {
  const lines = task.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`- \`${name}\` fails`));
  if (from < 0) return null;
  const end = lines.findIndex((l, i) => i > from && l.startsWith('- `'));
  const section = lines.slice(from + 1, end < 0 ? undefined : end);
  const run = section.findIndex((l) => l.startsWith('Run only them: '));
  return section.slice(run + 1).join('\n');
};

type Item = { readonly red: Red; readonly file: string | null };
const names = (brief: string, item: Item): boolean =>
  item.file === null ? saidIn(healTask(brief), item.red.name) !== null : healTask(brief).split('\n').includes(item.file);

/** The newest heal of this red on this branch, where it failed: one that landed since, or one still open, blocks nothing. */
const failedHeal = (store: Pick<Store, 'tasks'>, branch: string, item: Item): TaskRow | undefined => {
  const newest = taskRows(store)
    .filter((r) => isHealLine(r.brief) && healAsk(r.brief).startsWith(healOf(branch, '')) && names(r.brief, item))
    .reduce<TaskRow | undefined>((a, r) => (a === undefined || r.at >= a.at ? r : a), undefined);
  return newest?.state === 'failed' ? newest : undefined;
};

/** The commit that last changed `file` at `sha`, or null where git cannot say: an unknown is no change. */
const lastChange = async (cwd: string, sha: string, file: string): Promise<string | null> => {
  const read = await git(cwd, ['log', '-1', '--format=%H', sha, '--', file]);
  return read.ok ? read.value.trim() : null;
};

/** Whether this red is the one the failed heal tried, with nothing since that changes it. */
const unchanged = async (cwd: string, at: { readonly sha: string; readonly was: string }, item: Item, heal: TaskRow): Promise<boolean> => {
  if (fingerprint(saidIn(healTask(heal.brief), item.red.name) ?? '', item.file) !== fingerprint(item.red.evidence, item.file)) return false;
  if (item.file === null) return true;
  const [then, now] = await Promise.all([lastChange(cwd, at.was, item.file), lastChange(cwd, at.sha, item.file)]);
  return then === null || now === null || then === now;
};

export type Repeat = { readonly heal: string; readonly said: string };

/** **Each red a failed heal already tried, with nothing since that changes it**: its file — or, where it named none, its
 *  check's name — to the failed heal and the one sentence the board says of it. `red` carries its evidence as a heal's
 *  brief keeps it, so both sides are read alike. */
export const repeatsOf = async (cwd: string, store: Pick<Store, 'tasks'>, o: { readonly branch: string; readonly sha: string; readonly red: readonly Red[] }): Promise<ReadonlyMap<string, Repeat>> => {
  const repeats = new Map<string, Repeat>();
  for (const item of o.red.flatMap((red): Item[] => (red.alone === undefined ? [{ red, file: null }] : red.alone.files.map((file) => ({ red, file }))))) {
    const heal = failedHeal(store, o.branch, item);
    const was = heal === undefined ? '' : (healedAt(heal.brief) ?? '');
    if (heal === undefined || !(await unchanged(cwd, { sha: o.sha, was }, item, heal))) continue;
    const what = item.file ?? `\`${item.red.name}\``;
    repeats.set(item.file ?? item.red.name, { heal: heal.id, said: `${what} is not healed again: #${heal.id} failed on this same red, and its failing cases, first error${item.file === null ? '' : ' and file'} are unchanged since ${was}; /resume ${heal.id} to try again` });
  }
  return repeats;
};
