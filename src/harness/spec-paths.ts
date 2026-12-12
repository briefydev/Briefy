// **A spec names existing paths or paths the brief names** (T68 row 2). The expansion is a model's reading of the line, and on the
// developer drive (2026-09-21) #3's spec said `Out of scope: src/slugify.js · test/slug.test.js` in a repo with no
// `src/slugify.js` — a worker told to keep out of a file nobody has, and a reviewer reading scope against it.
// Every path in `files`, `follow` and `out_of_scope` is checked against the repo at the task's base: one that is
// not there is dropped, and the spec's own `Dropped:` line says so, so the worker, the tester and the reviewer
// read the same account of it. A `files` path named by the brief or its cited base files is kept, without guessing
// from a create verb. Quoted logs count as names too; explicit Constraints still forbid edits.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { matchesGlob, posix } from 'node:path';
import { tryCatch } from '../core/result.js';
import { parseBriefLine } from '../core/intent.js';
import { WORKER_RULE } from '../core/goal.js';
import { splitSpec, type Spec } from './spec.js';
import { treeAt } from '../workers/daemon-git.js';

export const FILE_SCOPE_RULE = 'File:line citations in prose or findings are evidence, not an allowed-file list. Explicit owner Scope lines and Constraints govern edits; otherwise use the files needed for the requested change. Files lists are implementation plans, not exclusive limits.';

const run = promisify(execFile);
/** A big repo's file list is megabytes; the default buffer would fail the read, and a failed read drops nothing. */
const LIST_BYTES = 67_108_864;

/** Every file and folder in the repo at `ref`, or null where git cannot say — an empty repo, a folder with no
 *  git — and then nothing is dropped: a spec is never emptied because the list could not be read. */
export const pathsAt = async (cwd: string, ref: string): Promise<ReadonlySet<string> | null> => {
  const listed = await tryCatch(() => run('git', ['-C', cwd, 'ls-tree', '-r', '--name-only', ref === '' ? 'HEAD' : ref], { maxBuffer: LIST_BYTES }));
  if (!listed.ok) return null;
  const known = new Set<string>();
  const files = listed.value.stdout.split('\n');
  for (let from = 0; from < files.length; from += SLICE) {
    for (const file of files.slice(from, from + SLICE)) if (file !== '') withFolders(known, file);
    // The daemon's loop between slices: 1,000,000 files in one pass held it for about a second (2026-11-12).
    if (from + SLICE < files.length) await new Promise<void>((next) => { setImmediate(next); });
  }
  return known;
};
/** How many listed files are taken in before the loop is handed back. */
const SLICE = 20_000;
/** `file`, and each folder above it not yet known, with and without its trailing slash. A folder already known
 *  brought every folder above it with it, so the climb stops there: one step for a file beside a known one. */
const withFolders = (known: Set<string>, file: string): void => {
  known.add(file);
  for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) {
    const folder = file.slice(0, cut);
    if (known.has(folder)) return;
    known.add(folder);
    known.add(`${folder}/`);
  }
};

/** A clause that reads as a path: one word with a slash or an extension in it. `the router` is a clause, not a
 *  path, and is never checked; a glob is a pattern, not a name, and is left as written. */
const PATHLIKE = /^[\w./@-]+$/u;
const isPath = (s: string): boolean => PATHLIKE.test(s) && (s.includes('/') || /\.\w+$/u.test(s)) && !s.includes('*');
type Scope = { readonly known: ReadonlySet<string> | null; readonly line: string; readonly cited?: string };
export const bare = (s: string): string => {
  const text = s.trim().replace(/^\.\//u, '');
  let end = text.length;
  while (end > 0 && /[.,;:!?]/u.test(text[end - 1] ?? '')) end -= 1;
  return text.slice(0, end).replace(/(?<!\/)\/+$/u, '');
};

/** The spec with every path it names checked, and what went said in `dropped`. */
export const realPaths = (spec: Spec, o: Scope): Spec => {
  const known = o.known;
  if (known === null) return spec;
  const missing = (s: string): boolean => isPath(bare(s)) && !known.has(bare(s));
  const said: string[] = [];
  const keep = (label: string, items: readonly string[], spared: (s: string) => boolean): readonly string[] =>
    items.flatMap((s) => {
      const gone = missing(s) && !spared(s);
      if (gone) said.push(`${label} ${bare(s)} — no such path in the repo`);
      return gone ? [] : [bare(s)];
    });
  const allowed = scopeNames(o, spec.files);
  const files = keep('Scope', spec.files, (s) => allowed.has(bare(s)));
  const follow = keep('Follow', spec.follow === '' ? [] : [spec.follow], () => false)[0] ?? '';
  const outOfScope = keep('Out of scope', spec.outOfScope, () => false);
  const same = said.length === 0 && files.every((s, i) => s === spec.files[i]) && follow === spec.follow && outOfScope.every((s, i) => s === spec.outOfScope[i]);
  return same ? spec : { ...spec, files: [...files], outOfScope: [...outOfScope], follow, dropped: [...spec.dropped, ...said] };
};

/** Explicit restrictions include files named as scope; check instructions and rules-file sources impose no scope.
 *  `named` introduces a target directly; `named in` cites the source of the rules.
 *  **A verb's word behind a determiner is a noun, and targets nothing** (the fourth walk, 2026-11-29): "Run only the
 *  tests that cover this change (test/server.test.ts, test/skeleton.test.ts …)" read `change (` as the act, so the two
 *  test files became the only files the task might change, and a fix in src/server.ts that passed every test was
 *  refused twice — "the change touches src/server.ts, which a Constraint forbids: Run only the tests…".
 *  A `Files:` label may introduce an exclusive target list within a Constraint.
 *  Folder restrictions include their descendants; globs use the runtime's path matcher. */
const TARGET = /(?:^\s*(?:files:\s*)?(?:only|limited to|restricted to|allowed files)|(?<!\b(?:this|that|the|a|an|your|its|each|every|any)\s)\b(?:edit|touch|change|modify|fix|create|write|work|avoid|leave|read.only|except))(?:\s+(?:only|the|these|following|production|files?|paths?|code|in|under|within|to|outside|other than))*(?:\s+named)?[\s:(`"'“”]*$/iu;
const LIST_JOIN = /^[\s`"'“”]*(?:,|·|\band\b|\bor\b)[\s`"'“”]*$/iu;
const LIST_TAIL = /^[\s`"'“”]*(?:$|[,·;.!?)]|\b(?:and|or|except)\b)/iu;
const namesIn = (text: string, known: ReadonlySet<string>, o: { readonly citations?: 'targets' } = {}): readonly string[] => {
  let end = 0;
  let targeted = false;
  return [...text.matchAll(/[\w./@*?[\]{}-]+/gu)]
    .filter(([s]) => isPath(bare(s)) || known.has(bare(s)) || s.includes('*'))
    .filter((m) => {
      const between = text.slice(end, m.index);
      const citation = /^:\d+(?::\d+)?(?:-\d+)?/u.exec(text.slice(m.index + m[0].length));
      end = m.index + m[0].length + (citation?.[0].length ?? 0);
      const joined = /^\s+$/u.test(between) || LIST_JOIN.test(between);
      targeted = TARGET.test(between) || (targeted && joined && (citation === null || LIST_TAIL.test(text.slice(end))));
      return o.citations !== 'targets' || targeted;
    })
    .map(([s]) => bare(s));
};
export const inside = (file: string, path: string): boolean => file === path || file.startsWith(`${path}/`) || matchesGlob(file, path);
/** The names a new file may be created under: the owner's lines (never the generated spec below them, which would
 *  grant itself scope) and the base files those lines cite. */
const scopeNames = (o: Scope, files: readonly string[]): ReadonlySet<string> =>
  new Set(namesIn(`${splitSpec(o.line).line}\n${o.cited ?? ''}`, new Set(files.map(bare))));

/** Extend the brief's scope with names in files it directly cites, as they were at the task base.
 *  Reuse the existing lexer and base-tree reader; neither worker edits nor transitive citations grant scope. */
export const scopeAt = async (o: { readonly cwd: string; readonly base: string; readonly line: string }, known: Scope['known']): Promise<Scope> => {
  const files = [...new Set(namesIn(splitSpec(o.line).line, known ?? new Set()))].filter((file) => known?.has(file) === true && !known.has(`${file}/`) && repoFile(file));
  if (files.length === 0) return { known, line: o.line };
  const tree = await treeAt(o.cwd, o.base === '' ? 'HEAD' : o.base);
  const cited = await Promise.all(files.map((file) => tree.read(file)));
  return { known, line: o.line, cited: cited.filter((text) => text !== null).join('\n') };
};
const ONLY = /\b(?:only|limited to|restricted to|allowed files)\b/iu;
const NEVER = /\b(?:do not|don't|never|must not|avoid|read.only|leave\b.*\b(?:alone|unchanged))\b/iu;
const EDIT = /\b(?:edit|touch|change|modify|fix|create|write|files?|paths?|work)\b/iu;
const onlyFiles = (rule: string): boolean => ONLY.test(rule) && (EDIT.test(rule) || /^\s*(?:only|limited to|restricted to|allowed files)\b/iu.test(rule));
const outsideLimit = (clause: string): RegExpExecArray | null => {
  const outside = NEVER.test(clause) || onlyFiles(clause) ? /\b(?:outside|other than)\b/iu.exec(clause) : null;
  return outside !== null && TARGET.test(clause.slice(0, outside.index)) ? outside : null;
};
const CLAUSES = /[.!?](?=\s|$)|;|(?:,|\band\b)\s*(?:but\s+)?(?=only\b|never\b|do not\b|don't\b|must not\b|avoid\b)/iu;
// Quotes carry evidence; apostrophes in contractions and backtick-formatted paths remain meaningful.
const QUOTED = /"(?:\\.|[^"\\])*"|(?<!\w)'(?:\\.|[^'\\]|(?<=\w)'(?=\w))*'(?!\w)|“[^“”]*”|‘[^‘’]*’/gu;
const scopeList = (rule: string): boolean => {
  const items = (rule.split(/\bexcept\b|\(/iu)[0] ?? '').trim().split(/[,·]|\band\b/iu).map((item) => item.trim().replaceAll(/[`"'“”]/gu, ''));
  const prose = items.findIndex((item) => !/^[\w./@*?[\]{}-]+(?::\d+(?::\d+)?)?$/u.test(item));
  return prose < 0 || (prose > 0 && /^(?:evidence|findings?):|^[^\s:]+:\d+(?::\d+)?(?:-\d+)?\s+\S/iu.test(items[prose] ?? ''));
};

/** Only the owner's lines precede the generated spec. Legacy generated Scope lists remain readable as plans.
 *  A bare Scope list restricts files; a qualified one retains its own only/never/except meaning. */
export const scopeRules = (line: string): readonly string[] =>
  splitSpec(line).line.split('\n').flatMap((raw) => {
    const value = /^Scope:(.*)$/iu.exec(raw.trim())?.[1]?.trim();
    if (value === undefined) return [];
    return [value.split(CLAUSES).map((clause) => {
      const rule = clause.trim();
      return ONLY.test(rule) || NEVER.test(rule) || !scopeList(rule) ? rule : `only files ${rule}`;
    }).join('; ')];
  });

/** What a rule says when it names a file the repo holds under more than one folder: it cannot say which is meant. */
export const AMBIGUOUS = 'Ambiguous file ';
/** Resolve only rule targets: the shared lexer also supplies creation allowances and cited-file reads. */
const ruleNames = (clause: string, known: ReadonlySet<string>): ReadonlyMap<string, string> | string => {
  const resolved = new Map<string, string>();
  for (const name of namesIn(clause, known, { citations: 'targets' })) {
    if (name.includes('/') || known.has(`${name}/`) || /[*?[\]{}]/u.test(name)) continue;
    const matches = [...known].filter((path) => !path.endsWith('/') && !known.has(`${path}/`) && posix.basename(path) === name);
    if (matches.length > 1) return `${AMBIGUOUS}${name}: ${matches.sort().join(', ')}. Name a repository path.`;
    resolved.set(name, matches[0] ?? name);
  }
  return resolved;
};
const withOwnTest = (file: string, path: string): boolean =>
  inside(file, path) || (!path.endsWith('.test.ts') && path.endsWith('.ts') && file === path.replace(/\.ts$/u, '.test.ts'));

const violates = (file: string, clause: string, known: ReadonlySet<string>, resolved: ReadonlyMap<string, string>): boolean => {
  const names = (text: string): readonly string[] => namesIn(text, known, { citations: 'targets' }).map((name) => resolved.get(name) ?? name);
  const outside = outsideLimit(clause);
  if (outside !== null) {
    const paths = names(`only ${clause.slice(outside.index + outside[0].length).trim()}`);
    const hit = paths.some((path) => NEVER.test(clause) ? withOwnTest(file, path) : inside(file, path));
    return paths.length > 0 && (NEVER.test(clause) ? !hit : hit);
  }
  const [rule = '', except = ''] = clause.split(/\bexcept\b/iu);
  const paths = names(rule);
  if (paths.length === 0) return false;
  if (names(`except ${except}`).some((path) => inside(file, path))) return !NEVER.test(rule);
  const hit = paths.some((path) => NEVER.test(rule) ? inside(file, path) : withOwnTest(file, path));
  return NEVER.test(rule) ? hit : onlyFiles(rule) && !hit;
};
/** **Which files an owner's rule forbids: the one reading** (R7). `constraints` is `fileRules(line)`; the answer is the clause
 *  that forbids `file`, a sentence starting `AMBIGUOUS` where a rule's name cannot be resolved, or undefined. Read for the
 *  change a task's commits hold (`constraints-kept.ts`). */
export const forbiddenFile = (file: string, constraints: readonly string[], known: ReadonlySet<string>): string | undefined => {
  for (const clause of constraints.filter((c) => !c.startsWith(WORKER_RULE)).flatMap((c) => c.split(CLAUSES))) {
    const resolved = NEVER.test(clause) || onlyFiles(clause) ? ruleNames(clause, known) : new Map<string, string>();
    if (typeof resolved === 'string') return resolved;
    if (violates(file, clause, known, resolved)) return clause;
  }
  return undefined;
};

/** A task headed by a prohibition is itself a constraint; later API prose and quoted logs are not. */
const fileConstraints = (line: string): readonly string[] => {
  const intent = parseBriefLine(line);
  const [first = ''] = intent.task.split('\n');
  return [...intent.constraints, ...(NEVER.exec(first)?.index === 0 ? [first] : [])].map((rule) => rule.replaceAll(QUOTED, ' '));
};

/** The owner's file rules in a brief: its Constraints, a task headed by a prohibition, and its Scope lines. */
export const fileRules = (line: string): readonly string[] => [...fileConstraints(line), ...scopeRules(line)];

const repoFile = (named: string): boolean => {
  const file = bare(named);
  return PATHLIKE.test(file) && !file.startsWith('/') && !file.split('/').some((part) => part === '..' || part === '') && !named.endsWith('/');
};

/** **A task's Constraint lines, held before a write** (audit at 2e70869c, 2026-11-16). "Constraint: Never touch src/x.ts"
 *  reached a worker as a line of its brief, and the plan gate (gone since 2026-12-08) compared it only with the files the worker's
 *  own plan named: an edit of the file itself was never refused. This is that same reading, for the worker's `forbid` on
 *  every route that asks one (`workers/task-constraints.ts`): the clause that forbids a file from the checkout's root.
 *  Null for a brief whose lines restrict no file — none at all, or only words like "keep dependencies minimal" — so no
 *  other task pays for the listing, and a route that cannot ask before each write refuses only a task that has some
 *  (`task-constraints.ts`); every file refused where the base cannot be listed, as the plan gate refuses then. Only the
 *  listed paths the lines could name are kept, since a big repo's list is megabytes: a name the lines hold is a
 *  substring of them, and so is its basename. */
export const constraintGate = async (line: string, cwd: string, base: string): Promise<((file: string) => string | undefined) | null> => {
  const constraints = fileConstraints(line);
  if (constraints.length === 0) return null;
  const known = await pathsAt(cwd, base);
  const said = `only except ${constraints.join('\n')}`;
  const kept = new Set([...(known ?? [])].filter((path) => said.includes(posix.basename(path))));
  const restricting = constraints.filter((c) => !c.startsWith(WORKER_RULE)).flatMap((c) => c.split(CLAUSES)).some((clause) => (NEVER.test(clause) || onlyFiles(clause)) && namesIn(clause, kept, { citations: 'targets' }).length > 0);
  if (!restricting) return null;
  if (known === null) return () => 'the task base could not be listed, so its Constraint lines cannot be checked';
  return (file) => forbiddenFile(file, constraints, kept);
};
