// The plan as a document on disk (§12 phase 3). A plan you can only read in a card is a plan you cannot argue
// with: this writes it to `~/.briefy/plans/<slug>.md`, so `^G` opens it in your editor, and reads it back —
// whatever you did to it — as the plan that runs. The file is the plan; the card is a view of it.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { asMode } from '../core/intent.js';
import { planShape, sharesKept, type Plan, type Planned } from '../core/goal.js';

const SLUG_MAX = 60;
const HEADING = '# ';
/** A task line up to its separator. What follows is read by hand (`taskOf`): as one regex, the line, its `— needs`
 *  and the blanks around them traded characters, and a plan line of 20k blanks before a lone return cost 595 ms
 *  (row 41). */
const TASK_HEAD = /^\s*(?:[-*]|\d+[.)])\s+(?:\*\*)?(investigate|implement|review|browse|run)(?:\*\*)?\s*[·:|-]/u;
/** `— needs 1, 2` at a line's end: the last dash, and only digits, commas and blanks after the word. */
const NEEDS = /^—\s*needs\s([\d,\s]+)$/u;
/** A break the line's own words may not cross: a lone return or a separator a paste brought. */
const BROKEN = /[\r\u2028\u2029]/u;
/** `<!-- task 3 -->` at a task line's end: the shown task the line was written from, numbered from 1. An edit to the
 *  line's words keeps it; a line the owner types has none. Found from its last `<!--`, so no blank is scanned twice. */
const MARK_OPEN = '<!--';
const MARK = /^<!--\s*task\s+(\d+)\s*-->\s*$/u;

/** A file name a human can find in a directory listing, from the line they typed. */
export const slugOf = (line: string): string =>
  line
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, SLUG_MAX) || 'plan';

export const planPath = (goalId: string, line: string): string => join(paths.plans, `${goalId}-${slugOf(line)}.md`);

/** What the file says. The header is the goal; every list item is a task, `— needs 1, 2` its dependencies. */
export const planText = (line: string, plan: Plan): string =>
  [
    `${HEADING}${line}`,
    '',
    `${planShape(plan.tasks)}.`,
    'Edit this file and save it: what is here when you approve is what runs.',
    'A line’s `<!-- task N -->` mark keeps the words its task carries from this work; a line you add carries none.',
    '',
    ...plan.tasks.map((t, i) => `${String(i + 1)}. **${t.mode}** · ${t.line}${t.depends_on.length === 0 ? '' : ` — needs ${t.depends_on.map((n) => String(n + 1)).join(', ')}`} <!-- task ${String(i + 1)} -->`),
    '',
  ].join('\n');

// The document numbers tasks from 1, as a person would; the plan indexes from 0.
const dependsOn = (needs: string): number[] =>
  needs
    .split(',')
    .map((n) => Number(n.trim()) - 1)
    .filter((n) => Number.isInteger(n) && n >= 0);

/** A task line and the shown task its mark names, from 0 — null for a line with no mark. */
type Read = { readonly task: Planned; readonly mark: number | null };

/** A line's words less the mark at their end, and the shown task it names — the words whole and null without one. */
const markOf = (rest: string): { readonly said: string; readonly mark: number | null } => {
  const open = rest.lastIndexOf(MARK_OPEN);
  const found = open < 0 ? null : MARK.exec(rest.slice(open));
  return found === null ? { said: rest, mark: null } : { said: rest.slice(0, open), mark: Number(found[1]) - 1 };
};

/** A task line, or null for any other line: the words after the separator, less a mark and a `— needs` at their end. */
const taskOf = (l: string): Read | null => {
  const head = TASK_HEAD.exec(l);
  if (head === null) return null;
  const { said, mark } = markOf(l.slice(head[0].length).trimStart());
  const dash = said.lastIndexOf('—');
  const needs = dash > 0 ? NEEDS.exec(said.slice(dash))?.[1] : undefined;
  const line = needs === undefined ? said.trimEnd() : said.slice(0, dash).trimEnd();
  return line === '' || BROKEN.test(line) ? null : { task: { line, mode: asMode(head[1] ?? 'implement'), depends_on: dependsOn(needs ?? '') }, mark };
};

const NO_TASKS = 'the plan has no tasks left in it';
const readOf = (text: string): readonly Read[] =>
  text
    .split('\n')
    .map(taskOf)
    .filter((t): t is Read => t !== null);

/** The document back as a plan. A file with no task lines left is not an empty plan — it is a refusal. */
export const planFrom = (text: string): Result<Plan, string> => {
  const tasks = readOf(text).map((r) => r.task);
  return tasks.length === 0 ? err(NO_TASKS) : ok({ tasks });
};

/** **What the file cannot hold, kept** (S200): each task the saved file still has takes back the shown task's carries,
 *  rules, files and worker — its mode and its needs are the file's. Read back alone, an approval through the card would
 *  file every task without the goal's words it was planned to carry. The shown task is the one the line's mark names
 *  (an edit through `^G`, even a typo, keeps it), else the one with the very same line, each taken once. Shared words
 *  never make two tasks one (#666 re-check: `fix logout validation`, typed where `fix login validation` was deleted,
 *  took the login task's findings and files): a line with neither is the owner's own new task and carries nothing. */
export const rejoined = (shown: Plan, text: string): Result<Plan, string> => {
  const read = readOf(text);
  if (read.length === 0) return err(NO_TASKS);
  const left = new Set(shown.tasks);
  const take = (s: Planned | undefined): Planned | undefined => (s !== undefined && left.delete(s) ? s : undefined);
  const marked = read.map((r) => take(r.mark === null ? undefined : shown.tasks[r.mark]));
  const from = read.map(({ task }, i) => marked[i] ?? take(shown.tasks.find((s) => left.has(s) && s.line === task.line)));
  // Each shown task's index, to the place in the file of the line it came back as: the edited file's needs count by it.
  const at = new Map(from.flatMap((s, i) => (s === undefined ? [] : [[shown.tasks.indexOf(s), i] as const])));
  const renumbered = (on: readonly number[]): number[] => on.flatMap((d) => at.get(d) ?? []);
  return ok({
    ...shown,
    tasks: read.map(({ task }, i) => {
      const was = from[i];
      // What takeTurns ordered rides along too (S264): a wait the edited file still keeps on that same task is still a
      // shared file's — renumbered first, so a deleted or moved line never makes another task's wait a shared one.
      return was === undefined ? task : sharesKept({ ...task, carries: was.carries, rules: was.rules, files: was.files, adapter: was.adapter, shares: was.shares, shares_on: renumbered(was.shares_on ?? []) });
    }),
  });
};

export const writePlan = async (goalId: string, line: string, plan: Plan): Promise<Result<string, string>> => {
  const path = planPath(goalId, line);
  const written = await tryCatch(async () => {
    await mkdir(paths.plans, { recursive: true });
    await writeOwnerOnly(path, planText(line, plan));
    return path;
  });
  return written.ok ? ok(written.value) : err(written.error.message);
};

/** The file as it is now, each task in it given back what the shown plan's task it came from carried. */
export const readPlan = async (goalId: string, line: string, shown: Plan): Promise<Result<Plan, string>> => {
  const text = await tryCatch(() => readFile(planPath(goalId, line), 'utf8'));
  return text.ok ? rejoined(shown, text.value) : err(text.error.message);
};
