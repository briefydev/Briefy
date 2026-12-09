// **What a task made is read in one place** (the owner, 2026-11-29: "we cant keep on fixing always, so try to understand
// root cause and fix it permanently"). Each surface once read a check's kept files and said them its own way, and the
// chat's inputs read none of them: asked to open a film the board showed kept, it said the film had never been kept.
// `core/made.ts` is the one record of what a task made and the one set of words for it. This holds every other module to
// it, as `daemon-loop.test.ts` holds the loop: outside the record and the code that writes or measures the facts it reads,
// no module reads a check's kept list or a `task.saved` itself — so a new surface cannot say a made file its own way.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** The record, and the code that makes what it reads: the schema, keeping and measuring a file, the verdict that carries
 *  it, a reused pass's receipt, and the saves into the person's folder. */
const WRITERS: ReadonlySet<string> = new Set([
  'src/core/made.ts', 'src/core/events.ts',
  'src/harness/kept.ts', 'src/harness/kept-facts.ts', 'src/harness/kept-probe.ts', 'src/harness/kept-office.ts',
  'src/harness/verify.ts', 'src/harness/verified-check.ts', 'src/harness/receipts.ts', 'src/harness/kept-saved.ts',
]);
/** A backstop, never a deadline: the reading type-checks the files that name `kept`, and what they import. */
const CAP_MS = 120_000;

/** Every product file under `src`: tests, their fixtures and the evals, which drive the product from outside, are not. */
const sources = (): readonly string[] => readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/u.test(f) && !/\.test\.tsx?$|fixture|^evals\//u.test(f))
  .map((f) => join('src', f));

/** Whether a value is a list of kept files: an array of things with a fingerprint. */
const keptList = (checker: ts.TypeChecker, node: ts.Node): boolean => {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
  const each = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  return each !== undefined && checker.getPropertyOfType(checker.getNonNullableType(each), 'sha256') !== undefined;
};

/** Whether a value is a save's record: an event whose `type` is `task.saved` (`core/made.ts isSaved` and `Saved` too). */
const savedEvent = (checker: ts.TypeChecker, node: ts.Node): boolean => {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
  const kind = checker.getPropertyOfType(type, 'type');
  const value = kind === undefined ? undefined : checker.getTypeOfSymbolAtLocation(kind, node);
  return value !== undefined && value.isStringLiteral() && value.value === 'task.saved';
};

/** A save's record unpacked into names: `const { files } = e`, `for (const { files } of saves)`, a parameter
 *  `({ files }: Saved)` — the reviews of PR #513 passed the rule with each. */
const unpacked = (checker: ts.TypeChecker, node: ts.Node): boolean => {
  if (ts.isParameter(node)) return ts.isObjectBindingPattern(node.name) && savedEvent(checker, node);
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name)) return false;
  return node.initializer === undefined ? ts.isForOfStatement(node.parent.parent) && savedEvent(checker, node.name) : savedEvent(checker, node.initializer);
};
/** A save's record read: a field off it, by name or by key, or its fields unpacked. */
const savedRead = (checker: ts.TypeChecker, node: ts.Node): boolean =>
  ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && savedEvent(checker, node.expression)) || unpacked(checker, node);

/** Each read of a kept list in a file, by its line: `x.kept` and `{ kept }` whose value is one — and each read of a
 *  save's record, which is the record module's to read. */
const keptReads = (checker: ts.TypeChecker, source: ts.SourceFile): readonly string[] => {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const named = ts.isPropertyAccessExpression(node) && node.name.text === 'kept' ? node : ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(source) === 'kept' ? node : null;
    if ((named !== null && keptList(checker, named)) || savedRead(checker, node)) found.push(`${relative('.', source.fileName)}:${String(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

const options = (): ts.CompilerOptions => ({ ...ts.parseJsonConfigFileContent(ts.readConfigFile('tsconfig.json', (path) => ts.sys.readFile(path)).config, ts.sys, '.').options, noEmit: true });

/** What the rule finds in one module that is not on the disk, served from memory beside the real ones. */
const probed = (text: string): readonly string[] => {
  const at = resolve('src', 'made-rule-probe.ts'), host = ts.createCompilerHost(options());
  const [source, exists, read] = [host.getSourceFile.bind(host), host.fileExists.bind(host), host.readFile.bind(host)];
  host.getSourceFile = (name, lang, ...rest) => (resolve(name) === at ? ts.createSourceFile(name, text, lang) : source(name, lang, ...rest));
  host.fileExists = (name) => resolve(name) === at || exists(name);
  host.readFile = (name) => (resolve(name) === at ? text : read(name));
  const program = ts.createProgram({ rootNames: [at], options: options(), host });
  const file = program.getSourceFile(at);
  return file === undefined ? [] : keptReads(program.getTypeChecker(), file);
};

describe('what a task made', () => {
  it('is read off `core/made.ts` alone: no other module reads a check’s kept list or a task.saved', () => {
    const files = sources().filter((f) => !WRITERS.has(f));
    const saved = files.filter((f) => /['"`]task\.saved['"`]/u.test(readFileSync(f, 'utf8')));
    // `saved` in any case: a module may name the save's type only by a template (`task.${'saved'}`); and every module that
    // imports the record, which hands out saves (`landedDraft`, `carriedSave`) without either word.
    const naming = files.filter((f) => /\bkept\b|saved|\/made\.js'/iu.test(readFileSync(f, 'utf8')));
    const program = ts.createProgram({ rootNames: naming.map((f) => resolve(f)), options: options() });
    const checker = program.getTypeChecker();
    const reads = naming.flatMap((f) => {
      const source = program.getSourceFile(resolve(f));
      return source === undefined ? [] : keptReads(checker, source);
    });
    expect(saved, 'a module reads task.saved itself: ask core/made.ts (madeBy, madeNews, isSaved)').toEqual([]);
    expect(reads, 'a module reads a check’s kept list or a save’s record itself: ask core/made.ts (madeBy, madeFrom, keptOnCheck, madeNews)').toEqual([]);
  }, CAP_MS);

  it('finds a save read by unpacking, in a loop too, by key, and named only through a template', () => {
    const reads = probed([
      "import type { Stamped } from './core/events.js';",
      "import { isSaved } from './core/made.js';",
      'export const a = (e: Stamped): number => { if (!isSaved(e)) return 0; const { files } = e; return files.length; };',
      "export const b = (e: Stamped): string => (isSaved(e) ? e['folder'] : '');",
      "type Made = Extract<Stamped, { type: `task.${'saved'}` }>;",
      'export const c = (e: Made): string => e.head;',
      'export const d = ({ folder }: Made): string => folder;',
      'export const e = (all: readonly Made[]): number => { let n = 0; for (const { files } of all) n += files.length; return n; };',
    ].join('\n'));
    expect(reads).toEqual(['src/made-rule-probe.ts:3', 'src/made-rule-probe.ts:4', 'src/made-rule-probe.ts:6', 'src/made-rule-probe.ts:7', 'src/made-rule-probe.ts:8']);
  }, CAP_MS);
});
