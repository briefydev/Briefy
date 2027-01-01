// **What one rival's test file said of an attempt, case by case** (2026-11-16). The cross run (`race-cross.ts`) kept only
// "did the repo's whole test check pass with the rival's files laid over", so a red anywhere else in the suite was a
// loss, nothing said which case failed, and a test that could not even run against the other build counted the same as
// one it failed. The study of 2026-11-09 (128 cross runs on 8 tasks, kept outside the repository)
// had to sort those by hand: of 64 red cells only 57 were assertions; three files did not load (a rival's helper the
// other build lacked) and ten held cases that could not reach their subject (a missing export read as `undefined`,
// `ps` refused by the jail). So each of the rival's files is read here on its own run, and a case counts against an
// attempt only where it failed an assertion there, passed on its author's own checkout, and sits in a file red on the
// base — a test binds the task only if it fails before the build.
import { loadedRunOf, ranNoTest, testRunOf, UNLOADED } from '../core/check-words.js';
import { failuresOf } from './own-cases.js';
import { failedCasesOf, redLinesOf, startupError } from './red-alone.js';
import type { Check } from './verify.js';
import { posix } from 'node:path';

/** One name a JS text imports by `import { a, b as c } from './x.js'`: as the module exports it, and as the file calls it. */
type Imported = { readonly name: string; readonly local: string; readonly from: string };
const IMPORT = /\bimport\s+(?:\w+\s*,\s*)?\{([^{}]*)\}\s*from\s*(['"])([^'"\n]*)\2/gu;
const SPECIFIER = /^(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?$/u;
const importsOf = (text: string): readonly Imported[] =>
  [...text.matchAll(IMPORT)].flatMap((m) =>
    (m[1] ?? '').split(',').flatMap((s) => {
      const [, name = '', local = name] = SPECIFIER.exec(s.trim()) ?? [];
      return name === '' ? [] : [{ name, local, from: m[3] ?? '' }];
    }),
  );

/** `open`: it ran with no sandbox. `boxed`: why it ran in Briefy's, where work of its kind may run without one. */
type RanIn = Pick<Check, 'open' | 'boxed'>;
/** One test file's run on one checkout. `green` and `red` ran; `cases` is each failed case by its full name with the
 *  first error line under it, null where the runner names none (node's own runner). `unloaded`: the runner ran and the
 *  file never reached a case — a missing module, a syntax error, nothing counted. `unknown`: nothing can be said — it
 *  ran past its time, or no checkout or jail could be had. */
export type FileRun =
  | RanIn & { readonly kind: 'green'; readonly ran: number }
  | RanIn & { readonly kind: 'red'; readonly ran: number; readonly cases: ReadonlyMap<string, string> | null }
  | { readonly kind: 'unloaded'; readonly why: string }
  | { readonly kind: 'unknown'; readonly why: string };

/** A case or a file that could not run, or cannot be counted, and why: never a failure. */
type Unrun = { readonly name: string; readonly why: string };

/** What one attempt did with one rival's files: `ran`, the cases the runner counted; `failed`, the counted failures by
 *  full name; `unrun`, what could not run; `unbound`, files green on the base, which bind nothing and were not run. */
export type Tally = { readonly ran: number; readonly failed: readonly string[]; readonly unrun: readonly Unrun[]; readonly unbound: readonly string[] };

const counted = (said: string): number => {
  const n = testRunOf(said);
  return n === null ? 0 : n.passed + n.failed;
};

/** Why a red run never reached a case, or null where it did. */
const neverRan = (said: string): string | null => {
  const start = startupError(said);
  if (start !== null) return start;
  // A FAIL that names only its file failed outside any case, as a file that cannot load does.
  if (failedCasesOf(said) === null) return redLinesOf(said).find((l) => l.startsWith(' '))?.trim() ?? 'it failed outside any case';
  return loadedRunOf(said) === null ? 'it counted no test' : null;
};

/** **One file's run, as the cross reads it** — the check that ran it with `whole` output (`merge-after.ts runnerIn`). */
export const fileRunOf = (c: Check): FileRun => {
  const ranIn: RanIn = { ...(c.open === true ? { open: true } : {}), ...(c.boxed === undefined ? {} : { boxed: c.boxed }) };
  if (c.timedOut === true) return { kind: 'unknown', why: 'it ran past its time' };
  const said = c.evidence;
  if (c.ok) return ranNoTest(c) ? { kind: 'unloaded', why: 'it ran no test' } : { kind: 'green', ran: counted(said), ...ranIn };
  const why = neverRan(said);
  if (why !== null) return { kind: 'unloaded', why };
  // Each failed case by its full name with the first error under it (`own-cases.ts`).
  const cases = failuresOf(said);
  // A runner that names no case is read whole: a load error in its words is no failure of the code.
  const unloaded = cases.size === 0 ? said.split('\n').find((l) => UNLOADED.test(l)) : undefined;
  if (unloaded !== undefined) return { kind: 'unloaded', why: unloaded.trim() };
  return { kind: 'red', ran: counted(said), cases: cases.size === 0 ? null : cases, ...ranIn };
};

/** The endings a relative import may be written without, or with the `.js` its `.ts` is imported by. */
const ENDINGS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.js'];
const SCRIPT_END = /\.[cm]?jsx?$/u;
const RELATIVE = /^\.\.?\//u;
/** An export a reading of text cannot see past: `export *` from another module, a destructured declaration. */
const UNSEEN = /\bexport\s*\*|\bexport\s+(?:const|let|var)\s*[[{]/u;
const LISTED = /\bexport\s*(?:type\s+)?\{([^{}]*)\}/gu;

/** Whether a module's text exports `name`, or cannot be read to say it does not. */
const exportsName = (text: string, name: string): boolean => {
  if (UNSEEN.test(text)) return true;
  const declared = new RegExp(String.raw`\bexport\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|const\s+enum|const|let|var|class|enum|type|interface|namespace)\s+${name}\b`, 'u');
  return declared.test(text) || [...text.matchAll(LISTED)].some((m) => (m[1] ?? '').split(',').some((s) => s.split(/\s/u).filter((w) => w !== '').at(-1) === name));
};

/** The first text `read` finds of the paths an import of `from`, in `file`, may name; null where none is there. */
const moduleAt = async (file: string, from: string, read: (path: string) => Promise<string | null>): Promise<string | null> => {
  const at = posix.join(posix.dirname(file), from);
  for (const path of [at, ...ENDINGS.map((end) => `${at.replace(SCRIPT_END, '')}${end}`)]) {
    const text = await read(path);
    if (text !== null) return text;
  }
  return null;
};

/** **What a rival's test file needs that this build has not got**: a module it imports by a relative path, gone, or a
 *  name it imports that the module does not export — `MISSES` on 2026-11-09, read as `undefined`, so a loop ran zero
 *  times and three assertions failed `expected +0 to be 1` on a right build. A type is erased before anything runs. `read`
 *  is the checkout's text at a path, null where there is none — off the daemon's loop (`daemon-loop.test.ts`). */
export const lacking = async (text: string, file: string, read: (path: string) => Promise<string | null>): Promise<readonly string[]> => {
  const needs = importsOf(text).filter((i) => RELATIVE.test(i.from) && !new RegExp(String.raw`\btype\s+${i.name}\b`, 'u').test(text));
  const lacks = new Set<string>();
  for (const i of needs) {
    const module = await moduleAt(file, i.from, read);
    if (module === null) lacks.add(i.from);
    else if (!exportsName(module, i.name)) lacks.add(`${i.name} from ${i.from}`);
  }
  return [...lacks];
};

const RED_TOO = "red on its author's checkout too";

/** **Whether a rival's file can count against anyone**, before it runs there: `unbound` where it is green on the base,
 *  binding nothing new; `why` not where the base cannot tell or its author's own run cannot vouch for any case; null
 *  where it counts. A file that does not load on the base is red there: it needs the build. */
export const standing = (base: FileRun, author: FileRun): { readonly unbound: true } | { readonly why: string } | null => {
  if (base.kind === 'green') return { unbound: true };
  if (base.kind === 'unknown') return { why: `the base cannot tell: ${base.why}` };
  if (author.kind === 'unloaded' || author.kind === 'unknown') return { why: `not run on its author's checkout: ${author.why}` };
  return author.kind === 'red' && author.cases === null ? { why: RED_TOO } : null;
};

const isOpen = (run: FileRun): boolean => 'open' in run;
/** Why a red here is no verdict where one of the two runs had a sandbox and the other had none, or null where they ran alike. */
const apart = (here: FileRun, author: FileRun): string | null => {
  if (isOpen(here) === isOpen(author)) return null;
  const boxed = isOpen(here) ? author : here, why = 'boxed' in boxed ? boxed.boxed ?? '' : '';
  return `one of the two runs was in Briefy’s sandbox and the other was not${why === '' ? '' : `: ${why}`}`;
};
/** Why one case red here is not counted, or null where it is: the file needs what this build has not got, the case
 *  never reached its code, or it is red for its author too — a case the jail refuses everywhere (`ps`, a socket). */
const notCounted = (name: string, error: string, o: { readonly author: FileRun; readonly lacks: readonly string[] }): string | null => {
  if (o.lacks.length > 0) return `needs ${o.lacks.join(', ')}, which this build has not got`;
  if (UNLOADED.test(error)) return error;
  return o.author.kind === 'red' && o.author.cases?.has(name) === true ? RED_TOO : null;
};

/** **One rival's file on this attempt**, given its run here, its author's run and what it lacks here. */
export const judged = (file: string, here: FileRun, o: { readonly author: FileRun; readonly lacks: readonly string[] }): Tally => {
  if (here.kind === 'unloaded' || here.kind === 'unknown') return { ran: 0, failed: [], unrun: [{ name: file, why: here.why }], unbound: [] };
  if (here.kind === 'green') return { ran: here.ran, failed: [], unrun: [], unbound: [] };
  // A runner that names no case is one unit, its file: counted as one failure only where its author's run was green.
  const red = here.cases ?? new Map([[file, '']]);
  const unlike = apart(here, o.author);
  const why = [...red].map(([name, error]) => ({ name, why: unlike ?? (here.cases === null && o.author.kind !== 'green' ? RED_TOO : notCounted(name, error, o)) }));
  return { ran: here.ran, failed: why.flatMap((c) => (c.why === null ? [c.name] : [])), unrun: why.flatMap((c) => (c.why === null ? [] : [{ name: c.name, why: c.why }])), unbound: [] };
};
