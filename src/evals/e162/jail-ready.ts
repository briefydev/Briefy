// **A history fixture green inside the verifier's jail before a worker starts** (`history.ts historyRepo`). Every
// runner-arm task starts from a September or October snapshot of this repo, and Briefy's verifier runs a task's checks
// in its jail; the snapshot's tests were written for the host. On the untouched base, inside the jail (the 2026-11-15/16
// stores): pool.test.ts read the process table (`ps` is setuid, refused) and its workers' homes copied the developer's
// sign-in (`EPERM copyfile ~/.codex/auth.json`), throwaway.test.ts started a sandbox inside the sandbox (refused), and
// repo-reconcile.test.ts spelled `/tmp` as `/private/tmp`. cli.test.ts was red for the runner, not the jail: it starts
// the CLI with `--import <tsx loader URL>`, written for node, which bun reads as a preload it cannot find. A correct
// change was reported failed (1.39M tokens), a correction leg cost 599,630 tokens, a blind repair bent code and a test,
// "Fix main: it is red" tasks were filed on the snapshot, and a wrong lesson was saved; the plain-CLI arms run outside
// the jail and never met it. Three repairs, and no assertion changed:
// - a case the bench's own tree runs, or ever ran, only on the host (`workers/jail-fixture.ts onHost`, or a skip on
//   `insideJail()`) skips inside a jail in the snapshot too, found by its title in the same file. Ever, not only today:
//   a test main later fixed for the jail is fixed in main's copy, never in the snapshot's (`repo-reconcile.test.ts`
//   was marked until #217 spelled its folder as the store does, 2026-11-16, and its September copy is still red there);
// - a tsx loader passed by URL is passed under node alone: bun runs TypeScript itself, as today's test starts the CLI
//   (`src/cli.test.ts:34`);
// - inside a jail the run's HOME is a folder of its own, as today's suite gives each CLI an empty home
//   (`vitest.config.ts:38`): the snapshot's product code looked for the developer's login under HOME itself. It
//   holds one placeholder sign-in with no token in it (`wallTestHome`), so the snapshot's code finds a login there as
//   it does under the host's HOME, where the plain CLI arm runs its tests.
// **The task's hidden test files are never touched** (`preparation.ts`, which owns what a preparation may change): the
// worker sees them exactly as the
// snapshot has them. Nothing here can change what the hidden tests measure in any case: the oracle writes the commit's
// own copy of each over the checkout and runs it on the host (`history.ts testsPass`), where a jail skip skips nothing
// and the walled HOME is not set. A case of such a file the jail cannot run stays red there on the base, and the
// verifier counts it only where the change wrote it (`harness/own-cases.ts`).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { attempt } from '../../core/result.js';

/** The jail's mark (`workers/jail-backend.ts JAILED`) read in place: a snapshot older than today's helper reads it too. */
const JAILED = "(process.env['BRIEFY_JAILED'] ?? '') !== ''";
const CASES: ReadonlySet<string> = new Set(['it', 'test', 'describe']);
/** Today's helpers that skip inside a jail. `onSocket` runs in a lease that grants socket scratch, which no old test
 *  knows to use, so it is carried as host-only. */
const HOST_HELPERS: ReadonlySet<string> = new Set(['onHost', 'onSocket']);
const JAIL_WORDS = /insideJail\(|\bJAILED\b|BRIEFY_JAILED/u;
const MODIFIERS: ReadonlySet<string> = new Set(['skipIf', 'runIf']);

const parsed = (text: string): ts.SourceFile => ts.createSourceFile('file.ts', text, ts.ScriptTarget.Latest, true);

/** Every node of `source` that `pick` keeps, in source order. */
const nodesOf = <T extends ts.Node>(source: ts.SourceFile, pick: (node: ts.Node) => node is T): readonly T[] => {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (pick(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

/** A case's title as written: a quoted one by its text, a template by its source. */
const titleOf = (node: ts.Expression | undefined, source: ts.SourceFile): string | null => {
  if (node === undefined) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return ts.isTemplateExpression(node) ? node.getText(source) : null;
};

/** What declares a case: `it`, a helper (`onHost`), or `it.runIf(…)`/`it.skipIf(…)` with its condition. */
type Callee = { readonly name: string; readonly modifier: string | null; readonly condition: ts.Expression | null };
const calleeOf = (callee: ts.Expression): Callee | null => {
  if (ts.isIdentifier(callee)) return { name: callee.text, modifier: null, condition: null };
  if (!ts.isCallExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)) return null;
  const { expression: base, name } = callee.expression;
  return ts.isIdentifier(base) && CASES.has(base.text) && MODIFIERS.has(name.text) ? { name: base.text, modifier: name.text, condition: callee.arguments[0] ?? null } : null;
};

type Case = { readonly call: ts.CallExpression; readonly callee: Callee; readonly title: string };
const casesIn = (source: ts.SourceFile): readonly Case[] =>
  nodesOf(source, ts.isCallExpression).flatMap((call) => {
    const callee = calleeOf(call.expression);
    const title = titleOf(call.arguments[0], source);
    return callee === null || title === null ? [] : [{ call, callee, title }];
  });

const jailAware = (c: Callee, source: ts.SourceFile): boolean => c.condition !== null && JAIL_WORDS.test(c.condition.getText(source));

/** A file that could mark a case: most test files cannot, and are not parsed. */
const MAY_MARK = /onHost|onSocket|insideJail|JAILED/u;

/** The titles a test file runs only outside a jail. */
export const hostOnlyTitles = (text: string): ReadonlySet<string> => {
  if (!MAY_MARK.test(text)) return new Set();
  const source = parsed(text);
  return new Set(casesIn(source).filter((c) => HOST_HELPERS.has(c.callee.name) || jailAware(c.callee, source)).map((c) => c.title));
};

/** The same case marked to skip inside a jail: a plain one skips there, a conditioned one adds the jail to its condition. */
const markedCallee = (c: Callee, source: ts.SourceFile): string | null => {
  if (!CASES.has(c.name) || jailAware(c, source)) return null;
  const condition = c.condition?.getText(source);
  if (c.modifier === null || condition === undefined) return `${c.name}.skipIf(${JAILED})`;
  return c.modifier === 'skipIf' ? `${c.name}.skipIf((${condition}) || ${JAILED})` : `${c.name}.runIf((${condition}) && !(${JAILED}))`;
};

type Edit = { readonly from: number; readonly to: number; readonly text: string };
const applied = (text: string, edits: readonly Edit[]): string =>
  [...edits].sort((a, b) => b.from - a.from).reduce((out, e) => `${out.slice(0, e.from)}${e.text}${out.slice(e.to)}`, text);

/** The snapshot's file with each case of these titles marked to skip inside a jail. */
export const carryHostMarks = (old: string, titles: ReadonlySet<string>): string => {
  if (titles.size === 0) return old;
  const source = parsed(old);
  return applied(old, casesIn(source).flatMap((c) => {
    const text = titles.has(c.title) ? markedCallee(c.callee, source) : null;
    return text === null ? [] : [{ from: c.call.expression.getStart(source), to: c.call.expression.end, text }];
  }));
};

/** The names a file gives a loader's file URL (`const loader = pathToFileURL(… 'tsx' …).href`). */
const loaderNames = (source: ts.SourceFile): ReadonlySet<string> =>
  new Set(nodesOf(source, ts.isVariableDeclaration).flatMap((d) => {
    const init = d.initializer?.getText(source) ?? '';
    return ts.isIdentifier(d.name) && init.includes('pathToFileURL(') && init.includes('tsx') ? [d.name.text] : [];
  }));

/** `'--import', loader` in an argument list, passed under node alone (bun: `error: preload not found "file:///…"`). */
export const loaderForNode = (old: string): string => {
  if (!old.includes("'--import'")) return old;
  const source = parsed(old);
  const loaders = loaderNames(source);
  // A list already inside the node-only branch is the repair itself.
  const lists = nodesOf(source, ts.isArrayLiteralExpression).filter((list) => !ts.isConditionalExpression(list.parent));
  return applied(old, lists.flatMap((list) => list.elements.flatMap((flag, i) => {
    const value = list.elements[i + 1];
    const passes = ts.isStringLiteral(flag) && flag.text === '--import' && value !== undefined && ts.isIdentifier(value) && loaders.has(value.text);
    return passes ? [{ from: flag.getStart(source), to: value.end, text: `...(process.versions['bun'] === undefined ? ['--import', ${value.text}] : [])` }] : [];
  })));
};

/** The test env's object (`env: { BRIEFY_HOME: join(root, 'home'), … }`) and the root its home is under. */
const testEnv = (source: ts.SourceFile): { readonly env: ts.ObjectLiteralExpression; readonly root: string } | null => {
  for (const env of nodesOf(source, ts.isObjectLiteralExpression)) {
    const home = env.properties.filter(ts.isPropertyAssignment).find((p) => ts.isIdentifier(p.name) && p.name.text === 'BRIEFY_HOME')?.initializer;
    const root = home !== undefined && ts.isCallExpression(home) && home.expression.getText(source) === 'join' ? home.arguments[0] : undefined;
    if (root !== undefined) return { env, root: root.getText(source) };
  }
  return null;
};

/** The jailed run's own HOME, a folder under the run's root. */
const WALLED = 'placeholder-login';
/** **A sign-in the snapshot's code counts, holding no secret.** Every L3 base's `providers/auth.ts readCodexAuth` takes
 *  `~/.codex/auth.json` for a Codex login where `tokens.access_token` is a string, and reads nothing else for it; an
 *  empty string is no token. Every other way it counts a login needs a real secret or a server: the plan login's
 *  keychain item, an `*_API_KEY`, Ollama on its port. Without one, `doctor` printed its sign-in hint, whose last line
 *  holds " daemon ", above the daemon row: h-d5b431b4's `src/cli.test.ts` took that line for the row and was red in the
 *  jail alone (16 November), while the plain CLI arm ran it green under the machine's own HOME, where a login is. */
const PLACEHOLDER_LOGIN = '{"tokens":{"access_token":""}}\n';
const FS = "import { mkdirSync as briefyMkdir, writeFileSync as briefyWrite } from 'node:fs';\n";
/** The config's words for the walled HOME under `root`, the placeholder written there when the config loads: one comma
 *  expression, with no type in it, as the snapshot's typecheck reads the config and plain JavaScript runs it too. */
const signedIn = (root: string): string => {
  const home = `join(${root}, '${WALLED}')`;
  return `(briefyMkdir(join(${home}, '.codex'), { recursive: true }), briefyWrite(join(${home}, '.codex', 'auth.json'), ${JSON.stringify(PLACEHOLDER_LOGIN)}), ${home})`;
};

/** Inside a jail, HOME is the run's own folder, holding the placeholder sign-in alone; on the host the config is the
 *  snapshot's own. A tree that walls each CLI's home already (`walledHomes`) is left as it is. */
export const wallTestHome = (config: string): string => {
  if (['walledHomes', "'no-login'", `'${WALLED}'`].some((word) => config.includes(word))) return config;
  const found = testEnv(parsed(config));
  if (found === null) return config;
  const at = found.env.properties.end;
  return `${FS}${config.slice(0, at)}, ...(${JAILED} ? { HOME: ${signedIn(found.root)} } : {})${config.slice(at)}`;
};

/** The test files a snapshot's preparation reads, as git pathspecs. */
export const TESTS: readonly string[] = ['*.test.ts', '*.test.tsx'];
const GIT_BYTES = 64_000_000;
export const gitText = (dir: string, args: readonly string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: GIT_BYTES });

/** Each test file of each commit in `today`'s history that changed a jail mark, as `[revision, path]`. */
const markCommits = (today: string): readonly (readonly [string, string])[] => {
  const log = attempt(() => gitText(today, ['log', '--format=%x00%H', '--name-only', '-G', MAY_MARK.source, '--', ...TESTS]));
  if (!log.ok) return [];
  return log.value.split('\0').flatMap((entry) => {
    const [revision = '', ...paths] = entry.split('\n').filter((line) => line !== '');
    return paths.map((path) => [revision, path] as const);
  });
};

/** Every title `today`'s committed history ran only outside a jail, by file, read once a process: the 27 commits that
 *  changed a mark by 2026-11-16, each such file read whole at that commit. */
const histories = new Map<string, ReadonlyMap<string, ReadonlySet<string>>>();
const everHostOnly = (today: string): ReadonlyMap<string, ReadonlySet<string>> => {
  const known = histories.get(today);
  if (known !== undefined) return known;
  const byFile = new Map<string, Set<string>>();
  for (const [revision, path] of markCommits(today)) {
    const text = attempt(() => gitText(today, ['show', `${revision}:${path}`]));
    const titles = text.ok ? hostOnlyTitles(text.value) : new Set<string>();
    byFile.set(path, new Set([...(byFile.get(path) ?? []), ...titles]));
  }
  histories.set(today, byFile);
  return byFile;
};

/** The titles to carry into the snapshot's `file`: every one `today` ever marked in it, and its working copy's own. */
export const titlesFor = (today: string, file: string): ReadonlySet<string> => {
  const now = join(today, file);
  return new Set([...(everHostOnly(today).get(file) ?? []), ...(existsSync(now) ? hostOnlyTitles(readFileSync(now, 'utf8')) : [])]);
};
