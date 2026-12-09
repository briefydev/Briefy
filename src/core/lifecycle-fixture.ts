// Test-only: derive the graph from executable preconditions at production writes, never from LIFECYCLE.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { Lifecycle } from './lifecycle.js';

export type ProductionMove = { readonly kind: Lifecycle; readonly from: readonly string[]; readonly to: readonly string[]; readonly source: string };
const writers: Readonly<Record<string, { readonly kind: Lifecycle; readonly patch: number }>> = {
  updateTask: { kind: 'task', patch: 1 }, updateTaskDeferred: { kind: 'task', patch: 1 },
  updateGoal: { kind: 'goal', patch: 1 }, keepPr: { kind: 'pr', patch: 1 },
};
const filesIn = (dir: string): readonly string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)]);
const production = (file: string): boolean => file.endsWith('.ts') && !/\.test\.|fixture|\/evals\//u.test(file);
const nameOf = (call: ts.CallExpression): string => ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText();
const field = (node: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined => node.properties.find((p) => p.name?.getText() === name);
const value = (node: ts.ObjectLiteralElementLike): ts.Expression => {
  if (ts.isPropertyAssignment(node)) return node.initializer;
  if (ts.isShorthandPropertyAssignment(node)) return node.name;
  throw new Error(`unsupported lifecycle field: ${node.getText()}`);
};
const literals = (type: ts.Type): readonly string[] => {
  if (type.isStringLiteral()) return [type.value];
  if (type.isUnion()) return type.types.flatMap(literals);
  throw new Error('a production state must have a finite literal type');
};
const strings = (checker: ts.TypeChecker, node: ts.Expression): readonly string[] => {
  if (ts.isConditionalExpression(node)) return [...strings(checker, node.whenTrue), ...strings(checker, node.whenFalse)];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((e) => strings(checker, e));
  if (ts.isStringLiteral(node)) return [node.text];
  return [...new Set(literals(checker.getTypeAtLocation(node)))];
};

const hasState = (checker: ts.TypeChecker, node: ts.Node): boolean => checker.getTypeAtLocation(node).getProperty('state') !== undefined;
type PatchVisit = (patch: ts.ObjectLiteralExpression) => void;
const symbolOf = (checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined =>
  ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
const variablePatch = (checker: ts.TypeChecker, node: ts.Identifier, visit: PatchVisit): void => {
  let concrete = false;
  const symbol = symbolOf(checker, node);
  for (const declaration of symbol?.declarations ?? []) {
    if (ts.isParameter(declaration)) return; // discover its forwarding helper's concrete callers below
    if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
      concrete = true; patches(checker, declaration.initializer, visit);
    }
  }
  if (!concrete && hasState(checker, node)) throw new Error(`unresolved production patch: ${node.getText()}`);
};
/** Inspect patch factories too: a returned state inside a spread is a real production write. */
const returnedPatches = (checker: ts.TypeChecker, call: ts.CallExpression, visit: PatchVisit): void => {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (declaration === undefined || !(ts.isFunctionDeclaration(declaration) || ts.isFunctionExpression(declaration) || ts.isArrowFunction(declaration)) || declaration.body === undefined) throw new Error(`opaque production patch factory: ${call.getText()}`);
  const walk = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) patches(checker, node.expression, visit);
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, walk);
  };
  if (ts.isBlock(declaration.body)) walk(declaration.body);
  else patches(checker, declaration.body, visit);
};
/** Concrete patches, conditional spreads and forwarding helpers all remain tied to the original writer. */
const patches = (checker: ts.TypeChecker, node: ts.Node, visit: PatchVisit): void => {
  if (ts.isObjectLiteralExpression(node)) {
    visit(node);
    for (const property of node.properties) if (ts.isSpreadAssignment(property)) patches(checker, property.expression, visit);
    return;
  }
  if (ts.isIdentifier(node)) { variablePatch(checker, node, visit); return; }
  if (ts.isConditionalExpression(node)) { patches(checker, node.whenTrue, visit); patches(checker, node.whenFalse, visit); return; }
  if (ts.isParenthesizedExpression(node)) { patches(checker, node.expression, visit); return; }
  if (!hasState(checker, node)) return;
  if (ts.isCallExpression(node)) { returnedPatches(checker, node, visit); return; }
  throw new Error(`opaque production state patch: ${node.getText()}`);
};
type Writer = (typeof writers)[string] & { readonly nested?: 'patch' };
const writeParameter = (checker: ts.TypeChecker, write: ts.Expression | undefined): boolean =>
  write !== undefined && ts.isIdentifier(write) && symbolOf(checker, write)?.declarations?.some(ts.isParameter) === true;
const atomicWriter = (checker: ts.TypeChecker, call: ts.CallExpression): Writer | undefined => {
  if (nameOf(call) !== 'writeRowEvent') return undefined;
  const write = call.arguments[0];
  // A guard forwarding the entire write constructs no move. Its concrete callers are still scanned;
  // as with patch parameters above, arbitrary unresolved variables remain an error.
  if (writeParameter(checker, write)) return undefined;
  if (write === undefined || !ts.isObjectLiteralExpression(write)) throw new Error('unresolved atomic row write');
  const kind = field(write, 'kind');
  const name = kind === undefined ? '' : value(kind).getText().replace(/['"]/gu, '');
  if (name !== 'task' && name !== 'goal' && name !== 'pr') throw new Error('unresolved atomic row kind');
  return { kind: name, patch: 0, nested: 'patch' };
};
const patchAt = (call: ts.CallExpression, writer: Writer): ts.Expression | undefined => {
  const argument = call.arguments[writer.patch];
  if (writer.nested === undefined || argument === undefined) return argument;
  if (!ts.isObjectLiteralExpression(argument)) throw new Error('unresolved atomic row patch');
  const patch = field(argument, writer.nested);
  return patch === undefined ? undefined : value(patch);
};
const writerOf = (checker: ts.TypeChecker, found: ReadonlyMap<ts.Node, Writer>, call: ts.CallExpression): Writer | undefined => {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  return (declaration === undefined ? undefined : found.get(declaration)) ?? writers[nameOf(call)] ?? atomicWriter(checker, call);
};
const forwarding = (checker: ts.TypeChecker, call: ts.CallExpression, writer: Writer): readonly [ts.Node, Writer] | undefined => {
  const patch = patchAt(call, writer);
  if (patch === undefined || !ts.isIdentifier(patch)) return undefined;
  const parameter = symbolOf(checker, patch)?.declarations?.find(ts.isParameter);
  if (parameter === undefined) return undefined;
  const fn = parameter.parent;
  return [fn, { kind: writer.kind, patch: fn.parameters.indexOf(parameter) }];
};
const forwarders = (checker: ts.TypeChecker, calls: readonly ts.CallExpression[]): ReadonlyMap<ts.Node, Writer> => {
  const found = new Map<ts.Node, Writer>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const call of calls) {
      const writer = writerOf(checker, found, call);
      const forwarded = writer === undefined ? undefined : forwarding(checker, call, writer);
      if (forwarded === undefined || found.has(forwarded[0])) continue;
      found.set(...forwarded); changed = true;
    }
  }
  return found;
};

export const productionMoves = (): readonly ProductionMove[] => {
  const files = filesIn('src').filter(production);
  const config = ts.readConfigFile('tsconfig.json', (path) => ts.sys.readFile(path));
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, '.').options;
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const moves: ProductionMove[] = [];
  const calls: ts.CallExpression[] = [];
  const collect = (node: ts.Node): void => { if (ts.isCallExpression(node)) calls.push(node); ts.forEachChild(node, collect); };
  for (const file of files) { const source = program.getSourceFile(file); if (source !== undefined) collect(source); }
  const sites = forwarders(checker, calls);
  for (const file of files) {
    if (file.startsWith('src/memory/')) continue; // the store boundary is exercised independently by the matrix
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error(`missing production source: ${file}`);
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const writer = writerOf(checker, sites, node);
        const patch = writer === undefined ? undefined : patchAt(node, writer);
        if (writer !== undefined && patch !== undefined) patches(checker, patch, (object) => {
          const state = field(object, 'state');
          if (state === undefined) return;
          const at = `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;
          const from = field(object, 'fromStates');
          if (from === undefined) throw new Error(`${at}: production state write lacks an executable source precondition`);
          if (ts.isExpressionStatement(node.parent) && checker.getTypeAtLocation(node).getProperty('ok') !== undefined) throw new Error(`${at}: production state write drops its Result`);
          moves.push({ kind: writer.kind, from: strings(checker, value(from)), to: strings(checker, value(state)), source: at });
        });
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }
  return moves;
};
