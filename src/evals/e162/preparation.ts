// **What the preparation below a history task's base may change, owned here** (`history.ts historyRepo` writes it,
// `ladder-run.ts selfCheck` holds the base to it). Two readers of one rule: on 2026-11-16 the preparation learned to
// mark old test files for the jail (`jail-ready.ts`) while the self-check still held that it changed the historical
// test root alone, and the owner's measuring run stopped before its first model call with "preparation changed more
// than the historical test root" and about forty test files, on every task. What it may change, and nothing else:
// - `vitest.config.ts`, the historical test root: a root the jail can write, zod loadable, a jailed run's own HOME
//   holding a placeholder sign-in with no token (`jail-ready.ts wallTestHome`);
// - a test file that is not one of the task's hidden test files, by the jail marks alone (`jail-ready.ts`): exactly
//   what the rule makes of the snapshot's own text, byte for byte.
// A hidden test file stays as the snapshot has it, and any other file is never touched.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { attempt } from '../../core/result.js';
import { carryHostMarks, gitText, loaderForNode, TESTS, titlesFor, wallTestHome } from './jail-ready.js';

/** The preparation commit's subject, below every prepared task base (`history.ts`). */
export const PREPARED = 'Prepare historical tests for the current runner';
const CONFIG = 'vitest.config.ts';
const TEST = /\.test\.tsx?$/u;

const configCall = (node: ts.Node): ts.CallExpression | undefined =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'defineConfig' ? node : ts.forEachChild(node, configCall);

const property = (node: ts.Node | undefined, name: string): ts.Expression | undefined =>
  node !== undefined && ts.isObjectLiteralExpression(node) ? node.properties.filter(ts.isPropertyAssignment).find((p) => (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name)?.initializer : undefined;

/** Historical configs need today's jail-writable root and Bun's zod loader setting. Merge existing server settings. */
export const repairTestRoot = (config: string): string => {
  const rooted = config.replace('join(homedir(), `.briefy-test.${String(process.pid)}`)', "join((process.env['BRIEFY_JAILED'] ?? '') !== '' ? '/tmp' : homedir(), `.briefy-test.${String(process.pid)}`)");
  if (rooted.includes('briefyTestConfig(')) return rooted;
  const source = ts.createSourceFile('vitest.config.ts', rooted, ts.ScriptTarget.Latest, true);
  const arg = configCall(source)?.arguments[0];
  if (arg === undefined || !ts.isObjectLiteralExpression(arg)) return rooted;
  const inline = property(property(property(property(arg, 'test'), 'server'), 'deps'), 'inline');
  // Vite's generic array merge does not preserve `inline: true`; it already includes zod.
  if (inline?.kind === ts.SyntaxKind.TrueKeyword || (inline !== undefined && ts.isArrayLiteralExpression(inline) && inline.elements.some((e) => ts.isStringLiteral(e) && e.text === 'zod'))) return rooted;
  const merged = `briefyTestConfig({ test: { server: { deps: { inline: ['zod'] } } } }, ${arg.getText(source)})`;
  return `import { mergeConfig as briefyTestConfig } from 'vitest/config';\n${rooted.slice(0, arg.getStart(source))}${merged}${rooted.slice(arg.end)}`;
};

/** What a preparation is read against: the bench's own tree, whose jail marks it carries, and the task's hidden tests. */
export type Owner = { readonly today: string; readonly hidden: readonly string[] };

/** A test file the jail marks may change: any test file but a hidden one. */
const markable = (path: string, o: Owner): boolean => TEST.test(path) && !o.hidden.includes(path);
const marked = (path: string, original: string, o: Owner): string => loaderForNode(carryHostMarks(original, titlesFor(o.today, path)));

/** **What the preparation makes of `path`**, whose snapshot text is `original`: the one rule both sides read. */
const preparedText = (path: string, original: string, o: Owner): string => {
  if (path === CONFIG) return wallTestHome(repairTestRoot(original));
  return markable(path, o) ? marked(path, original, o) : original;
};

/** The snapshot in `dir` prepared in place: the paths the rule changed, in order. */
export const prepareSnapshot = (dir: string, o: Owner): readonly string[] =>
  gitText(dir, ['ls-files', '-z', '--', CONFIG, ...TESTS]).split('\0').filter((path) => {
    if (path === '') return false;
    const at = join(dir, path);
    const original = readFileSync(at, 'utf8');
    const ready = preparedText(path, original, o);
    if (ready !== original) writeFileSync(at, ready);
    return ready !== original;
  });

/** A file's text at a revision, as it is (never trimmed); null where it is not there. */
const textAt = (dir: string, revision: string, path: string): string | null => {
  const read = attempt(() => gitText(dir, ['show', `${revision}:${path}`]));
  return read.ok ? read.value : null;
};

/** **What the preparation commit `base` changed that it may not**, one fault each: a hidden test file touched, a file
 *  that is neither the historical test root nor a test file, or a test file changed beyond what the rule makes of it.
 *  `changed` is the commit's own list of paths. */
export const preparationFaults = (dir: string, base: string, changed: readonly string[], o: Owner): readonly string[] =>
  changed.flatMap((path) => {
    if (path === CONFIG) return [];
    if (o.hidden.includes(path)) return [`${path} is a hidden test file, which stays as the snapshot has it`];
    if (!markable(path, o)) return [`${path} is neither the historical test root nor a test file`];
    const [before, after] = [textAt(dir, `${base}^`, path), textAt(dir, base, path)];
    return before !== null && after === marked(path, before, o) ? [] : [`${path} changed beyond its jail marks`];
  });
