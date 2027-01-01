// **The daemon's loop only routes** (scale step 0f, design §4.1, rule 1). A synchronous call on it — a subprocess, a file
// call, a SQLite statement — holds every client's keys and every worker's stream while it runs: 5,308 holds over 100 ms
// in 63 h (2026-10-19..22). This counts them in each file the daemon reaches, against `daemon-loop.json`, as Superset's
// `no-main-loop-blocking.test.ts` does. A count that rises fails; one that falls fails too until it is written there, so
// the room a fix frees is never taken by a new call beside it — a count alone let that happen (task row 120).
// Lifecycle guards use conditional writes, with no preliminary state read. store-transitions checks and updates
// a done event while learning commits, so the durable counts and learned memory cannot diverge. store-forget
// deletes completion proofs before their event references. These calls share the existing synchronous store
// transaction; moving them off-loop alone would separate the evidence from the writes it protects.
// The event log uses that shared transaction helper too: its own count excludes the former three direct
// BEGIN/COMMIT/ROLLBACK calls, which are counted once in memory/db.ts.
// Native usage receipts, immutable turn attribution, checkpoint and ledger delta likewise commit in that
// transaction: splitting those writes would allow replay to double-charge after a crash. Their 17 statement
// call sites are accounted in native-usage; the two existing ledger calls moved from store to store-usage.
// Request intake adds one receipt readback inside its existing transaction before dispatch;
// it detects trigger-altered words and rolls back the admission before any work can start.
// Invocation intent, usage reconciliation and request roots require atomic store writes before
// dispatch. Their counts are recorded in invocation-usage, spend-reservations and work-request. A request's room
// reads the calls it reserved for (one read by request) and raises a running leg's claim for one call (one write),
// each inside the admission transaction that decides whether the call is sent. A day's key lines read the calls that
// never said all they spent since its start (one read) in that same transaction, so a dispatch is decided on every
// reservation it must count. A start ends the calls a gone process left open with one conditional write, and reads
// them back with that same read inside its transaction, so what is closed and what is said of it cannot differ.
// Goal publication reads its latest goalId outcome because those events have no taskId.
// Source-turn reconciliation uses its matching index; issue reporting enumerates unresolved observations.
// Worker result receipts and completed-turn reads add four ledger statements; interrupted/final
// reconciliation and request receipts add four statements in worker-usage. These share the existing ledger transaction so
// source receipts and bookings cannot split across a crash. No external work runs inside that transaction.
// A request's spend (`harness/request-spend.ts`) adds two ledger reads in store-usage, its rows and its unsettled calls,
// in one transaction so the two agree; v65 indexes what they search (the ledger by task), as it does `requestTasks`.
// A claim the ledger settles (v66) reads its leg's rows by dispatch in store-usage, and closes, settled or as unknown,
// in spend-reservations, which reads the unknown claims every balance counts inside the reservation's own transaction.
// A ledger row whose vendor named no model keeps the one it was asked for with one write beside the row's own, in
// usage-asked; one delete there drops it where a native turn was moved to another model.
// The usage card's page of one chat (`memory/chat-usage.ts`) is one read, asked as the page opens and once a turn while
// it stays open, never on a timer.
// `/status details` counts Briefy's own calls with one more read there (`ownUsage`), asked when the user types it,
// never on a timer.
// Who keeps a memory and which repository's files state it are saved in store-memories with one write each, inside the insert
// or delete of the row they are about, or as the row is said again; every list reads them with the row, in its one read.
// The tasks a session with no sandbox was asked for (`memory/work-origin.ts sessionsOpened`) are one read of the store, as the daemon
// starts and where another sender's words are recorded for work, never on a timer.
// This preserves atomicity, not a measured latency bound or permission for unrelated synchronous calls.
// A call whose place did not answer in time is judged by `jail-calls.ts madeAlone`, one lstat and one readlink, on the loop:
// async, they would queue behind that place. It never follows a link out of the worker's roots and stops past LINKS_MOST.
//
// What a file reaches is its imports, followed from `daemon.ts` (`test-near.ts importersOf`, read the other way): a
// thread's module is started by its path (`core/runtime.ts threadOf`), never imported, so the threads' work is not
// counted, as it is not on the loop. A type-only import is followed too: a file it reaches is watched all the same.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { importersOf } from './test-near.js';

type Kind = 'subprocess' | 'fs' | 'sqlite';
type Counts = Readonly<Record<string, Partial<Record<Kind, number | undefined>>>>;

const ROOT = 'src/daemon.ts';
/** Where a file's counts are written: the worker adapters' folder keeps its own, as its file names name vendors and
 *  only that folder may (R18); every other file's are here. */
const BASELINE = 'src/daemon-loop.json';
const WORKERS = 'src/workers/';
const baselineOf = (file: string): string => (file.startsWith(WORKERS) ? `${WORKERS}daemon-loop.json` : BASELINE);
const SUBPROCESS: ReadonlySet<string> = new Set(['execSync', 'execFileSync', 'spawnSync']);
const MODULES: ReadonlyMap<string, Kind> = new Map([['node:fs', 'fs'], ['fs', 'fs'], ['node:child_process', 'subprocess'], ['child_process', 'subprocess']]);
/** A prepared statement's runs (`memory/db.ts`): preparing it, done once as the store opens, is not counted. */
const RUNS: ReadonlySet<string> = new Set(['run', 'get', 'all']);

const baseline = z.record(z.string(), z.object({ subprocess: z.number().optional(), fs: z.number().optional(), sqlite: z.number().optional() }).strict());

/** Every product file under `src`, by its path from the repo. */
const sources = (): readonly string[] =>
  readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((f) => join('src', f))
    .filter((f) => /\.tsx?$/u.test(f) && !/\.test\.tsx?$/u.test(f));

/** What the daemon reaches: its imports, and theirs. */
const reached = (files: readonly string[]): readonly string[] => {
  const imports = new Map<string, string[]>();
  for (const [target, by] of importersOf(files, (f) => readFileSync(f, 'utf8'))) for (const f of by) imports.set(f, [...(imports.get(f) ?? []), target]);
  const seen = new Set([ROOT]);
  const queue = [ROOT];
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    for (const next of imports.get(f) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].sort();
};

const isSync = (kind: Kind, name: string): boolean => (kind === 'subprocess' ? SUBPROCESS.has(name) : name.endsWith('Sync'));

/** An import of the file system or the subprocess module that runs — a type-only one does not — and its kind. */
const importOf = (s: ts.Statement): { readonly kind: Kind; readonly clause: ts.ImportClause } | null => {
  if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) return null;
  const kind = MODULES.get(s.moduleSpecifier.text);
  return kind === undefined || s.importClause === undefined ? null : { kind, clause: s.importClause };
};

/** What a file's names are: a sync function it imports, a module it imports whole, a database, a prepared statement. */
type Names = { readonly named: Map<string, Kind>; readonly spaces: Map<string, Kind>; readonly databases: Set<string>; readonly statements: Set<string> };

/** The names one import binds: the module whole (a default or `* as`), or each sync function it names. */
const bindsOf = (kind: Kind, clause: ts.ImportClause, n: Names): void => {
  if (clause.name !== undefined) n.spaces.set(clause.name.text, kind);
  const bindings = clause.namedBindings;
  if (bindings === undefined) return;
  if (ts.isNamespaceImport(bindings)) n.spaces.set(bindings.name.text, kind);
  else for (const e of bindings.elements) if (isSync(kind, (e.propertyName ?? e.name).text)) n.named.set(e.name.text, kind);
};

const importedNames = (source: ts.SourceFile, n: Names): void => {
  for (const found of source.statements.map(importOf)) if (found !== null) bindsOf(found.kind, found.clause, n);
};

/** A `.prepare(…)` call: its receiver is a database, and what it is bound to a statement. */
const prepared = (node: ts.Node): ts.Expression | null =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'prepare' ? node.expression.expression : null;

const boundNames = (node: ts.Node, n: Names): void => {
  const db = prepared(node);
  if (db !== null && ts.isIdentifier(db)) n.databases.add(db.text);
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && prepared(node.initializer) !== null) n.statements.add(node.name.text);
  ts.forEachChild(node, (child) => { boundNames(child, n); });
};

/** A statement run (`stmt.all()`, `db.prepare(…).get()`) or a database's `exec`. */
const isRun = (on: ts.Expression, name: string, n: Names): boolean =>
  (RUNS.has(name) && ((ts.isIdentifier(on) && n.statements.has(on.text)) || prepared(on) !== null)) || (name === 'exec' && ts.isIdentifier(on) && n.databases.has(on.text));

/** The kind of one call, or null for any call that is none of the three. */
const callKind = (call: ts.CallExpression, n: Names): Kind | null => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return n.named.get(callee.text) ?? null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const space = ts.isIdentifier(callee.expression) ? n.spaces.get(callee.expression.text) : undefined;
  if (space !== undefined) return isSync(space, callee.name.text) ? space : null;
  return isRun(callee.expression, callee.name.text, n) ? 'sqlite' : null;
};

/** The synchronous calls one file makes, by kind. */
const countsIn = (file: string): Partial<Record<Kind, number>> => {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const n: Names = { named: new Map(), spaces: new Map(), databases: new Set(), statements: new Set() };
  importedNames(source, n);
  boundNames(source, n);
  const counts: Partial<Record<Kind, number>> = {};
  const visit = (node: ts.Node): void => {
    const kind = ts.isCallExpression(node) ? callKind(node, n) : null;
    if (kind !== null) counts[kind] = (counts[kind] ?? 0) + 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return counts;
};

/** Each file's counts that `keep` says differ from the baseline, as a person reads them. */
const differences = (now: Counts, kept: Counts, keep: (now: number, kept: number) => boolean): readonly string[] =>
  [...new Set([...Object.keys(now), ...Object.keys(kept)])].sort().flatMap((file) =>
    (['subprocess', 'fs', 'sqlite'] as const).flatMap((kind) => {
      const [n, k] = [now[file]?.[kind] ?? 0, kept[file]?.[kind] ?? 0];
      return keep(n, k) ? [`${file} ${kind}: ${String(n)} (${baselineOf(file)} says ${String(k)})`] : [];
    }),
  );

/** A backstop, never a deadline: the walk parses every file the daemon reaches, pure CPU with no path that hangs, and past
 *  the suite's 20 s at load (10-23, and 10-28 at load 30–37) it went red on a tree that is green alone. */
const CAP_MS = 120_000;

describe("the daemon's loop", () => {
  it('makes no more synchronous calls than its baseline, file by file, and the baseline is exact', () => {
    const now: Counts = Object.fromEntries(reached(sources()).map((f) => [f, countsIn(f)] as const).filter(([, c]) => Object.keys(c).length > 0));
    const kept = [BASELINE, baselineOf(WORKERS)].reduce<Counts>((all, f) => ({ ...all, ...baseline.parse(JSON.parse(readFileSync(f, 'utf8'))) }), {});
    expect(differences(now, kept, (n, k) => n > k), 'a synchronous call on the daemon loop: move it to a thread or make it async (design §4.1)').toEqual([]);
    expect(differences(now, kept, (n, k) => n < k), 'fewer than the baseline says: write the new count there').toEqual([]);
  }, CAP_MS);
});
