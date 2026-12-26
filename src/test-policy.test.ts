// The repo's own test policy (AGENTS.md "Tests and evals", the owner, 2026-10-20), held by the compiler's reading of
// every test file rather than by review. A test that needs a server or another program is `onHost`; a test that
// only listens on and connects to a Unix socket is `onSocket` (`workers/jail-fixture.ts`). No test is committed run
// alone or switched off: one is left out only on a fact about the machine, by `skipIf`/`runIf` as the file loads or
// by `needs`, which says what is missing in the run's own output.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { type EvalHead, headerOf, policyBreaks } from './test-policy.js';

/** Where a test gets a server or another program from, and by what names. A server listens only once a
 *  `createServer` made it, so the maker is what is read; a client's connect to loopback works in a jail and is not
 *  held. `fork` runs this very runtime and is let through, as a spawn of `process.execPath` and of git are. */
type Starter = { readonly module: RegExp; readonly names: ReadonlySet<string>; readonly what: string };
const PROCESS = 'a process';
const STARTERS: readonly Starter[] = [
  { module: /^(?:net|http|https|http2|tls)$/u, names: new Set(['createServer', 'createSecureServer']), what: 'a server' },
  { module: /^child_process$/u, names: new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']), what: PROCESS },
];

/** git, and this runtime by its own path, run inside a jail: a spawn whose program is either is not held. */
const LET_THROUGH = /^[`'"]*(?:git\b|\$\{process\.execPath\}|process\.execPath\b)/u;
/** `it.skipIf(insideJail())` and `it.runIf(!insideJail())`, read off the condition's text. */
const JAILED = /(?<!!)\binsideJail\(\)/u;
const NOT_JAILED = '!insideJail()';
const CASES: ReadonlySet<string> = new Set(['it', 'test']);
const HOOKS: ReadonlySet<string> = new Set(['beforeAll', 'beforeEach', 'afterAll', 'afterEach']);
const MOCK = /^vi\.(?:mock|doMock)$/u;

/** One test file as the rule reads it: the starters it imports by name or as a namespace, and the names marking a
 *  case — `onHost` or `onSocket` however imported, and a local bound to a hosted `it`. */
type Reading = {
  readonly source: ts.SourceFile;
  readonly nodes: readonly ts.Node[];
  readonly direct: Map<string, Starter>;
  readonly spaces: Map<string, Starter>;
  readonly hosts: Set<string>;
  readonly sockets: Set<string>;
  readonly checker: () => ts.TypeChecker;
};

const descendants = (node: ts.Node): readonly ts.Node[] => {
  const all: ts.Node[] = [];
  const visit = (n: ts.Node): void => {
    all.push(n);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return all;
};

const bare = (spec: string): string => spec.replace(/^node:/u, '');

/** The modules a file swaps for a mock: what it imports from one starts nothing. */
const mockedIn = (nodes: readonly ts.Node[]): ReadonlySet<string> =>
  new Set(nodes.filter(ts.isCallExpression).filter((c) => MOCK.test(c.expression.getText()))
    .map((c) => c.arguments[0]).filter((a): a is ts.StringLiteral => a !== undefined && ts.isStringLiteral(a)).map((a) => bare(a.text)));

/** The name a binding is exported by, whatever the file calls it. */
const exportedAs = (e: ts.ImportSpecifier): string => (e.propertyName ?? e.name).text;

const namedIn = (clause: ts.ImportClause): readonly ts.ImportSpecifier[] =>
  clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];

/** The names a whole module is bound to: its default, and `* as` its namespace. */
const spacesIn = (clause: ts.ImportClause): readonly string[] =>
  [clause.name?.text, clause.namedBindings !== undefined && ts.isNamespaceImport(clause.namedBindings) ? clause.namedBindings.name.text : undefined]
    .filter((n): n is string => n !== undefined);

const bind = (r: Reading, spec: string, clause: ts.ImportClause): void => {
  const named = namedIn(clause);
  for (const e of named) if (exportedAs(e) === 'onHost') r.hosts.add(e.name.text);
  for (const e of named) if (exportedAs(e) === 'onSocket') r.sockets.add(e.name.text);
  const starter = STARTERS.find((s) => s.module.test(bare(spec)));
  if (starter === undefined) return;
  for (const e of named) if (!e.isTypeOnly && starter.names.has(exportedAs(e))) r.direct.set(e.name.text, starter);
  for (const name of spacesIn(clause)) r.spaces.set(name, starter);
};

/** `skipIf(insideJail())` or `runIf(!insideJail())`: a call that keeps what it wraps out of the jail. */
const jailChecked = (e: ts.CallExpression): boolean => {
  if (!ts.isPropertyAccessExpression(e.expression)) return false;
  const how = e.expression.name.text;
  const cond = e.arguments[0]?.getText() ?? '';
  return (how === 'skipIf' && JAILED.test(cond)) || (how === 'runIf' && cond.includes(NOT_JAILED));
};

/** Whether a case, a describe or an alias has one of these markers, or a `skipIf`/`runIf` on the jail. */
const hosted = (e: ts.Expression, hosts: ReadonlySet<string>): boolean => {
  if (ts.isIdentifier(e)) return hosts.has(e.text);
  if (ts.isCallExpression(e) && jailChecked(e)) return true;
  return (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e)) && hosted(e.expression, hosts);
};

const bindAlias = (r: Reading, d: ts.VariableDeclaration): void => {
  if (!ts.isIdentifier(d.name) || d.initializer === undefined) return;
  if (hosted(d.initializer, r.hosts)) r.hosts.add(d.name.text);
  else if (hosted(d.initializer, r.sockets)) r.sockets.add(d.name.text);
};

/** Files a program reads besides the test itself, parsed once: every program here has the same options. */
const parsed = new Map<string, ts.SourceFile | undefined>();

/** Only socket-marked files need types: resolve computed paths and server bindings with the compiler. */
const checkerFor = (source: ts.SourceFile): (() => ts.TypeChecker) => {
  let checker: ts.TypeChecker | undefined;
  return () => {
    if (checker !== undefined) return checker;
    const options: ts.CompilerOptions = { target: ts.ScriptTarget.Latest, module: ts.ModuleKind.NodeNext, types: ['node'], skipLibCheck: true };
    const host = ts.createCompilerHost(options);
    const load = host.getSourceFile.bind(host);
    host.getSourceFile = (file, ...args) => {
      if (file === source.fileName) return source;
      if (!parsed.has(file)) parsed.set(file, load(file, ...args));
      return parsed.get(file);
    };
    checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
    return checker;
  };
};

const read = (file: string, text: string): Reading => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const nodes = descendants(source);
  const r: Reading = { source, nodes, direct: new Map(), spaces: new Map(), hosts: new Set(), sockets: new Set(), checker: checkerFor(source) };
  const mocked = mockedIn(nodes);
  for (const s of source.statements.filter(ts.isImportDeclaration)) {
    const clause = s.importClause;
    if (clause !== undefined && clause.phaseModifier !== ts.SyntaxKind.TypeKeyword && ts.isStringLiteral(s.moduleSpecifier) && !mocked.has(bare(s.moduleSpecifier.text))) bind(r, s.moduleSpecifier.text, clause);
  }
  for (const d of nodes.filter(ts.isVariableDeclaration)) bindAlias(r, d);
  return r;
};

/** The starter a callee names: by the name it was imported as, or as a member of a module imported whole. */
const starterOf = (callee: ts.Expression, r: Reading): Starter | undefined => {
  if (ts.isIdentifier(callee)) return r.direct.get(callee.text);
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return undefined;
  const space = r.spaces.get(callee.expression.text);
  return space?.names.has(callee.name.text) === true ? space : undefined;
};

/** What a call starts, if anything: a server, or a program that is neither git nor this runtime. */
const starts = (call: ts.CallExpression, r: Reading): string | null => {
  const starter = starterOf(call.expression, r);
  if (starter === undefined) return null;
  const first = call.arguments[0];
  const program = first !== undefined && ts.isArrayLiteralExpression(first) ? first.elements[0] : first;
  return starter.what === PROCESS && program !== undefined && LET_THROUGH.test(program.getText()) ? null : starter.what;
};

/** A socket exemption needs a listen on this server, and every such listen must take a string path. */
const unixServer = (call: ts.CallExpression, r: Reading): boolean => {
  const checker = r.checker();
  const binding = ts.isVariableDeclaration(call.parent) ? checker.getSymbolAtLocation(call.parent.name) : undefined;
  const listens = r.nodes.filter(ts.isCallExpression).filter((c) => {
    const callee = c.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'listen') return false;
    return callee.expression === call || (binding !== undefined && checker.getSymbolAtLocation(callee.expression) === binding);
  });
  return listens.length > 0 && listens.every((c) => {
    const path = c.arguments[0];
    if (path === undefined) return false;
    const type = checker.getTypeAtLocation(path);
    return (type.isUnion() ? type.types : [type]).every((t) => (t.flags & ts.TypeFlags.StringLike) !== 0);
  });
};

const rootOf = (e: ts.Expression): string | null =>
  ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) ? rootOf(e.expression) : null;

/** What a call holding a site in its arguments is to vitest: a case, a describe, a hook — or nothing. */
type Role = 'case' | 'describe' | 'hook';
const roleOf = (n: ts.Node, child: ts.Node, r: Reading): Role | null => {
  if (!ts.isCallExpression(n) || !n.arguments.some((a) => a === child)) return null;
  const root = rootOf(n.expression) ?? '';
  if (CASES.has(root) || r.hosts.has(root) || r.sockets.has(root)) return 'case';
  if (root === 'describe') return 'describe';
  return HOOKS.has(root) ? 'hook' : null;
};

/** `if (insideJail()) return;` before the site, in the block that holds it — or `insideJail() || …` to its left,
 *  which a `skipIf` reads before a probe the file runs as it loads. */
const guarded = (n: ts.Node, child: ts.Node): boolean =>
  (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.BarBarToken && n.right === child && JAILED.test(n.left.getText())) ||
  (ts.isBlock(n) && n.statements.slice(0, Math.max(0, n.statements.findIndex((s) => s === child))).some((s) =>
    ts.isIfStatement(s) && JAILED.test(s.expression.getText()) && (ts.isReturnStatement(s.thenStatement) || (ts.isBlock(s.thenStatement) && s.thenStatement.statements.some(ts.isReturnStatement)))));

/** The name a helper declares, when the site sits in its body: its callers are then where the site runs. */
const helperOf = (n: ts.Node): string | null => {
  if (ts.isFunctionDeclaration(n) && n.name !== undefined) return n.name.text;
  const fn = ts.isVariableDeclaration(n) && n.initializer !== undefined && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer));
  return fn && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) ? n.name.text : null;
};

/** Where a site runs: held on the host, in a helper whose callers decide, or loose — at the first unhosted case or
 *  hook it sits in, or at the site itself when it runs as the file loads. */
type Landing = { readonly held: true } | { readonly helper: string; readonly at: ts.Node } | { readonly loose: ts.Node };

/** Whether a node a site climbs through has an allowed marker or keeps the site out of the jail. */
const holds = (n: ts.Node, child: ts.Node, role: Role | null, markers: ReadonlySet<string>): boolean =>
  (role !== null && ts.isCallExpression(n) && hosted(n.expression, markers)) || guarded(n, child);

const land = (site: ts.Node, r: Reading, markers: ReadonlySet<string>): Landing => {
  let passed: ts.Node | null = null;
  for (let child = site, n = site.parent; ; child = n, n = n.parent) {
    if (ts.isSourceFile(n)) return { loose: passed ?? site };
    const role = roleOf(n, child, r);
    if (holds(n, child, role, markers)) return { held: true };
    if (role === 'case' || role === 'hook') passed ??= n;
    const helper = passed === null ? helperOf(n) : null;
    if (helper !== null) return { helper, at: n };
  }
};

/** The declaration of `name` a scope holds itself: a statement of its block or file, or a parameter of its function. */
const declares = (scope: ts.Node, name: string): ts.Node | undefined => {
  const named = (d: ts.NamedDeclaration): boolean => d.name !== undefined && ts.isIdentifier(d.name) && d.name.text === name;
  if (ts.isFunctionLike(scope)) return scope.parameters.find(named);
  if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) return undefined;
  return scope.statements.flatMap((s): readonly ts.NamedDeclaration[] => ts.isVariableStatement(s) ? s.declarationList.declarations : ts.isFunctionDeclaration(s) ? [s] : []).find(named);
};

/** The declaration a name at `n` reads: the nearest scope's own — none when nothing around it declares the name. */
const bindingOf = (n: ts.Node, name: string): ts.Node | undefined => {
  for (let at = n.parent; ; at = at.parent) {
    const d = declares(at, name);
    if (d !== undefined || ts.isSourceFile(at)) return d;
  }
};

/** Whether the file hands the helper declared at `at` out as a property: `{ alive }` or `{ alive: alive }`. */
const handedOut = (name: string, at: ts.Node, r: Reading): boolean =>
  r.nodes.some((n) => ts.isIdentifier(n) && n.text === name && bindingOf(n, name) === at
    && (ts.isShorthandPropertyAssignment(n.parent) || (ts.isPropertyAssignment(n.parent) && n.parent.initializer === n)));

/** Each place a helper is named: by itself, or as the property a stand hands it out by (`s.alive()`) where the file
 *  hands it out — not its own declaration, the shorthand `{ alive }` that hands it out, a key of the same name, a
 *  member of the same name on anything else (`list.push`), or a name another declaration or an import shadows aside
 *  (a case's own `const server = '…'` beside a hosted case's `server` helper), so only a case that calls it is held. */
const callsOf = (name: string, at: ts.Node, r: Reading): readonly ts.Node[] => {
  const handed = handedOut(name, at, r);
  // A name no scope declares is the file's import of it, where it imports one.
  const imported = r.source.statements.filter(ts.isImportDeclaration).some((s) => s.importClause !== undefined
    && [...spacesIn(s.importClause), ...namedIn(s.importClause).map((e) => e.name.text)].includes(name));
  const reads = (n: ts.Identifier): boolean => {
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return handed;
    const binding = bindingOf(n, name);
    return binding === at || (binding === undefined && !imported);
  };
  return r.nodes.filter((n) => ts.isIdentifier(n) && n.text === name && helperOf(n.parent) === null
    && !ts.isShorthandPropertyAssignment(n.parent) && !ts.isPropertySignature(n.parent) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
    && reads(n));
};

type Site = { readonly node: ts.Node; readonly what: string; readonly socketOnly: boolean };

/** Each place in a test file where a server or a program starts without a policy marker, as `file:line what`. */
const unhosted = (file: string, text: string): readonly string[] => {
  const r = read(file, text);
  const sites: Site[] = r.nodes.filter(ts.isCallExpression).flatMap((c) => {
    const what = starts(c, r);
    return what === null ? [] : [{ node: c, what, socketOnly: r.sockets.size > 0 && what !== PROCESS && unixServer(c, r) }];
  });
  const sockets = new Set([...r.hosts, ...r.sockets]);
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const site of sites) {
    const { node, what, socketOnly } = site;
    const l = land(node, r, socketOnly ? sockets : r.hosts);
    if ('loose' in l) out.add(`${file}:${String(r.source.getLineAndCharacterOfPosition(l.loose.getStart(r.source)).line + 1)} ${what}`);
    if ('helper' in l) {
      const key = `${l.helper}@${String(l.at.pos)} ${what} ${socketOnly ? 'socket' : 'host'}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sites.push(...callsOf(l.helper, l.at, r).map((c) => ({ ...site, node: c })));
    }
  }
  return [...out];
};

const MAY_START = /createServer|createSecureServer|child_process/u;

/** What a rule refuses in every test file here; a file is parsed only where the rule's filter finds a line for it. */
const scanned = (may: RegExp, rule: (file: string, text: string) => readonly string[]): readonly string[] =>
  ts.sys.readDirectory('src', ['.ts', '.tsx']).filter((f) => /\.test\.tsx?$/u.test(f)).flatMap((f) => {
    const text = readFileSync(f, 'utf8');
    return may.test(text) ? rule(f, text) : [];
  });

describe('a server or program test needs onHost, or onSocket for only a Unix socket (AGENTS.md)', () => {
  it('refuses a fresh one: a server in a case, a program in a hook, a helper a case calls, one the file starts as it loads', () => {
    const fresh = [
      "import { createServer as serve } from 'node:net';",
      "import { spawnSync } from 'node:child_process';",
      "import { beforeAll, describe, it } from 'vitest';",
      "it('a', () => { serve().listen(0); });",
      "describe('b', () => { beforeAll(() => { spawnSync('sleep', ['1']); }); it('c', () => {}); });",
      'const up = async () => serve();',
      "it('d', async () => { await up(); });",
      "spawnSync('ps');",
      "const stand = () => { const alive = () => spawnSync('ps'); return { alive }; };",
      "it('e', () => { stand(); });",
      "it('f', () => { expect(stand().alive()).toBe(1); });",
      "const has = (tool: string) => spawnSync(tool).status === 0;",
      "it.skipIf(!has('cargo') || insideJail())('g', () => {});",
      "it('h', () => { serve().listen('/tmp/s.sock'); });",
      "const keep = () => { const live = () => spawnSync('ps'); return { live: live }; };",
      "it('i', () => { keep().live(); });",
    ].join('\n');
    expect(unhosted('a.test.ts', fresh)).toEqual(['a.test.ts:4 a server', 'a.test.ts:5 a process', 'a.test.ts:8 a process', 'a.test.ts:14 a server', 'a.test.ts:7 a server', 'a.test.ts:11 a process', 'a.test.ts:13 a process', 'a.test.ts:16 a process']);
  });

  it('refuses onSocket for programs, TCP listeners and servers without a verified string path', () => {
    const unsafe = [
      "import { createServer } from 'node:net';",
      "import { spawn, execFileSync } from 'node:child_process';",
      "import { onSocket, onSocket as socket } from './jail-fixture.js';",
      "onSocket('a', () => { spawn('ps'); });",
      "socket('b', () => { createServer().listen(8080); });",
      'const sockets = socket.each([1]);',
      "sockets('c', () => { const server = createServer(); server.listen(8080); });",
      "onSocket('d', () => { createServer(); });",
      "const mixed = () => { const server = createServer(); server.listen('/tmp/s.sock'); execFileSync('ps'); };",
      "onSocket('e', mixed);",
      'const uncertain = (path: string | number) => createServer().listen(path);',
      "onSocket('f', () => { uncertain(8080); });",
      "socket('g', () => { const server = createServer(); server.listen('/tmp/s.sock'); server.listen(8080); });",
      "socket('h', () => { const server = createServer(); const path = 8080; server.listen(path); });",
      "onSocket('i', () => { createServer().listen(missing); });",
      "const both = () => { createServer().listen('/tmp/s.sock'); createServer().listen(8080); };",
      "onSocket('j', both);",
    ].join('\n');
    expect(unhosted('unsafe.test.ts', unsafe)).toEqual([
      'unsafe.test.ts:4 a process', 'unsafe.test.ts:5 a server', 'unsafe.test.ts:7 a server', 'unsafe.test.ts:8 a server',
      'unsafe.test.ts:13 a server', 'unsafe.test.ts:14 a server', 'unsafe.test.ts:15 a server',
      'unsafe.test.ts:10 a process', 'unsafe.test.ts:12 a server', 'unsafe.test.ts:17 a server',
    ]);
  });

  it('lets through onHost, onSocket, a hosted describe or alias, a jail guard or a jail check first, a mocked module, git, this runtime and a client', () => {
    const held = [
      "import * as net from 'node:net';",
      "import { execFileSync, spawn } from 'node:child_process';",
      "import { onHost as host, onSocket, onSocket as socket, insideJail } from './jail-fixture.js';",
      "import { join } from 'node:path';",
      "vi.mock('node:http');",
      "import { createServer } from 'node:http';",
      "host('a', () => { net.createServer(); spawn('ps'); });",
      "describe.skipIf(insideJail())('b', () => { it('c', () => { spawn('sleep'); }); });",
      'const hosted = it.runIf(!insideJail());',
      "hosted('d', () => { spawn('ps'); });",
      "it('e', () => { if (insideJail()) return; spawn('ps'); });",
      "it('f', () => { createServer(); net.connect(1); execFileSync('git', ['status']); spawn(process.execPath, ['-e', '1']); });",
      'it(\'g\', () => { spawn(`"${process.execPath}" -e 1`); });',
      "const has = (tool: string) => execFileSync(tool).length > 0;",
      "it.skipIf(insideJail() || !has('cargo'))('h', () => {});",
      "onSocket('i', () => { net.createServer().listen('/tmp/s.sock'); net.connect('/tmp/s.sock'); });",
      "socket('j', () => { const path = join('/tmp', 's.sock'); const server = net.createServer(); server.listen(path); });",
      'const sockets = socket.each([1]);',
      'sockets(\'k\', () => { net.createServer().listen(`/tmp/s${1}.sock`); });',
      // jail.test.ts, 2026-10-29: a hosted case's `server` helper, and another case's own string of that name.
      "it.skipIf(insideJail())('l', () => { const server = () => net.createServer(); server(); });",
      "it('m', () => { const server = '(global-name)'; expect(server).toBe('(global-name)'); });",
      // A key of the same name as a hosted case's helper names no helper.
      "it.each([{ server: 'a' }])('n $server', () => {});",
      // A member of that name on a value the helper was never handed out on, and an import the helper shadows aside.
      "it.skipIf(insideJail())('o', () => { const push = () => spawn('ps'); push(); });",
      "it('p', () => { const list: number[] = []; list.push(1); });",
      "it.skipIf(insideJail())('q', () => { const execFileSync = () => spawn('ps'); execFileSync(); });",
    ].join('\n');
    expect(unhosted('b.test.ts', held)).toEqual([]);
  });

  // A scan of every test file, near-picked for each changed one: 28 s under load at 23:18 on 2026-10-27.
  it('holds every test file here', { timeout: 120_000 }, () => {
    expect(scanned(MAY_START, unhosted)).toEqual([]);
  });
});

/** How vitest runs a test alone or leaves it out, as a member of a builder or as an option of its call. */
const OFF: ReadonlySet<string> = new Set(['only', 'skip', 'todo']);
const CONDITIONAL: ReadonlySet<string> = new Set(['skipIf', 'runIf']);
/** What vitest builds tests and suites with, by the names it exports them under. */
const BUILDERS: ReadonlySet<string> = new Set([...CASES, 'describe', 'suite', 'bench']);
/** A test helper's module: where a builder with a condition already on it comes from, and the one skip that says why. */
const FIXTURE = /(?:^|[/-])fixture\.js$/u;
const NEEDS = 'needs';
/** Lines worth parsing a file for: a member, a quoted key, an option or a binding of one of the words, or the helper
 *  called or imported. It only saves the parse of files with none; the cases below hold it to what the parse refuses. */
const MAY_SWITCH_OFF = /\.\s*(?:only|skip|todo|skipIf|runIf)\b|\[\s*['"`](?:only|skip|todo|skipIf|runIf)\b|\b(?:only|skip|todo)\b['"`]?\s*[:=}),(]|\bneeds\s*(?:[,}(]|as\b)/u;

/** The names a test file builds tests with: vitest's builders, `onHost` and `onSocket`, and a name bound to one;
 *  `lent` are the names a fixture module lends it, and `needs` the helper however it was imported. */
type Names = { readonly builders: ReadonlySet<string>; readonly lent: ReadonlySet<string>; readonly needs: ReadonlySet<string> };
/** The name a declaration binds to a builder: `const each = it.each([1])`. */
const boundTo = (d: ts.VariableDeclaration, builders: ReadonlySet<string>): string | null =>
  ts.isIdentifier(d.name) && d.initializer !== undefined && builders.has(rootOf(d.initializer) ?? '') ? d.name.text : null;

const namesOf = (r: Reading): Names => {
  const imported = r.source.statements.filter(ts.isImportDeclaration).flatMap((s) => {
    const from = ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : '';
    return (s.importClause === undefined ? [] : namedIn(s.importClause)).map((e) => ({ from, as: exportedAs(e), name: e.name.text }));
  });
  const named = (keep: (i: { readonly from: string; readonly as: string }) => boolean): Set<string> => new Set(imported.filter(keep).map((i) => i.name));
  const builders = new Set([...r.hosts, ...r.sockets, ...named((i) => i.from === 'vitest' && BUILDERS.has(i.as))]);
  // A name bound to a builder is one too, and so is a name bound to that.
  for (let before = -1; before !== builders.size; ) {
    before = builders.size;
    for (const name of r.nodes.filter(ts.isVariableDeclaration).map((d) => boundTo(d, builders))) if (name !== null) builders.add(name);
  }
  return { builders, lent: named((i) => FIXTURE.test(i.from) && i.as !== NEEDS), needs: named((i) => FIXTURE.test(i.from) && i.as === NEEDS) };
};

/** A name an expression reads, as opposed to the member it takes off one. */
const reads = (n: ts.Node): n is ts.Identifier => ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n);

/** Whether an expression reads nothing about the machine: no name in it but ones this file binds to such an
 *  expression — `skipIf(true)`, `runIf(OFF)` under `const OFF = false`. A skip on one is a `.skip` spelled longer. */
const readsNothing = (e: ts.Node | undefined, seen: Set<ts.Node> = new Set()): boolean => {
  if (e === undefined) return true;
  const constant = (n: ts.Identifier): boolean => {
    const d = n.text === 'undefined' ? undefined : bindingOf(n, n.text);
    if (d === undefined) return n.text === 'undefined';
    if (!ts.isVariableDeclaration(d) || seen.has(d)) return false;
    seen.add(d);
    return readsNothing(d.initializer, seen);
  };
  return [e, ...descendants(e)].filter(reads).every(constant);
};

/** The member a call or an access names: `it.skip`, `it['skip']`. */
const memberOf = (n: ts.Node): { readonly on: ts.Expression; readonly name: string } | null => {
  if (ts.isPropertyAccessExpression(n)) return { on: n.expression, name: n.name.text };
  return ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ? { on: n.expression, name: n.argumentExpression.text } : null;
};

const keyOf = (p: ts.ObjectLiteralElementLike | ts.BindingElement): string => {
  const name = ts.isBindingElement(p) ? (p.propertyName ?? p.name) : p.name;
  return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : '';
};

/** The member taken off a builder or off a name a fixture lends. */
const builderMember = (n: ts.Node, names: Names): string | null => {
  const member = memberOf(n);
  const root = member === null ? '' : rootOf(member.on) ?? '';
  return names.builders.has(root) || names.lent.has(root) ? member?.name ?? null : null;
};

/** A member that runs a test alone or leaves it out; and a `skipIf` or `runIf` whose condition reads nothing. */
const offMember = (n: ts.Node, names: Names): string | null => {
  const member = builderMember(n, names);
  if (member === null) return null;
  if (OFF.has(member)) return `.${member}`;
  const call = n.parent;
  const conditional = CONDITIONAL.has(member) && ts.isCallExpression(call) && call.expression === n;
  return conditional && readsNothing(call.arguments[0]) ? `.${member} on a condition that reads nothing` : null;
};

/** `it('…', { skip: true }, …)`: the same three as an option of a builder's call. */
const offOptions = (n: ts.Node, names: Names): readonly string[] => {
  if (!ts.isCallExpression(n) || !names.builders.has(rootOf(n.expression) ?? '')) return [];
  return n.arguments.filter(ts.isObjectLiteralExpression).flatMap((o) => o.properties.map(keyOf)).filter((k) => OFF.has(k)).map((k) => `{ ${k} }`);
};

/** The callback a node is the first parameter of. */
const callbackOf = (n: ts.Node): ts.ArrowFunction | ts.FunctionExpression | null => {
  if (!ts.isParameter(n)) return null;
  const fn = n.parent;
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters[0] === n ? fn : null;
};

/** The function a parameter is the context of: the first one of a callback a builder or a hook was handed. */
const contextOf = (n: ts.Node, names: Names): ts.ArrowFunction | ts.FunctionExpression | null => {
  const fn = callbackOf(n);
  const call = fn?.parent;
  const root = call !== undefined && ts.isCallExpression(call) ? rootOf(call.expression) ?? '' : '';
  return fn !== null && (names.builders.has(root) || HOOKS.has(root)) ? fn : null;
};

/** A case's own skip, taken off its context — `ctx.skip()`, `({ skip })` — in place of the helper that says why. */
const offContext = (n: ts.Node, names: Names): string | null => {
  const fn = contextOf(n, names);
  if (fn === null) return null;
  const [param] = fn.parameters;
  if (param === undefined) return null;
  const skips = (d: ts.Node): boolean => {
    const m = memberOf(d);
    return m?.name === 'skip' && ts.isIdentifier(m.on) && bindingOf(m.on, m.on.text) === param;
  };
  const taken = ts.isObjectBindingPattern(param.name) ? param.name.elements.some((e) => keyOf(e) === 'skip') : descendants(fn.body).some(skips);
  return taken ? 'a skip taken off the context' : null;
};

/** What a fact of the helper's is named by, and what it reads: `'a Keychain': unlocked`, or `{ darwin }`. */
const factOf = (p: ts.ObjectLiteralElementLike): { readonly words: string | null; readonly value: ts.Node } | null => {
  if (ts.isShorthandPropertyAssignment(p)) return { words: p.name.text, value: p.name };
  if (!ts.isPropertyAssignment(p)) return null;
  // A computed name is words made as the case runs; the helper itself refuses an empty one.
  return { words: ts.isComputedPropertyName(p.name) ? null : keyOf(p), value: p.initializer };
};

/** The helper's own call with no words to say, or on a fact that reads nothing. */
const offNeeds = (n: ts.Node, names: Names): string | null => {
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !names.needs.has(n.expression.text)) return null;
  const given = n.arguments[1];
  const facts = given !== undefined && ts.isObjectLiteralExpression(given) ? given.properties.map(factOf) : [];
  if (facts.length === 0 || facts.some((f) => f === null || f.words?.trim() === '')) return 'needs with no words for what is missing';
  return facts.some((f) => f !== null && readsNothing(f.value)) ? 'needs on a fact that reads nothing' : null;
};

/** Each place a test file runs a test alone or leaves one out with no reason a run can say, as `file:line what`. */
const switchedOff = (file: string, text: string): readonly string[] => {
  const r = read(file, text);
  const names = namesOf(r);
  const at = (n: ts.Node): string => `${file}:${String(r.source.getLineAndCharacterOfPosition(n.getStart(r.source)).line + 1)}`;
  return r.nodes.flatMap((n) => [offMember(n, names), ...offOptions(n, names), offContext(n, names), offNeeds(n, names)].filter((what) => what !== null).map((what) => `${at(n)} ${what}`));
};

/** What the parse refuses in a case's source, each on a line the scan's filter would have had the file parsed for;
 *  the helper under another name is found by the line that imports it. */
const refusedIn = (file: string, text: string): readonly string[] => {
  const refused = switchedOff(file, text);
  const lines = text.split('\n');
  const helper = lines.find((l) => l.startsWith('import ') && l.includes(NEEDS)) ?? '';
  expect(refused.filter((r) => !MAY_SWITCH_OFF.test(r.includes(' needs ') ? helper : lines[Number(/:(\d+) /u.exec(r)?.[1]) - 1] ?? ''))).toEqual([]);
  return refused;
};

describe('a test is never run alone, and one left out says what the machine lacks (AGENTS.md)', () => {
  it('holds every test file here', { timeout: 120_000 }, () => {
    expect(scanned(MAY_SWITCH_OFF, switchedOff), 'a test is left out only on a fact about the machine: skipIf/runIf as the file loads, or needs() from workers/jail-fixture.ts').toEqual([]);
  });

  it('refuses .only, .skip and .todo as a member, a quoted key or an option, on a builder, an alias or a fixture’s', () => {
    const off = [
      "import { describe, it, test as spec, bench } from 'vitest';",
      "import { onHost, hostOnly } from './jail-fixture.js';",
      "it.only('a', () => {});",
      "describe.skip('b', () => { it('c', () => {}); });",
      "spec.todo('d');",
      "it['skip']('e', () => {});",
      "(process.platform === 'darwin' ? onHost : it.skip)('f', () => {});",
      "const each = it.each([1]);",
      "each.only('g', () => {});",
      "hostOnly.skip('h', () => {});",
      "it('i', { skip: true }, () => {});",
      "describe('j', { 'only': true }, () => {});",
      "bench.todo('k');",
      "it.concurrent.only('l', () => {});",
      "it('m', { todo() { return true; } }, () => {});",
    ].join('\n');
    expect(refusedIn('off.test.ts', off)).toEqual([
      'off.test.ts:3 .only', 'off.test.ts:4 .skip', 'off.test.ts:5 .todo', 'off.test.ts:6 .skip', 'off.test.ts:7 .skip', 'off.test.ts:9 .only',
      'off.test.ts:10 .skip', 'off.test.ts:11 { skip }', 'off.test.ts:12 { only }', 'off.test.ts:13 .todo', 'off.test.ts:14 .only', 'off.test.ts:15 { todo }',
    ]);
  });

  it('refuses a condition that reads nothing, a skip taken off the context, and the helper with no words or no fact', () => {
    const disguised = [
      "import { beforeEach, describe, it } from 'vitest';",
      "import { needs as lacks, onHost } from './jail-fixture.js';",
      'const OFF = true;',
      'const never = (): boolean => false;',
      "it.skipIf(true)('a', () => {});",
      "describe.runIf(!OFF)('b', () => {});",
      "onHost.runIf(never())('c', () => {});",
      "it.runIf(undefined)('d', () => {});",
      "it('e', (ctx) => { ctx.skip(); });",
      "onHost('f', async ({ skip }) => { skip(); });",
      "it('g', ({ skip: leave }) => { leave(); });",
      "beforeEach((ctx) => { ctx['skip']('later'); });",
      "it('h', (ctx) => { lacks(ctx, { ' ': process.platform === 'darwin' }); });",
      "it('i', (ctx) => { lacks(ctx, { 'a thing': process.arch === 'arm64', 'another': !OFF }); });",
      "it['runIf'](false)('j', () => {});",
      "it('k', ({ skip = () => {} }) => { skip(); });",
      "it('l', (ctx) => { lacks(ctx, {}); });",
      "it('m', (ctx) => { lacks(ctx, { ...facts }); });",
      "it('n', (ctx) => { lacks(ctx, facts); });",
      "it('o', (ctx) => { const OFF = false; lacks(ctx, { OFF }); });",
    ].join('\n');
    expect(refusedIn('disguised.test.ts', disguised)).toEqual([
      'disguised.test.ts:5 .skipIf on a condition that reads nothing', 'disguised.test.ts:6 .runIf on a condition that reads nothing',
      'disguised.test.ts:7 .runIf on a condition that reads nothing', 'disguised.test.ts:8 .runIf on a condition that reads nothing',
      'disguised.test.ts:9 a skip taken off the context', 'disguised.test.ts:10 a skip taken off the context', 'disguised.test.ts:11 a skip taken off the context',
      'disguised.test.ts:12 a skip taken off the context', 'disguised.test.ts:13 needs with no words for what is missing', 'disguised.test.ts:14 needs on a fact that reads nothing',
      'disguised.test.ts:15 .runIf on a condition that reads nothing', 'disguised.test.ts:16 a skip taken off the context',
      'disguised.test.ts:17 needs with no words for what is missing', 'disguised.test.ts:18 needs with no words for what is missing',
      'disguised.test.ts:19 needs with no words for what is missing', 'disguised.test.ts:20 needs on a fact that reads nothing',
    ]);
  });

  it('lets through a condition on the machine, the helper with its words and a fact, and the same words on anything else', () => {
    const kept = [
      "import { describe, expect, it } from 'vitest';",
      "import { existsSync } from 'node:fs';",
      "import { insideJail, needs, onHost } from './jail-fixture.js';",
      "import { startTips } from './first-tips.js';",
      "const darwin = process.platform === 'darwin';",
      "const has = (tool: string): boolean => existsSync(`/usr/bin/${tool}`);",
      "it.runIf(darwin)('a', () => {});",
      "describe.skipIf(insideJail() || !has('ffmpeg'))('b', () => { it('c', () => {}); });",
      "it.runIf(process.platform === 'darwin' && !insideJail())('d', () => {});",
      "const hostOnly = describe.skipIf(insideJail());",
      "hostOnly('e', () => {});",
      "onHost('f', async (ctx) => { needs(ctx, { 'an unlocked Keychain': await unlocked() }); });",
      "it('g', (ctx) => { const { arch } = process; needs(ctx, { arch: arch === 'arm64', [`Codex ${VERSION}`]: CI || found() }); expect(ctx.task.name).toBe('g'); });",
      "it('h', () => { const d = { skip: (ms: number) => ms, only: 1 }; d.skip(5); expect(d).toEqual({ skip: d.skip, only: 1 }); });",
      "it('i', () => { startTips({ skip: () => false }); expect(['tour.skip']).toHaveLength(1); });",
      "it.each([{ only: true, todo: 'x' }])('j', (row) => { expect(row.only).toBe(true); });",
      "it('k', { timeout: 5 }, () => {});",
    ].join('\n');
    expect(refusedIn('kept.test.ts', kept)).toEqual([]);
  });
});

/** **Git as a folder stands is for the developer's own folder.** These run git wherever they are pointed, reading that
 *  folder's own `.git` and config: the two shared runners, the name one is exported again by, and any process whose
 *  program is `git`. A tree a worker writes is read through `daemonGit` (`workers/daemon-git.ts`) or inside its jail. */
const PLAIN_RUNNERS: ReadonlyMap<string, string> = new Map([['src/core/git-output.ts', 'git'], ['src/workers/worktree.ts', 'gitIn'], ['src/harness/results.ts', 'git']]);
/** Where each file's count is written: beside the door, in the one folder whose files may name a vendor, as file names do. */
const PLAIN_GIT = 'src/workers/plain-git.json';
const plainCounts = z.record(z.string(), z.number().int().positive());

/** The module a relative import names, as a source path. */
const importedFile = (from: string, spec: string): string => normalize(join(dirname(from), spec)).replace(/\.js$/u, '.ts');

/** The names a file binds to a plain runner. */
const plainNames = (source: ts.SourceFile): ReadonlySet<string> =>
  new Set(source.statements.filter(ts.isImportDeclaration).flatMap((s) => {
    const runner = ts.isStringLiteral(s.moduleSpecifier) ? PLAIN_RUNNERS.get(importedFile(source.fileName, s.moduleSpecifier.text)) : undefined;
    return runner === undefined || s.importClause === undefined ? [] : namedIn(s.importClause).filter((e) => !e.isTypeOnly && exportedAs(e) === runner).map((e) => e.name.text);
  }));

/** A name read as a value: not the member of something else, a key, or its own import. */
const readAsValue = (n: ts.Identifier): boolean => {
  const p = n.parent;
  if (ts.isImportSpecifier(p) || (ts.isPropertyAccessExpression(p) && p.name === n)) return false;
  return !((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isBindingElement(p)) && p.name === n && !ts.isShorthandPropertyAssignment(p));
};

/** A process started by name whose program is `git`. */
const startsGit = (n: ts.Node): boolean => {
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false;
  const program = n.arguments[0];
  return program !== undefined && ts.isStringLiteralLike(program) && program.text === 'git';
};

/** Whether a name at `n` is the file's own top-level one, or one it imports: no scope nearer than the file declares it. */
const filesOwn = (n: ts.Identifier): boolean => {
  const d = bindingOf(n, n.text);
  return d === undefined || (d !== n.parent && ts.isSourceFile(d.parent.parent.parent));
};

/** How many times a file uses git as a folder stands: each use of a plain runner — one it imports, or its own where it
 *  is the file that makes one — and each `git` it starts itself. */
const plainGitIn = (file: string, text: string): number => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Set([...plainNames(source), ...[PLAIN_RUNNERS.get(file)].filter((made) => made !== undefined)]);
  return descendants(source).filter((n) => startsGit(n) || (ts.isIdentifier(n) && names.has(n.text) && readAsValue(n) && filesOwn(n))).length;
};

/** Product files: not a test, a test's fixture, or an eval, which make repos of their own to run in. */
const PRODUCT = (file: string): boolean => /\.tsx?$/u.test(file) && !/(?:\.test\.tsx?|fixture\.ts)$/u.test(file) && !file.startsWith('src/evals/');

describe('git in a tree a worker writes goes through daemonGit (workers/daemon-git.ts)', () => {
  it('counts a use of a plain runner and a git started by name, and nothing that only shares the name', () => {
    const uses = [
      "import { git, saidBy } from './git-output.js';",
      "import { daemonGit } from '../workers/daemon-git.js';",
      "const a = await git(repo, ['status']);",
      'const b = cut(git, repo);',
      "const c = await execOff('git', ['-C', dir, 'status']);",
      "const d = await daemonGit(dir, ['status']);",
      'const e = (git: Runner) => git(dir, []);',
      "const f = { git: 1 }.git + jail.wrap('git', []).args.length;",
    ].join('\n');
    expect(plainGitIn('src/core/a.ts', uses)).toBe(3);
    expect(plainGitIn('src/harness/a.ts', "import { gitIn } from '../workers/worktree.js';\nexport { gitIn };\nvoid gitIn(at, []);")).toBe(2);
    expect(plainGitIn('src/harness/a.ts', "import { git } from './throwaway.js';\nvoid git(at, []);")).toBe(0);
    // The file that makes a runner: its own uses of it count, its declaration does not.
    expect(plainGitIn('src/workers/worktree.ts', "export const gitIn = (repo: string) => execOff('git', ['-C', repo]);\nconst a = gitIn(at);")).toBe(2);
  });

  it('holds every product file to its count: a new use is a tree to vouch for, or a call to move behind daemonGit', { timeout: 120_000 }, () => {
    const now = Object.fromEntries(ts.sys.readDirectory('src', ['.ts', '.tsx']).filter(PRODUCT).map((f) => [f, readFileSync(f, 'utf8')] as const).filter(([, text]) => text.includes('git')).map(([f, text]) => [f, plainGitIn(f, text)] as const).filter(([, n]) => n > 0));
    const kept = plainCounts.parse(JSON.parse(readFileSync(PLAIN_GIT, 'utf8')));
    const differing = (keep: (n: number, k: number) => boolean): readonly string[] =>
      [...new Set([...Object.keys(now), ...Object.keys(kept)])].sort().flatMap((f) => (keep(now[f] ?? 0, kept[f] ?? 0) ? [`${f}: ${String(now[f] ?? 0)} (${PLAIN_GIT} says ${String(kept[f] ?? 0)})`] : []));
    expect(differing((n, k) => n > k), 'git run as a folder stands: where a worker can write that folder, use daemonGit or run it inside the jail; where it is the developer’s own, write the new count').toEqual([]);
    expect(differing((n, k) => n < k), 'fewer than the count says: write the new count there').toEqual([]);
  });
});

const FLOW = '// User flow: the developer does a thing end to end.\n// E1 — what it gates.';
/** A CI workflow that runs the CI set and nothing else. */
const CI = '      - run: npm run eval:ci';

/** An evals.sh whose CI set is `evals`, each with a reason unless `bare` names it. */
const script = (evals: readonly string[], bare: readonly string[] = []): string =>
  ['# The CI set:', ...evals.filter((e) => !bare.includes(e)).map((e) => `# ${e}: a flow no unit test holds`), `CI_EVALS="${evals.join(' ')}"`, 'MORE_EVALS="e900"'].join('\n');
const heads = (names: readonly string[], header = FLOW): readonly EvalHead[] => names.map((name) => ({ name, header }));
const numbered = (n: number): readonly string[] => Array.from({ length: n }, (_, i) => `e${String(i + 1)}`);

describe('the test policy', () => {
  it('keeps a CI set of 20 with a reason and a flow header each', () => {
    expect(policyBreaks(script(numbered(20)), CI, heads(numbered(20)))).toEqual([]);
  });

  it('refuses a CI list over 20', () => {
    expect(policyBreaks(script(numbered(21)), CI, heads(numbered(21)))).toEqual(['CI runs 21 evals (CI_EVALS), at most 20: move the rest to MORE_EVALS']);
  });

  it('counts every set the workflow runs toward the 20, and wants a reason for each eval in them', () => {
    const both = `${script(numbered(19))}\n# The stopwatch set:\nTIMING_EVALS="e7r e22"`;
    const timing = `${CI}\n      - run: npm run eval:timing`;
    expect(policyBreaks(both, timing, heads([...numbered(19), 'e7r', 'e22']))).toEqual([
      'CI runs 21 evals (CI_EVALS + TIMING_EVALS), at most 20: move the rest to MORE_EVALS',
      'e7r is in TIMING_EVALS with no "# e7r: why" line above it',
      'e22 is in TIMING_EVALS with no "# e22: why" line above it',
    ]);
    // The same set on demand, or only named in a comment, is not run by CI.
    expect(policyBreaks(both, `${CI}\n      # once: npm run eval:timing`, heads([...numbered(19), 'e7r', 'e22']))).toEqual([]);
    expect(policyBreaks(both, `${CI}\n      - run: scripts/evals.sh scale`, heads(numbered(19)))).toEqual([
      'CI runs the scale set and scripts/evals.sh has no SCALE_EVALS="…" line',
    ]);
  });

  it('refuses a CI eval with no reason, or a reason with no words', () => {
    expect(policyBreaks(script(['e1', 'e2'], ['e2']), CI, heads(['e1', 'e2']))).toEqual(['e2 is in CI_EVALS with no "# e2: why" line above it']);
    expect(policyBreaks('# e1:\nCI_EVALS="e1"', CI, heads(['e1']))).toEqual(['e1 is in CI_EVALS with no "# e1: why" line above it']);
    // A reason only counts in the comment run straight above the list.
    expect(policyBreaks('# e1: a flow\n\nCI_EVALS="e1"', CI, heads(['e1']))).toEqual(['e1 is in CI_EVALS with no "# e1: why" line above it']);
  });

  it('refuses a reason for an eval CI does not run, a CI eval with no entry, and a script with no CI list', () => {
    expect(policyBreaks('# e1: a flow\n# e7: gone\nCI_EVALS="e1"', CI, heads(['e1']))).toEqual(['"# e7:" gives a reason for an eval CI_EVALS does not run']);
    expect(policyBreaks(script(['e1', 'e2']), CI, heads(['e1']))).toEqual(['e2 is in CI_EVALS and has no src/evals/e2/run.ts']);
    expect(policyBreaks('MORE_EVALS="e1"', CI, heads(['e1']))).toEqual(['CI runs the ci set and scripts/evals.sh has no CI_EVALS="…" line']);
  });

  it('refuses a CI eval, or one numbered above e171, with no "// User flow:" header', () => {
    const bare = [...heads(['e1']), ...heads(['e171', 'e172', 'e180b', 'e9'], '// E — no flow named')];
    expect(policyBreaks(script(['e1', 'e9']), CI, bare)).toEqual([
      'src/evals/e172 has no "// User flow:" line in its header (numbered above e171)',
      'src/evals/e180b has no "// User flow:" line in its header (numbered above e171)',
      'src/evals/e9 has no "// User flow:" line in its header (a CI eval)',
    ]);
  });

  it('reads the header as the comment lines the entry opens with, not a comment after its imports', () => {
    expect(headerOf(`${FLOW}\nimport x from 'y';\n// later`)).toBe(FLOW);
    const late = headerOf(`// E9 — what it gates.\nimport x from 'y';\n// User flow: too late.`);
    expect(policyBreaks(script(['e9']), CI, [{ name: 'e9', header: late }])).toEqual(['src/evals/e9 has no "// User flow:" line in its header (a CI eval)']);
  });
});

// Never truncate silently (AGENTS.md). `src/clients` is the doors to readers outside Briefy — Telegram, Slack, an MCP
// host, a script on `briefy say` — so a text or a list cut there to a length fixed in the code leaves the process short
// with nobody told. Such a cut goes through `core/fit.ts`, which says what was left out or sends every part. A cut at
// a place found in the text itself (`line.slice(0, at)`) is reading, not shortening, and is let through.
const CUTTERS: ReadonlySet<string> = new Set(['slice', 'substring', 'substr']);

/** The name a declaration gives a fixed number or a table of them, `as const` or not. */
const fixedName = (d: ts.VariableDeclaration): readonly string[] => {
  const made = d.initializer !== undefined && ts.isAsExpression(d.initializer) ? d.initializer.expression : d.initializer;
  return ts.isIdentifier(d.name) && made !== undefined && (ts.isNumericLiteral(made) || ts.isObjectLiteralExpression(made)) ? [d.name.text] : [];
};

/** The module's own names for a fixed number or a table of them, and every name it imports. */
const fixedNames = (source: ts.SourceFile): ReadonlySet<string> => new Set([
  ...source.statements.filter(ts.isImportDeclaration).flatMap((s) => (s.importClause === undefined ? [] : namedIn(s.importClause).map((e) => e.name.text))),
  ...source.statements.filter(ts.isVariableStatement).filter((s) => (s.declarationList.flags & ts.NodeFlags.Const) !== 0).flatMap((s) => s.declarationList.declarations.flatMap(fixedName)),
]);

/** Whether a length was fixed when the code was written: a number, a constant of the module, or a field of a table. */
const fixedLength = (e: ts.Expression, fixed: ReadonlySet<string>): boolean =>
  ts.isNumericLiteral(e) || (ts.isIdentifier(e) && fixed.has(e.text)) || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && fixed.has(e.expression.text));

/** `x.slice(0, N)`, `x.substring(0, N)`, `x.substr(0, N)` and `x.slice(-N)` with a fixed `N`: the head or the tail of
 *  a text or a list, kept to a length the code chose. */
const tailKept = (only: ts.Expression, fixed: ReadonlySet<string>): boolean =>
  ts.isPrefixUnaryExpression(only) && only.operator === ts.SyntaxKind.MinusToken && fixedLength(only.operand, fixed);
const fixedCut = (n: ts.Node, fixed: ReadonlySet<string>): boolean => {
  if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || !CUTTERS.has(n.expression.name.text)) return false;
  const [first, second] = n.arguments;
  if (first === undefined) return false;
  return second === undefined ? n.expression.name.text === 'slice' && tailKept(first, fixed) : ts.isNumericLiteral(first) && first.text === '0' && fixedLength(second, fixed);
};

const silentCuts = (file: string, text: string): readonly string[] => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const fixed = fixedNames(source);
  return descendants(source).filter((n) => fixedCut(n, fixed)).map((n) => `${file}:${String(source.getLineAndCharacterOfPosition(n.getStart()).line + 1)}: ${n.getText()} cuts to a fixed length — go through core/fit.ts, which says what was left out (fitted, pageOf, firstOf) or sends every part (partsOf)`);
};

describe('a door to an outside reader cuts nothing to a fixed length on its own (AGENTS.md: never truncate silently)', () => {
  it('refuses a text or a list kept to a constant, a number, a table\'s field or an imported budget — its head or its tail', () => {
    const cut = [
      "import { GOAL, CAP } from '../core/budgets.js';",
      'const MAX_TEXT = 3500;',
      'const LIMITS = { rows: 30 } as const;',
      'export const a = (text: string): string => text.slice(0, MAX_TEXT);',
      'export const b = (text: string): string => text.substring(0, 200);',
      'export const c = (rows: readonly string[]): readonly string[] => rows.slice(-LIMITS.rows);',
      'export const d = (text: string): string => text.substr(0, GOAL.textChars);',
      'export const e = (text: string): string => `${text.slice(0, CAP)}…`;',
    ].join('\n');
    expect(silentCuts('src/clients/door.ts', cut).map((line) => line.split(' cuts to')[0])).toEqual([
      'src/clients/door.ts:4: text.slice(0, MAX_TEXT)', 'src/clients/door.ts:5: text.substring(0, 200)', 'src/clients/door.ts:6: rows.slice(-LIMITS.rows)', 'src/clients/door.ts:7: text.substr(0, GOAL.textChars)', 'src/clients/door.ts:8: text.slice(0, CAP)',
    ]);
  });

  it('lets through the shared helper, a cut at a place found in the text, and a text with its last character taken off', () => {
    const held = [
      "import { fitted, pageOf, partsOf } from '../core/fit.js';",
      'const MAX_TEXT = 4096;',
      'export const a = (text: string): readonly string[] => partsOf(text, MAX_TEXT);',
      "export const b = (text: string): string => fitted(text, MAX_TEXT, () => 'the rest is in Briefy');",
      'export const c = (rows: readonly string[], from: number): unknown => pageOf(rows, from, 30);',
      "export const d = (data: string): string => data.slice(0, data.indexOf('|'));",
      'export const e = (line: string, at: number): string => line.slice(0, at);',
      'export const f = (typed: string): string => typed.slice(0, -1);',
      'export const g = (args: readonly string[]): readonly string[] => args.slice(2);',
    ].join('\n');
    expect(silentCuts('src/clients/door.ts', held)).toEqual([]);
  });

  it('holds every door in src/clients', () => {
    const doors = ts.sys.readDirectory('src/clients', ['.ts', '.tsx']).filter((f) => !/\.test\.tsx?$/u.test(f));
    expect(doors.length).toBeGreaterThan(0);
    expect(doors.flatMap((f) => silentCuts(f, readFileSync(f, 'utf8')))).toEqual([]);
  });
});

// A file written in place is half a file to whoever reads it mid-write, and to the next start after a crash or a full
// disk. Product code writes a file it will read again through `core/paths.ts` (`writeOwnerOnly`, `writeWhole`), which
// replaces it whole. Every other write is counted here, file by file, against `direct-writes.json` (the worker adapters'
// folder keeps its own, as only its file names may name a vendor): a count that rises
// fails, and one that falls fails until it is written there, so a write taken out is never taken back. A write that
// only ever makes a new file (`flag: 'wx'`) writes over nothing, and is not counted.
const FS_MODULES: ReadonlySet<string> = new Set(['fs', 'fs/promises']);
const WRITERS: ReadonlySet<string> = new Set(['writeFile', 'writeFileSync']);

/** Whether a call's options are an object literal that makes a new file or fails: `{ flag: 'wx' }`. */
const makesNew = (call: ts.CallExpression): boolean =>
  call.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'flag' && ts.isStringLiteral(p.initializer) && p.initializer.text === 'wx'));

/** The names a file binds to some of the file system's calls: each of `calls` it imports, and each module it imports whole. */
const fsNames = (source: ts.SourceFile, calls: ReadonlySet<string>): { readonly named: ReadonlySet<string>; readonly spaces: ReadonlySet<string> } => {
  const named = new Set<string>();
  const spaces = new Set<string>();
  for (const s of source.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || !FS_MODULES.has(bare(s.moduleSpecifier.text)) || s.importClause === undefined) continue;
    for (const e of namedIn(s.importClause)) if (calls.has(exportedAs(e))) named.add(e.name.text);
    for (const space of spacesIn(s.importClause)) spaces.add(space);
  }
  return { named, spaces };
};

/** How many times a file makes one of `calls` on the file system, but those `passed` lets by. */
const fsCalls = (file: string, text: string, calls: ReadonlySet<string>, passed: (call: ts.CallExpression) => boolean): number => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { named, spaces } = fsNames(source, calls);
  if (named.size === 0 && spaces.size === 0) return 0;
  const made = (n: ts.Node): boolean => {
    if (!ts.isCallExpression(n) || passed(n)) return false;
    const callee = n.expression;
    if (ts.isIdentifier(callee)) return named.has(callee.text);
    return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && spaces.has(callee.expression.text) && calls.has(callee.name.text);
  };
  return descendants(source).filter(made).length;
};

/** How many times a file writes a file in place. */
const directWrites = (file: string, text: string): number => fsCalls(file, text, WRITERS, makesNew);

/** Files that can only be written in place, each with why. */
const IN_PLACE: Readonly<Record<string, { readonly writes: number; readonly why: string }>> = {
  'src/harness/earlier-life.ts': { writes: 1, why: 'a log cut back while its writers hold it open to append: replaced, their next lines would go to the file taken away' },
};

/** What `count` finds in each product file, for the files where it finds any. */
const productCounts = (count: (file: string, text: string) => number): Record<string, number> => Object.fromEntries(
  readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((f) => `src/${f}`)
    .filter(PRODUCT)
    .map((f): [string, number] => [f, count(f, readFileSync(f, 'utf8'))])
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => a.localeCompare(b)),
);

/** A front booted in a folder named outright, or in the temp folder itself: its commands write there (`/export` leaves an
 *  AGENTS.md), where every other program on the machine reads it. */
const sharedFolders = (file: string, text: string): readonly string[] =>
  descendants(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)).flatMap((n) => {
    if (!ts.isPropertyAssignment(n) || keyOf(n) !== 'cwd' || !ts.isCallExpression(n.parent.parent) || n.parent.parent.expression.getText() !== 'bootFront') return [];
    const at = n.initializer;
    return ts.isStringLiteralLike(at) || (ts.isCallExpression(at) && at.expression.getText() === 'tmpdir') ? [`${file}: a front booted in ${at.getText()} — give it a folder of its own (workers/fixture.ts tempDir)`] : [];
  });

describe('a front a test boots has a folder of its own', () => {
  it('refuses a path named outright and the temp folder itself, and nothing else', () => {
    const on = (cwd: string): number => sharedFolders('a.test.ts', `const r = await bootFront({ cwd: ${cwd}, db: ':memory:' });`).length;
    expect(["'/tmp'", 'tmpdir()', 'await tempDir()', 'repo', "join(tmpdir(), 'x')"].map(on)).toEqual([1, 1, 0, 0, 0]);
    expect(sharedFolders('a.test.ts', "candidates(auth, { cwd: '/tmp' })")).toEqual([]);
  });

  it('holds every test file here', () => {
    expect(scanned(/bootFront/u, sharedFolders)).toEqual([]);
  });
});

describe('a file Briefy reads again is replaced whole, never written in place', () => {
  it('counts a write by name, by an alias and through the module, and not one that only makes a new file', () => {
    const text = [
      "import { writeFile, writeFileSync as put } from 'node:fs';",
      "import * as fs from 'node:fs/promises';",
      "writeFile('a', 'b'); put('a', 'b'); await fs.writeFile('a', 'b');",
      "writeFile('new', 'b', { flag: 'wx' }); await handle.writeFile('b'); other.writeFile('a');",
    ].join('\n');
    expect(directWrites('src/x.ts', text)).toBe(3);
    expect(directWrites('src/y.ts', "import { writeOwnerOnly } from './core/paths.js';\nawait writeOwnerOnly('a', 'b');")).toBe(0);
  });

  it('holds every product file to its count', () => {
    const counted = productCounts(directWrites);
    const kept = (file: string): Record<string, number> => z.record(z.string(), z.number()).parse(JSON.parse(readFileSync(file, 'utf8')));
    const inPlace = Object.fromEntries(Object.entries(IN_PLACE).map(([file, { writes }]) => [file, writes]));
    expect(counted).toEqual({ ...kept('src/direct-writes.json'), ...kept('src/workers/direct-writes.json'), ...inPlace });
  });
});

// A worker writes its checkout, its home and its facts folder, so the daemon reads a file there through
// `workers/jail-written.ts`, which takes a plain file alone. Every other read in these folders is counted here against
// `plain-reads.json` (the worker adapters' folder keeps its own), under why it may be read as it is: a count that rises
// or falls fails until it is written there.
const READERS: ReadonlySet<string> = new Set(['readFile', 'readFileSync', 'createReadStream', 'open', 'openSync']);
const READ_IN = /^src\/(?:core|harness|memory|workers)\//u;
const CHECKED = 'src/workers/jail-written.ts';
const plainReads = (file: string, text: string): number => (!READ_IN.test(file) || file === CHECKED ? 0 : fsCalls(file, text, READERS, () => false));

describe('the daemon reads what a worker can write through one checked module (workers/jail-written.ts)', () => {
  it('counts each other way of reading a file', () => {
    const text = [
      "import { open, readFile as take } from 'node:fs/promises';",
      "import * as fs from 'node:fs';",
      "await open('a', 'r'); await take('a'); fs.readFileSync('a'); fs.createReadStream('a');",
      "await handle.readFile(); fs.statSync('a'); await wholeWritten('a');",
    ].join('\n');
    expect(plainReads('src/workers/x.ts', text)).toBe(4);
    expect(plainReads('src/ui/x.ts', text)).toBe(0);
  });

  it('holds every other read to its count, each under its reason', () => {
    const kept = (file: string): Record<string, number> =>
      Object.fromEntries(Object.values(z.record(z.string().min(1), z.record(z.string(), z.number())).parse(JSON.parse(readFileSync(file, 'utf8')))).flatMap((files) => Object.entries(files)));
    expect(productCounts(plainReads)).toEqual({ ...kept('src/plain-reads.json'), ...kept('src/workers/plain-reads.json') });
  });
});

describe('work is filed through a door that says where it came from (memory/work-origin.ts)', () => {
  it('holds every product file off the doors that keep no origin: only the repo view wraps them, for tests', () => {
    const bare = (text: string): number => [...text.matchAll(/\.(?:addTask|addTasks|addGoal)\(/gu)].length;
    expect(bare("store.addTask('a', 'run'); view.addGoal('b'); store.addTaskFrom(origin, 'a', 'run'); store.addGoalFrom(origin, 'b');")).toBe(2);
    expect(productCounts((_file, text) => bare(text))).toEqual({ 'src/memory/store-repo.ts': 3 });
  });
});
