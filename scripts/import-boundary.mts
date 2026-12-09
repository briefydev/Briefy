// Extend ESLint's import rule so a deferred import and a barrel obey the same layer boundary.
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import type { Rule } from 'eslint';
import ts from 'typescript';

type Reference = { readonly node: ts.Node; readonly source: string | null; readonly reexport: boolean };
const base = builtinRules.get('no-restricted-imports');
if (base === undefined) throw new Error('ESLint has no no-restricted-imports rule');
const standard = base;

const literalOf = (node: ts.Node | undefined): string | null => {
  if (node === undefined) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return literalOf(node.expression);
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
  const left = literalOf(node.left);
  const right = literalOf(node.right);
  return left === null || right === null ? null : left + right;
};

const importsOnlyTypes = (node: ts.ImportDeclaration): boolean => {
  const clause = node.importClause;
  if (clause?.isTypeOnly === true) return true;
  const named = clause?.namedBindings;
  return clause?.name === undefined && named !== undefined && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((s) => s.isTypeOnly);
};

const exportsOnlyTypes = (node: ts.ExportDeclaration): boolean =>
  node.isTypeOnly || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((s) => s.isTypeOnly));

const calledBy = (node: ts.Node): ts.Node | undefined => {
  if (!ts.isCallExpression(node)) return undefined;
  const target = node.expression;
  const requireCall = (ts.isIdentifier(target) && target.text === 'require') || (ts.isPropertyAccessExpression(target) && target.name.text === 'require');
  return target.kind === ts.SyntaxKind.ImportKeyword || requireCall ? node.arguments[0] : undefined;
};

const requestedBy = (node: ts.Node): ts.Node | undefined => {
  if (ts.isImportDeclaration(node)) return importsOnlyTypes(node) ? undefined : node.moduleSpecifier;
  if (ts.isExportDeclaration(node)) return exportsOnlyTypes(node) ? undefined : node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node)) return !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined;
  return calledBy(node);
};

/** Imported bindings forwarded by an export are barrels too. */
const forwardedImports = (file: ts.SourceFile, exported: ReadonlySet<string>): ReadonlySet<string> => {
  const names = (node: ts.ImportDeclaration): readonly string[] => {
    const clause = node.importClause;
    const named = clause?.namedBindings;
    return [...(clause?.name === undefined ? [] : [clause.name.text]), ...(named === undefined ? [] : ts.isNamedImports(named) ? named.elements.map((s) => s.name.text) : [named.name.text])];
  };
  return new Set(file.statements.filter(ts.isImportDeclaration).filter((s) => names(s).some((n) => exported.has(n))).flatMap((s) => literalOf(s.moduleSpecifier) ?? []));
};

const commonExport = (node: ts.Node): boolean => {
  if (ts.isIdentifier(node)) return node.text === 'exports';
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const name = ts.isPropertyAccessExpression(node) ? node.name.text : literalOf(node.argumentExpression);
  return commonExport(node.expression) || (name === 'exports' && ts.isIdentifier(node.expression) && node.expression.text === 'module');
};

const exportsValue = (node: ts.Node): boolean => {
  if (ts.isExportAssignment(node)) return true;
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  if (modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true) return true;
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && commonExport(node.left);
};

const propertyName = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node);
};

const namesIn = (node: ts.Node): readonly string[] => {
  const names: string[] = [];
  const visit = (at: ts.Node): void => {
    if (ts.isTypeNode(at) || ts.isImportDeclaration(at) || ts.isFunctionLike(at)) return;
    if (ts.isIdentifier(at) && !propertyName(at)) names.push(at.text);
    ts.forEachChild(at, visit);
  };
  visit(node);
  return names;
};

/** Follow local aliases before deciding which imports supply an exported value. */
const exportedNames = (file: ts.SourceFile): ReadonlySet<string> => {
  const exported = new Set(file.statements.filter(ts.isExportDeclaration).filter((s) => !s.isTypeOnly && s.moduleSpecifier === undefined).flatMap((s) =>
    s.exportClause !== undefined && ts.isNamedExports(s.exportClause) ? s.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text) : []));
  const aliases = new Map<string, readonly string[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return;
    if (exportsValue(node)) {
      const value = ts.isBinaryExpression(node) ? node.right : node;
      for (const name of namesIn(value)) exported.add(name);
    }
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      for (const name of namesIn(node.name)) aliases.set(name, namesIn(node.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const name of exported) {
    for (const dependency of aliases.get(name) ?? []) exported.add(dependency);
  }
  return exported;
};

const exportedBinding = (node: ts.Node, exported: ReadonlySet<string>): boolean => {
  if (ts.isImportEqualsDeclaration(node)) return exported.has(node.name.text);
  return ts.isVariableDeclaration(node) && namesIn(node.name).some((name) => exported.has(name));
};

/** A deferred load can itself be the exported value, including in a CommonJS barrel. */
const exportedLoad = (node: ts.Node, exported: ReadonlySet<string>): boolean => {
  for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
    if (exportsValue(at) || exportedBinding(at, exported)) return true;
  }
  return false;
};

const referencesIn = (file: ts.SourceFile): readonly Reference[] => {
  const found: Reference[] = [];
  const exported = exportedNames(file);
  const forwarded = forwardedImports(file, exported);
  const visit = (node: ts.Node): void => {
    if (ts.isImportTypeNode(node)) return;
    const requested = requestedBy(node);
    const source = literalOf(requested);
    if (requested !== undefined) found.push({ node: requested, source, reexport: ts.isExportDeclaration(node) || exportedLoad(node, exported) || (source !== null && forwarded.has(source)) });
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

const productWorker = (root: string, name: string): boolean => {
  const local = relative(resolve(root, 'src/workers'), name);
  return !isAbsolute(local) && !local.startsWith(`..${sep}`) && !local.endsWith('.test.ts');
};

/** One shared rule, preserving the standard rule's options for other layer restrictions. */
export const restrictedImports = (root: string): Rule.RuleModule => {
  const configPath = ts.findConfigFile(root, ts.sys.fileExists);
  const config = configPath === undefined ? {} : ts.readConfigFile(configPath, ts.sys.readFile).config;
  const options = ts.parseJsonConfigFileContent(config, ts.sys, root).options;
  const harness = resolve(root, 'src/harness') + sep;
  const resolved = (source: string, from: string): string | null => {
    const specifier = source.startsWith('file:') ? fileURLToPath(source) : source;
    return ts.resolveModuleName(specifier, from, options, ts.sys).resolvedModule?.resolvedFileName ?? null;
  };
  const reachesHarness = (path: string, seen: Set<string>): boolean => {
    const absolute = resolve(path);
    if (absolute.startsWith(harness)) return true;
    if (seen.has(absolute) || absolute.includes(`${sep}node_modules${sep}`)) return false;
    seen.add(absolute);
    const file = ts.createSourceFile(absolute, readFileSync(absolute, 'utf8'), ts.ScriptTarget.Latest, true);
    return referencesIn(file).filter((r) => r.reexport).some((r) => {
      if (r.source === null) return true;
      const next = resolved(r.source, absolute);
      return next !== null && reachesHarness(next, seen);
    });
  };
  return {
    ...standard,
    meta: {
      ...standard.meta,
      messages: {
        ...standard.meta?.messages,
        workerHarness: 'Workers receive daemon behavior through SpawnOptions; import shared values from core, never harness (including barrels), and name barrel loads statically.',
        unknownImport: 'Name the imported module statically so lint can enforce the worker boundary.',
      },
    },
    create(context) {
      const inherited = standard.create(context);
      return {
        ...inherited,
        'Program:exit'(node) {
          inherited['Program:exit']?.(node);
          const name = context.filename;
          if (!productWorker(root, name)) return;
          const file = ts.createSourceFile(name, context.sourceCode.text, ts.ScriptTarget.Latest, true);
          for (const ref of referencesIn(file)) {
            const target = ref.source === null ? null : resolved(ref.source, name);
            if (ref.source === null || (target !== null && reachesHarness(target, new Set()))) {
              context.report({ loc: { start: context.sourceCode.getLocFromIndex(ref.node.getStart(file)), end: context.sourceCode.getLocFromIndex(ref.node.getEnd()) }, messageId: ref.source === null ? 'unknownImport' : 'workerHarness' });
            }
          }
        },
      };
    },
  };
};
