// Resolve the owner's words on the host; workers receive copies under their goal's files grant.
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { cp, glob, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { inside, removeTree } from '../core/files.js';
import type { Plan } from '../core/goal.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { goalFilesOf } from '../workers/scratch.js';
import type { GoalsOptions } from './goals.js';

type Span = { readonly text: string; readonly start: number; readonly end: number };
type ExternalGoalReference = Span & { readonly matches: readonly string[] };
type MissingGoalReference = Span & { readonly resolved: string };
type UnreadableGoalReference = MissingGoalReference & { readonly reason: string };
type ExternalGoalReferences = {
  readonly found: readonly ExternalGoalReference[];
  readonly missing: readonly MissingGoalReference[];
  readonly unreadable?: readonly UnreadableGoalReference[];
};
/** `local: false` reads words typed where no project is yet (home, a disk): nothing under `repo` is the project's, so
 *  a file there is an input like any other (`project-files.ts`). */
export type ExternalGoalOptions = { readonly repo: string; readonly home: string; readonly local?: boolean };
export type StagedGoalReferences = {
  readonly found: readonly (ExternalGoalReference & { readonly stored: readonly string[] })[];
  readonly missing: readonly MissingGoalReference[];
};

const PRIVATE = 0o700;
export const MAX_BYTES = 67_108_864; // 64 MiB shared by all inputs in one staging call; an undo snapshot's cap too (`snapshot.ts`).
export const MAX_ENTRIES = 1024;
const pathSchema = z.string().refine((path) => isAbsolute(path) && !path.includes('\0'), 'Expected an absolute filesystem path');
const optionsSchema = z.object({ repo: pathSchema, home: pathSchema });
const wordsSchema = z.string().refine((words) => !words.includes('\0'), 'Work input contains a null byte');
// An apostrophe inside a word (don't, it's) never opens or closes a quoted span.
const TOKENS = /"[^"\n]*"|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])|`[^`\n]*`|[^\s"'`]+/gu;
const QUOTE = /^["'`]/u;
const MAGIC = /[*?[\]{}]/u;
const SCHEME = /^[a-z][\w+.-]*:/iu;
const WRAPPERS = new Map([[')', '('], [']', '['], ['}', '{']]);

/** Trim prose punctuation, retaining balanced glob brackets and parentheses within filenames. A drop's `@` mention
 *  (`ui/drop.ts`) names its path after the `@`. */
const bareReference = (token: string): string => {
  let start = 0, end = token.length;
  while (start < end && /[([{<@]/u.test(token[start] ?? '')) start += 1;
  while (end > start) {
    const last = token[end - 1] ?? '';
    const opener = WRAPPERS.get(last);
    const surplus = opener !== undefined && !token.slice(start, end - 1).includes(opener);
    if (!/[.,;:>]/u.test(last) && !surplus) break;
    end -= 1;
  }
  return token.slice(start, end);
};

const spansIn = (words: string): readonly Span[] => [...words.matchAll(TOKENS)]
  .map(([token]) => QUOTE.test(token) ? token.slice(1, -1) : bareReference(token))
  .filter((text) => (text === '~' || text.includes('/')) && !SCHEME.test(text) && !text.startsWith('//'))
  .map((text) => {
    // A reference's span identifies its first appearance, including a prefix of an earlier filename.
    const start = words.indexOf(text);
    return { text, start, end: start + text.length };
  });

/** Missing names are data; permission errors and other filesystem failures still reject the call. */
const probe = async (path: string): Promise<Stats | null> => {
  const result = await tryCatch(() => stat(path));
  if (result.ok) return result.value;
  const error = result.error;
  if ('code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
  throw error;
};

const usable = (path: string, info: Stats): void => {
  if (!info.isFile() && !info.isDirectory()) throw new Error(`Work input is not a file or folder: ${path}`);
};

const matchesOf = async (path: string, repo: string): Promise<readonly string[]> => {
  const exact = await probe(path);
  if (exact !== null) {
    usable(path, exact);
    return [path];
  }
  if (!MAGIC.test(path)) return [];
  // Check the literal prefix explicitly: glob implementations can treat an unreadable directory as empty.
  const parts = path.split('/');
  const prefix = parts.slice(0, parts.findIndex((part) => MAGIC.test(part))).join('/') || '/';
  const parent = await probe(prefix);
  if (!parent?.isDirectory()) return [];
  await readdir(prefix);
  const matches = new Set<string>();
  for await (const match of glob(path, { cwd: repo })) {
    if (matches.size >= MAX_ENTRIES) throw new Error(`Work inputs exceed ${String(MAX_ENTRIES)} entries`);
    matches.add(match);
  }
  return [...matches].sort();
};

const resolvedReference = (text: string, options: ExternalGoalOptions): string =>
  text === '~' || text.startsWith('~/')
    ? resolve(options.home, text.slice(1).replace(/^\//u, ''))
    : resolve(options.repo, text);

/** A slash word such as `/merge` or `/api/users` is prose unless its top-level folder exists on this host. */
const anchored = async (path: string): Promise<boolean> => {
  const top = path.split('/')[1] ?? '';
  return top !== '' && (await probe(`/${top}`)) !== null;
};

/** Both spellings of each folder, so an alias cannot slip past a comparison. */
const spellings = async (folders: readonly string[]): Promise<readonly string[]> => {
  const canonical = await Promise.all(folders.map((root) => tryCatch(() => realpath(root))));
  return [...new Set([...folders, ...canonical.flatMap((root) => root.ok ? [root.value] : [])])];
};
/** Where inputs are never read from, and the one folder inside those that holds the person's own: Briefy's `drops`, a
 *  phone's pictures and a screenshot kept at the drop (`sent-pictures.ts`, `ui/drop.ts`), copied as any input is. */
type Shut = { readonly roots: readonly string[]; readonly open: readonly string[] };
const DROPS = 'drops';

/** Protect locations, never basenames: an owner's git notes are still inputs. Keep both spellings of every
 *  root so aliases of home, a relocated store, and PATH folders cannot escape the copy filter. */
const protectedRootsOf = async (home: string): Promise<Shut> => ({
  roots: await spellings(['/bin', '/sbin', '/usr', '/System', '/Library', '/Applications', '/opt/homebrew',
    paths.home, join(home, '.briefy'), ...(process.env['PATH'] ?? '').split(delimiter).filter(isAbsolute)]),
  open: await spellings([join(paths.home, DROPS), join(home, '.briefy', DROPS)]),
});
const protectedPath = (path: string, shut: Shut): boolean => shut.roots.some((root) => inside(root, path).ok) && !shut.open.some((open) => inside(open, path).ok);
type Roots = ExternalGoalOptions & { readonly protected: Shut };

/** Repo-local paths and folders enclosing the repo or home are prose, never goal inputs. */
const prosePath = (path: string, roots: Roots): boolean =>
  (roots.local !== false && inside(roots.repo, path).ok) || inside(path, roots.repo).ok || inside(path, roots.home).ok || protectedPath(path, roots.protected);

const outsideMatches = async (candidates: readonly string[], roots: Roots): Promise<readonly string[]> => {
  const matches: string[] = [];
  for (const path of candidates) {
    const canonical = await realpath(path);
    if (prosePath(canonical, roots)) continue;
    usable(path, await stat(path));
    matches.push(path);
  }
  return matches;
};

const inspectReferences = async (words: string, options: ExternalGoalOptions, protectedRoots: Shut): Promise<ExternalGoalReferences> => {
  wordsSchema.parse(words);
  const { repo, home } = optionsSchema.parse(options);
  const root = await realpath(repo);
  if (!(await stat(root)).isDirectory()) throw new Error(`Work repository is not a folder: ${repo}`);
  const local = options.local !== false;
  const roots = { repo: root, home: await realpath(home), protected: protectedRoots, local };
  const found: ExternalGoalReference[] = [], missing: MissingGoalReference[] = [], unreadable: UnreadableGoalReference[] = [];
  const seen = new Set<string>();
  for (const span of spansIn(words)) {
    const resolved = resolvedReference(span.text, { repo, home });
    if (seen.has(resolved) || prosePath(resolved, { repo, home, protected: protectedRoots, local }) || prosePath(resolved, roots)) continue;
    seen.add(resolved);
    const inspected = await tryCatch(async () => {
      const candidates = await matchesOf(resolved, repo);
      if (candidates.length === 0) {
        if (await anchored(resolved)) missing.push({ ...span, resolved });
        return;
      }
      const matches = await outsideMatches(candidates, roots);
      if (matches.length > 0) found.push({ ...span, matches });
    });
    if (!inspected.ok) unreadable.push({ ...span, resolved, reason: inspected.error.message });
  }
  return { found, missing, ...(unreadable.length === 0 ? {} : { unreadable }) };
};

/** Where a source's copy goes in the goal's folder: separate destinations keep equal basenames from different originals
 *  from overwriting one another. */
const storedAt = (goalFiles: string, source: string): string => join(goalFiles, 'external', createHash('sha256').update(source).digest('hex'), basename(source));

type InputWarning = (source: string, reason: string) => void;
/** A goal-scoped receipt survives replanning and restarts; the same fact reaches the goal's event and chat once. */
const reportUnreadable = async (goalFiles: string, source: string, reason: string, report?: InputWarning): Promise<void> => {
  const receipt = join(goalFiles, 'input-warnings', createHash('sha256').update(source).digest('hex'));
  const message = `Could not stage work input ${source}: ${reason}; left as written`;
  await mkdir(dirname(receipt), { recursive: true, mode: PRIVATE });
  const written = await tryCatch(() => writeFile(receipt, `${message}\n`, { flag: 'wx', mode: 0o600 }));
  if (written.ok) { report?.(source, reason); log(message); }
  else if (!('code' in written.error) || written.error.code !== 'EEXIST') throw written.error;
};

const restoreMissing = async (
  references: readonly MissingGoalReference[], goalFiles: string, report: (source: string, reason: string) => Promise<void>,
): Promise<StagedGoalReferences> => {
  const found: StagedGoalReferences['found'][number][] = [], missing: MissingGoalReference[] = [];
  for (const gone of references) {
    const copy = storedAt(goalFiles, gone.resolved);
    const saved = await tryCatch(() => probe(copy));
    if (!saved.ok) await report(gone.resolved, saved.error.message);
    else if (saved.value === null) missing.push(gone);
    else found.push({ text: gone.text, start: gone.start, end: gone.end, matches: [gone.resolved], stored: [copy] });
  }
  return { found, missing };
};

/** Words with every outside input the goal names spelled as its copy in the goal folder. */
export type GoalInputs = (words: string) => string;

/** Each spelling of a reference becomes its copies, longest first so a folder cannot consume a filename's prefix. A copy
 *  already named is matched as itself and kept, so words rewritten once (a saved or edited plan) come back unchanged.
 *  `spell` is how a copy is written: a goal's quoted whole, a project's by its place in the project (`project-files.ts`). */
export const spelledAs = (found: readonly { readonly text: string; readonly stored: readonly string[] }[], spell: (path: string) => string): GoalInputs => {
  if (found.length === 0) return (words) => words;
  const spelled = new Map<string, string>();
  for (const ref of found) {
    const copies = ref.stored.map(spell);
    for (const copy of copies) spelled.set(copy, copy);
    for (const quote of ['', '"', "'", '`']) spelled.set(`${quote}${ref.text}${quote}`, copies.join(' '));
  }
  const keys = [...spelled.keys()].sort((a, b) => b.length - a.length).map((key) => key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
  const occurrence = new RegExp(keys.join('|'), 'gu');
  return (words) => words.replace(occurrence, (match) => spelled.get(match) ?? match);
};
const withGoalInputs = (found: StagedGoalReferences['found']): GoalInputs => spelledAs(found, (path) => JSON.stringify(path));

/** The outside files and folders words name — goal inputs' own reading, the same protected places — for a project's
 *  copy-in (`project-files.ts`), which copies them into the project rather than into a goal's folder. */
export const outsideReferences = async (words: string, options: ExternalGoalOptions): Promise<ExternalGoalReferences> =>
  inspectReferences(words, options, await protectedRootsOf(options.home));

/** Whose words these are now: `asked`, the person's own (a goal filed, feedback on its plan) — an outside path that is
 *  not there, and was never copied, is said back and nothing is planned (g176's picture folder); `again`, words filed
 *  before (a plan approved or restored, its remaining work) — such a path stays as written and planning goes on. g217
 *  quoted a probe's temp folder as evidence, filed before inputs were copied; the folder went, and its remaining work
 *  waited on a person (2026-10-29). */
type Asked = 'asked' | 'again';

/** Copies inputs before any planner or task reads them. Missing new inputs stop planning; unreadable ones are
 *  reported on the goal once, with the words kept so planning can continue. */
export const goalInputs = async (o: Pick<GoalsOptions, 'repo' | 'bus'>, goalId: string, words: readonly string[], asked: Asked = 'asked'): Promise<Result<GoalInputs, string>> => {
  const { repo, bus } = o;
  // A runner without a repository has no filesystem context in which to resolve goal words.
  if (repo === '') return ok(withGoalInputs([]));
  const copied = await tryCatch(() => stageExternalGoalReferences(words.join('\n'), {
    repo, home: homedir(), goalFiles: goalFilesOf(goalId),
    onUnreadable: (source, reason) => { bus.emit({ type: 'goal.input-warning', goalId, source, reason }); },
  }));
  if (!copied.ok) return err(`Could not prepare work inputs: ${copied.error.message}`);
  const missing = copied.value.missing.map((ref) => ref.text).join(', ');
  if (missing !== '' && asked === 'asked') return err(`External work inputs not found: ${missing}`);
  if (missing !== '') log(`External work inputs not found and never copied, left as written: ${missing}`);
  return ok(withGoalInputs(copied.value.found));
};

/** Every brief of the plan names the copies: its lines, carried requirements and rules. */
export const planWithInputs = (plan: Plan, inputs: GoalInputs): Plan => ({
  ...plan,
  tasks: plan.tasks.map((task) => ({
    ...task,
    line: inputs(task.line),
    ...(task.carries === undefined ? {} : { carries: task.carries.map(inputs) }),
    ...(task.rules === undefined ? {} : { rules: task.rules.map(inputs) }),
  })),
});

/** Each source has one destination, `stored[i]` for `matches[i]`, which a repeat call (a goal planned again after a
 *  restart) replaces. **An input gone since it was copied is read from that copy** (the owner, 2026-10-29): a path the
 *  goal named and its folder holds a copy of is found as that copy, so a temp folder swept after filing stops nothing. */
export const stageExternalGoalReferences = async (
  words: string,
  options: ExternalGoalOptions & { readonly goalFiles: string; readonly onUnreadable?: InputWarning },
): Promise<StagedGoalReferences> => {
  const goalFiles = pathSchema.parse(options.goalFiles);
  const protectedRoots = await protectedRootsOf(options.home);
  const inspected = await inspectReferences(words, options, protectedRoots);
  const report = (source: string, reason: string): Promise<void> => reportUnreadable(goalFiles, source, reason, options.onUnreadable);
  const restored = await restoreMissing(inspected.missing, goalFiles, report);
  const found = [...restored.found], missing = restored.missing;
  for (const ref of inspected.unreadable ?? []) await report(ref.resolved, ref.reason);
  const budget = { bytes: 0, entries: 0 };
  for (const reference of inspected.found) {
    const stored: string[] = [], matches: string[] = [];
    for (const source of reference.matches) {
      if (inside(goalFiles, source).ok || inside(source, goalFiles).ok) continue;
      const destination = storedAt(goalFiles, source);
      // Copying onto an earlier copy merges into it: a child since removed from the original would stay.
      await removeTree(dirname(destination));
      await mkdir(dirname(destination), { recursive: true, mode: PRIVATE });
      // A copied symlink would still point at an original outside a worker's grant.
      const copied = await tryCatch(() => cp(source, destination, {
        recursive: true, dereference: true,
        filter: async (path) => {
          if (protectedPath(path, protectedRoots) || protectedPath(await realpath(path), protectedRoots)) return false;
          const info = await stat(path);
          usable(path, info);
          const bytes = info.isFile() ? info.size : 0;
          if (budget.entries >= MAX_ENTRIES || budget.bytes + bytes > MAX_BYTES) throw new Error(`Work inputs exceed ${String(MAX_ENTRIES)} entries or ${String(MAX_BYTES)} bytes`);
          budget.entries += 1;
          budget.bytes += bytes;
          return true;
        },
      }));
      if (copied.ok) { stored.push(destination); matches.push(source); }
      else {
        await removeTree(dirname(destination));
        await report(source, copied.error.message);
      }
    }
    if (stored.length > 0) found.push({ ...reference, matches, stored });
  }
  return { found, missing };
};
