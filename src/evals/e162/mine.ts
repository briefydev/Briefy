// Mines E162's history bank (`history.ts`) from this repo's own commits. A commit is a candidate when it changes
// source and its tests together, and at a size one task can hold; it becomes a task only when its own tests fail on
// the tree before it and pass at it, twice (a test that passes either way measures nothing; one that flips is noise).
// Real minutes, no model: on demand.
//   bun src/evals/e162/mine.ts [--since 2026-09-01] [--max 120] [--jobs 4]
//   bun src/evals/e162/mine.ts --lines   (the kept tasks' lines written again, nothing re-checked)
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadedRunOf } from '../../core/check-words.js';
import { cloneHistory, extract, git, HISTORY_SET, OUTSIDE_SET, historyTasks, install, isOutside, SOURCE, testsPass, validateHistoryRepository, type HistorySource, type HistoryTask } from './history.js';
import { runHistoryCommand, type HistoryCheck } from './history-setup.js';

/** One task's size (SWE-bench's middle): enough change to need understanding, little enough to fit one task. */
const SIZE = { minLines: 15, maxLines: 200, maxFiles: 4, maxTests: 3 } as const;
const isTest = (path: string): boolean => /\.(test|spec)\.ts$/u.test(path);
const isSource = (path: string): boolean => /(^|\/)src\/.*\.ts$/u.test(path);
const DEPS = /(^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/u;
/** What a commit message carries that is bookkeeping, not the ask. */
const SHORT = 8;
const BOOKKEEPING = 'UNLOCK:';
/** Room for a refusal said whole (`HEAD_REFUSAL`, 341 characters: at 240 its `git merge <ref>` was cut, and a hidden
 *  test reads it); a signature is far shorter. */
const DECLARED_CHARS = 600;
const TYPE = 'type ';

/** SWE-bench Pro's "requirements" (2509.16941): what a task's hidden tests check that neither its message, its
 *  interface nor the tree before it says — the behaviour, never the code. Written by hand from the tests, for the
 *  tasks no arm ever passed: on 10-15 h-375b6056 was 0 of 11 and h-fef8dfe7 0 of 12, the plain CLI's runs too, and
 *  every sample failed a case the line never gives (the owner's rule first; the loser's words). */
const REQUIREMENTS: Readonly<Record<string, readonly string[]>> = {
  'h-375b6056': [
    'The rules `keepingHead` wraps (the `forbid` it is given) answer first; only a call they allow is read for a move of HEAD.',
    'Only a shell call is read: the tool `Bash` or `command`, with `command` a string. Any other tool is left alone.',
    'A `cd` moves where the rest of the line runs: a path is looked up from there, and git run after a `cd` out of this checkout is another repository\'s. A `cd` the line cannot settle (to a variable or a substitution) leaves the rest of the line alone.',
  ],
  'h-fef8dfe7': [
    '`Cross` (in race.ts) is `(done: readonly TaskRow[]) => Promise<ReadonlyMap<string, number>>`: `createRaces` hands it the finished attempts\' rows as they are and reads back task id → rivals\' tests passed.',
    'With fewer than two finished attempts, `crossPassed` runs nothing and returns an empty map.',
    'Each finished attempt\'s reason opens with `passed <n> of <m> rivals\' tests · ` before its must-fix count, `<m>` being the other finished attempts; with no count (no `cross`, or an empty map) the reason is as before.',
  ],
};

type Candidate = { readonly sha: string; readonly src: readonly string[]; readonly tests: readonly string[] };
const historyLog = (source?: HistorySource, since?: string): string =>
  git(['log', '--no-merges', ...(since === undefined ? [] : [`--since=${since}`]), '--format=@%H', '--numstat', isOutside(source) ? 'HEAD' : 'origin/dev'], source?.repo);

const candidates = (source?: HistorySource, since?: string): Candidate[] => {
  const out: Candidate[] = [];
  const log = historyLog(source, since);
  for (const block of log.split('@').slice(1)) {
    const [sha = '', ...rows] = block.trim().split('\n');
    const files = rows.filter(Boolean).map((r) => r.split('\t')).map(([a = '0', d = '0', path = '']) => ({ lines: Number(a) + Number(d), path }));
    const src = files.filter((f) => isSource(f.path) && !isTest(f.path));
    const tests = files.filter((f) => isTest(f.path)).map((f) => f.path);
    const lines = src.reduce((t, f) => t + f.lines, 0);
    if (files.some((f) => DEPS.test(f.path)) || tests.length === 0 || tests.length > SIZE.maxTests) continue;
    if (src.length === 0 || src.length > SIZE.maxFiles || lines < SIZE.minLines || lines > SIZE.maxLines) continue;
    out.push({ sha, src: src.map((f) => f.path), tests });
  }
  return out;
};

/** Where a declaration's signature has been said: its arrow, its body, or its end. */
const SIGNED = /=>|\{|;\s*$/u;
const ARROW = '=>';

/** A name's declaration at the commit, up to its arrow, body or end: the signature SWE-bench Pro's "interface" gives.
 *  A name alone was not enough — a worker given `unblockable` wrote it over other arguments than the hidden test
 *  passes, and one given `judgeRace` returned no reason where the test reads one (the first history run, 2026-10-01).
 *  The first line alone was not either: `keepingHead =` broke before its arguments, and the 10-15 L3 run built it
 *  over others (30 of 39 hidden tests red). */
const declared = (sha: string, path: string, name: string, repo?: string): string => {
  const head = new RegExp(`^export (?:async )?(?:const|let|function|class|type|interface|enum) ${name}\\b`, 'u');
  const lines = git(['show', `${sha}:${path}`], repo).split('\n');
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return `\`${name}\``;
  let said = (lines[at] ?? '').trim();
  for (let i = at + 1; i < lines.length && !SIGNED.test(said) && said.length < DECLARED_CHARS; i += 1) said = `${said} ${(lines[i] ?? '').trim()}`;
  // The signature, never the body: through the arrow (its last, past arrows in the argument types), or before `{`.
  const arrow = said.lastIndexOf(ARROW);
  const signature = arrow >= 0 ? said.slice(0, arrow + ARROW.length) : said.replace(/\s*\{$/u, '');
  return `\`${signature.slice(0, DECLARED_CHARS)}\``;
};

/** What the hidden tests import from the files the commit touched, declared as the commit declares it: what the
 *  line must give the worker. */
const interfaceOf = (c: Candidate, repo?: string): string[] => {
  const said = new Set<string>();
  for (const t of c.tests) {
    for (const m of git(['show', `${c.sha}:${t}`], repo).matchAll(/import\s*(?:type\s*)?\{([^}]+)\}\s*from\s*'(\.[^']+)'/gu)) {
      const path = normalize(join(dirname(t), m[2] ?? '')).replace(/\.js$/u, '.ts');
      if (!c.src.includes(path)) continue;
      const names = (m[1] ?? '').split(',').map((n) => n.trim()).map((n) => (n.startsWith(TYPE) ? n.slice(TYPE.length).trim() : n)).filter((n) => n !== '');
      for (const n of names) said.add(`${path}: ${declared(c.sha, path, n, repo)}`);
    }
  }
  return [...said];
};

const lineOf = (c: Candidate, names: readonly string[], source?: HistorySource): string => {
  const original = git(['show', '-s', '--format=%B', c.sha], source?.repo).trim();
  if (source?.repository !== undefined) return original;
  const message = original.split('\n').filter((l) => !l.startsWith(BOOKKEEPING)).join('\n').trim();
  const asked = REQUIREMENTS[`h-${c.sha.slice(0, SHORT)}`] ?? [];
  const requirements = asked.length === 0 ? '' : `\n\nRequirements:\n${asked.map((r) => `- ${r}`).join('\n')}`;
  return `${message}\n\nThe change is checked by tests that use:\n${names.map((n) => `- ${n}`).join('\n')}${requirements}`;
};

const measure = async (dir: string, c: Candidate, source?: HistorySource): Promise<HistoryCheck> => {
  let result: HistoryCheck | undefined;
  await testsPass(dir, c.sha, c.tests, {
    source,
    check: async (at, command) => {
      result = await runHistoryCommand(at, command);
      return result.ok;
    },
  });
  if (result === undefined) throw new Error('missing measured oracle run');
  return result;
};
const failsAtAssertion = (check: HistoryCheck): boolean => !check.ok && (loadedRunOf(check.evidence)?.failed ?? 0) > 0;
const passesTests = (check: HistoryCheck): boolean => {
  const count = loadedRunOf(check.evidence);
  return check.ok && count !== null && count.passed > 0 && count.failed === 0;
};

/** Fails before, passes at, passes at again. Setup errors never count as a failing outside oracle. */
const holds = async (c: Candidate, source?: HistorySource): Promise<NonNullable<HistoryTask['validation']>> => {
  const before = await mkdtemp(join(tmpdir(), 'mine-'));
  const at = await mkdtemp(join(tmpdir(), 'mine-'));
  try {
    const repo = source?.repo;
    const outside = isOutside(source);
    extract(`${c.sha}^`, before, repo);
    extract(c.sha, at, repo);
    await Promise.all([install(before, outside), install(at, outside)]);
    const first = await measure(before, c, source);
    if (first.ok) throw new Error('oracle passes before');
    if (outside && !failsAtAssertion(first)) throw new Error(`before oracle did not reach a failing assertion: ${first.evidence}`);
    const second = await measure(at, c, source);
    const third = await measure(at, c, source);
    for (const checked of [second, third]) {
      if (!checked.ok || outside && !passesTests(checked)) throw new Error(`oracle fails at commit or ran no tests: ${checked.evidence}`);
    }
    return { before: first, at: [second, third] };
  } finally {
    await Promise.all([rm(before, { recursive: true, force: true }), rm(at, { recursive: true, force: true })]);
  }
};

export const OUTSIDE_REPOSITORIES = [
  'https://github.com/colinhacks/zod',
  'https://github.com/honojs/hono',
  'https://github.com/fabian-hiller/valibot',
] as const;
const OUTSIDE_MAX = 40;
const HISTORY_MAX = 120;
const CLI_ARGS = 2;
type MineOptions = { readonly max: number; readonly jobs: number; readonly since?: string; readonly set: string; readonly report?: (line: string) => void };
const validateCounts = (max: number, jobs: number): void => {
  if (!Number.isInteger(max) || max < 1 || !Number.isInteger(jobs) || jobs < 1) throw new Error('max and jobs must be positive integers');
};
/** Use the repository's content rule, rather than maintaining a different bank-only exclusion list. */
const outsideContentAllowed = (text: string): void => {
  const pattern = /grep -qiE '([^']+)'/u.exec(readFileSync(join(SOURCE, '.githooks/pre-commit'), 'utf8'))?.[1];
  if (pattern === undefined) throw new Error('outside bank needs the R18 staged-content rule');
  if (new RegExp(pattern, 'iu').test(text)) throw new Error('R18 content restriction in original outside record');
};
const taskOf = async (c: Candidate, source?: HistorySource): Promise<HistoryTask> => {
  const outside = isOutside(source);
  const names = outside ? [] : interfaceOf(c, source?.repo);
  if (!outside && names.length === 0) throw new Error('no changed interface imported');
  const input = lineOf(c, names, source);
  if (outside) outsideContentAllowed(input);
  const validation = await holds(c, source);
  const task = {
    id: `${outside ? 'o' : 'h'}-${c.sha.slice(0, SHORT)}`, input, sha: c.sha, tests: [...c.tests],
    ...(outside ? { repository: source.repository, validation } : {}),
  };
  if (outside) outsideContentAllowed(JSON.stringify(task));
  return task;
};

const validateBatch = async (batch: readonly Candidate[], source: HistorySource | undefined, record: (c: Candidate, result: PromiseSettledResult<HistoryTask>) => void): Promise<void> => {
  const results = await Promise.allSettled(batch.map((c) => taskOf(c, source)));
  for (const [index, c] of batch.entries()) {
    const result = results[index];
    if (result === undefined) throw new Error('missing candidate result');
    record(c, result);
  }
};

/** The existing candidate/validation pipeline, with explicit source context instead of a process-global override. */
export const mineRepository = async (source: HistorySource | undefined, options: MineOptions): Promise<HistoryTask[]> => {
  validateCounts(options.max, options.jobs);
  const all = candidates(source, options.since);
  const outside = isOutside(source);
  const picked = outside ? all : all.slice(0, options.max);
  const report = options.report ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const repository = source?.repository ?? SOURCE;
  report(`${String(all.length)} candidates in ${repository}`);
  const kept: HistoryTask[] = [];
  const drops = new Map<string, number>();
  let next = 0;
  const record = (c: Candidate, result: PromiseSettledResult<HistoryTask>): void => {
    if (result.status === 'fulfilled') {
      const task = result.value;
      kept.push(task);
      appendFileSync(options.set, `${JSON.stringify(task)}\n`);
      report(`${task.sha} kept before=false at=true,true`);
    } else {
      const error: unknown = result.reason;
      const reason = error instanceof Error ? error.message : String(error);
      const category = reason.split('\n')[0] ?? reason;
      drops.set(category, (drops.get(category) ?? 0) + 1);
      report(`${c.sha} dropped: ${reason}`);
    }
  };
  while (next < picked.length && kept.length < options.max) {
    const batch = picked.slice(next, next + Math.min(options.jobs, options.max - kept.length));
    next += batch.length;
    await validateBatch(batch, source, record);
  }
  report(`${repository}: ${String(kept.length)} kept; ${next >= picked.length ? 'candidates exhausted' : 'limit reached'}; drops=${JSON.stringify(Object.fromEntries(drops))}`);
  if (kept.length === 0) report('No validated tasks; see drop reasons above.');
  return kept;
};

const rewriteLines = async (since: string): Promise<void> => {
  const all = candidates(undefined, since);
  const kept = await historyTasks();
  const again = all.filter((c) => kept.has(`h-${c.sha.slice(0, SHORT)}`)).map((c) => ({ ...kept.get(`h-${c.sha.slice(0, SHORT)}`), input: lineOf(c, interfaceOf(c)) }));
  writeFileSync(HISTORY_SET, again.map((t) => `${JSON.stringify(t)}\n`).join(''));
  process.stdout.write(`${String(again.length)} of ${String(kept.size)} lines written again → ${HISTORY_SET}\n`);
};

const mineOutside = async (repositories: readonly string[], options: MineOptions): Promise<void> => {
  let total = 0;
  for (const repository of repositories) {
    const limit = Math.min(options.max, OUTSIDE_MAX) - total;
    if (limit <= 0) break;
    let repo: string | undefined;
    try {
      repo = await cloneHistory(repository);
      total += (await mineRepository({ repo, repository }, { ...options, max: limit })).length;
    } catch (error) {
      process.stderr.write(`${repository}: blocked: ${String(error)}\n`);
    } finally {
      if (repo !== undefined) await rm(repo, { recursive: true, force: true });
    }
  }
  process.stdout.write(`${String(total)} validated outside tasks → ${options.set}\n`);
};

export const mine = async (args: string[]): Promise<void> => {
  const { values } = parseArgs({ args, options: {
    since: { type: 'string' }, max: { type: 'string' }, jobs: { type: 'string', default: '4' },
    lines: { type: 'boolean', default: false }, outside: { type: 'boolean', default: false }, repo: { type: 'string' },
  } });
  const defaults = values.outside ? { max: OUTSIDE_MAX, since: undefined, set: OUTSIDE_SET } : { max: HISTORY_MAX, since: '2026-09-01', set: HISTORY_SET };
  const max = Number(values.max ?? defaults.max);
  const jobs = Number(values.jobs);
  validateCounts(max, jobs);
  validateMode(values);
  if (values.repo !== undefined) validateHistoryRepository(values.repo);
  if (values.lines) return rewriteLines(values.since ?? '2026-09-01');
  const set = defaults.set;
  writeFileSync(set, '');
  const options = { max, jobs, set, ...(values.since === undefined ? {} : { since: values.since }) };
  if (values.outside) return mineOutside(values.repo === undefined ? OUTSIDE_REPOSITORIES : [values.repo], options);
  await mineRepository(undefined, { ...options, since: values.since ?? '2026-09-01' });
};
const validateMode = (values: { readonly lines: boolean; readonly outside: boolean; readonly repo?: string }): void => {
  if (values.lines && values.outside || values.repo !== undefined && !values.outside) throw new Error('--lines is history-only; --repo requires --outside');
};

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await mine(process.argv.slice(CLI_ARGS)).catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  });
}
