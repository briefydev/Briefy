// **A race decided by running, not by opinion** (task row 32, lever 7). `/race` ranked finished attempts by how many
// must-fix their reviews left — one model's reading of each diff, and a reviewer of the same family as the attempt it
// reads favours it (Panickssery et al., NeurIPS 2024). CodeMonkeys (Stanford, 2025) chose among parallel attempts by
// running each against the tests the others wrote. This is that: an attempt that passes more of its rivals' tests did
// more of what they — independently — took the task to mean. The count ranks before the reviews do (`race.ts better`);
// a race with one finished attempt runs nothing.
//
// **Only the rival's own test files, each run alone, read case by case** (`verify-scope.ts ownForm`): on its base, on its
// author's checkout and on each rival's, so a red elsewhere in the suite, or a test that cannot run against the other build, is
// no loss. `race-cases.ts` says which cases failed, which could not run, and which count: red here on an assertion, green for
// its author, in a file red on the base.
import { placeInside } from '../core/files.js';
import { tryCatch, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { TaskRow } from '../memory/store.js';
import { declaredChecks, takesTests, type DeclaredCheck } from './checks.js';
import { runnerIn } from './merge-after.js'; import { checkedFor } from '../workers/check-door.js';
import { fileRunOf, judged, lacking, standing, type FileRun, type Tally } from './race-cases.js';
import { git } from './results.js';
import { TEST_FILE } from './steady.js';
import { checkoutAt } from './throwaway.js';
import { changedIn, type Check } from './verify.js';
import { existsIn, ownForm } from './verify-scope.js';
import { mkdir } from 'node:fs/promises';
import { jailWritten, wholeWritten } from '../workers/jail-written.js';
import { basename, dirname, join, posix } from 'node:path';

type Attempt = Pick<TaskRow, 'id' | 'branch' | 'base'>;
type Cut = { readonly dir: string; readonly drop: () => Promise<void> };
type Runner = (dir: string) => Result<(c: DeclaredCheck) => Promise<Check>, string>;
/** Where the runs happen: a checkout of a ref, and the jailed runner in it. Absent, the gate's own (`throwaway.ts`,
 *  `merge-after.ts runnerIn`); a test, or a bench over mirrored attempts whose packages it copies, hands in its own. */
type Bench = { readonly checkout?: (ref: string) => Promise<Result<Cut, string>>; readonly runner?: Runner };
type Ctx = { readonly cut: NonNullable<Bench['checkout']>; readonly runner: Runner; readonly checks: (base: string) => Promise<readonly DeclaredCheck[]> };

/** One attempt's verdict on one rival's test files (`race-cases.ts Tally`). */
type Crossed = Tally & { readonly attempt: string; readonly rival: string };

type Written = { readonly a: Attempt; readonly files: readonly string[] };
type Runs = ReadonlyMap<string, FileRun>;
type Here = { readonly runs: Runs; readonly lacks: ReadonlyMap<string, readonly string[]> };
type Seen = { readonly own: Runs; readonly rivals: ReadonlyMap<string, Here> };

/** Two finished attempts are the fewest that can be compared. */
const PAIR = 2;
const NOT_RUN: FileRun = { kind: 'unknown', why: 'not run' };

/** The test files an attempt's branch changed since it forked: what it says the task means. */
const testsOf = async (repo: string, a: Attempt): Promise<readonly string[]> => ((await changedIn(repo, `${a.base ?? ''}..${a.branch ?? ''}`)) ?? []).filter((p) => TEST_FILE.test(p));

/** `rival`'s test files written over the checkout at `dir`, as its branch has them: each path written, with its text, and
 *  each `left` out, since a link or a file of the checkout stands on its path. */
const laidOver = async (repo: string, dir: string, rival: Attempt, paths: readonly string[]): Promise<{ readonly written: ReadonlyMap<string, string>; readonly left: readonly string[] }> => {
  const written = new Map<string, string>(), left: string[] = [];
  for (const p of paths) {
    const blob = await git(repo, ['show', `${rival.branch ?? ''}:${p}`]);
    if (!blob.ok) continue;
    const at = await placeInside(dir, p);
    if (at === null) { left.push(p); continue; }
    await mkdir(dirname(at), { recursive: true });
    const put = await jailWritten(dirname(at), dir).write(basename(at), blob.value, { keepMode: true });
    if (put.ok) written.set(p, blob.value);
    else left.push(p);
  }
  return { written, left };
};

/** The checkout back to its own commit: rivals' files restored where it had them, removed where it did not. */
const restored = async (dir: string, paths: readonly string[]): Promise<void> => {
  await daemonGit(dir, ['checkout', 'HEAD', '--', '.']);
  await daemonGit(dir, ['clean', '-fq', '--', ...paths]);
};

/** A path's text in the checkout at `dir`, or null: none there, a folder, or a path out of the checkout. Read without
 *  holding the daemon's loop (`daemon-loop.test.ts`). */
const readIn = (dir: string) => async (path: string): Promise<string | null> => {
  if (posix.normalize(path).startsWith('..')) return null;
  const read = await tryCatch(() => wholeWritten(join(dir, path)));
  return read.ok ? String(read.value) : null;
};

/** One file by itself, by the first test check whose own form takes it (`verify-scope.ts ownForm`): never the suite. */
const aloneRun = async (dir: string, file: string, o: { readonly checks: readonly DeclaredCheck[]; readonly run: ReturnType<Runner> }): Promise<FileRun> => {
  if (!o.run.ok) return { kind: 'unknown', why: o.run.error };
  for (const c of o.checks) {
    const form = ownForm(c, [file], existsIn(dir));
    if (form !== null) return fileRunOf(await o.run.value({ ...c, run: form.run }));
  }
  return { kind: 'unknown', why: 'no test check of the repo takes it' };
};

/** Each of `files` run alone in the checkout at `dir`, one after another, with the checks read at `base`. */
const ranAlone = async (dir: string, files: readonly string[], o: Ctx & { readonly base: string }): Promise<Runs> => {
  const runs = new Map<string, FileRun>();
  const go = { checks: await o.checks(o.base), run: o.runner(dir) };
  for (const file of files) runs.set(file, await aloneRun(dir, file, go));
  return runs;
};

/** `go` in a checkout of `ref`, dropped after; `none`, with why, where none could be cut. */
const inCheckout = async <T>(cut: Ctx['cut'], ref: string, go: (dir: string) => Promise<T>, none: (why: string) => T): Promise<T> => {
  const out = await cut(ref);
  if (!out.ok) return none(out.error);
  try {
    return await go(out.value.dir);
  } finally {
    await out.value.drop();
  }
};

const unknownAll = (files: readonly string[], why: string): Runs => new Map(files.map((f) => [f, { kind: 'unknown', why }]));

/** A file red on its base binds the task; one green there, or that the base could not tell of, is run nowhere else. */
const binding = (w: Written, bases: ReadonlyMap<string, Runs>): readonly string[] => w.files.filter((f) => {
  const kind = bases.get(w.a.id)?.get(f)?.kind;
  return kind === 'red' || kind === 'unloaded';
});

/** `files` of a rival laid over the checkout at `dir` and each run alone, with what each needs that the checkout lacks;
 *  the checkout given back as it was. Nothing laid, nothing run — and nothing cleaned: `git clean` named no path cleans
 *  every untracked one, the packages' link among them (`throwaway.ts reinstallIn`). */
const overlaid = async (repo: string, dir: string, w: Written, o: Ctx & { readonly base: string; readonly files: readonly string[] }): Promise<Here> => {
  const { written: laid, left } = await laidOver(repo, dir, w.a, o.files), unlaid = unknownAll(left, 'a link or a file stands on its path');
  if (laid.size === 0) return { runs: unlaid, lacks: new Map() };
  const lacks = new Map(await Promise.all([...laid].map(async ([file, text]) => [file, await lacking(text, file, readIn(dir))] as const)));
  const runs = await ranAlone(dir, [...laid.keys()], o);
  await restored(dir, [...laid.keys()]);
  return { runs: new Map([...runs, ...unlaid]), lacks };
};

/** Each rival's files on its own base, one checkout per base. A file its branch deleted is not there to run. */
const onBases = async (repo: string, written: readonly Written[], o: Ctx): Promise<ReadonlyMap<string, Runs>> => {
  const bases = new Map<string, Runs>();
  for (const base of new Set(written.map((w) => w.a.base ?? ''))) {
    const of = written.filter((w) => (w.a.base ?? '') === base);
    await inCheckout(o.cut, base, async (dir) => {
      for (const w of of) bases.set(w.a.id, (await overlaid(repo, dir, w, { ...o, base, files: w.files })).runs);
    }, (why) => { for (const w of of) bases.set(w.a.id, unknownAll(w.files, `no checkout of the base: ${why}`)); });
  }
  return bases;
};

/** One attempt's checkout: its own binding files run alone — its author's run — then each rival's laid over it. */
const onAttempt = async (repo: string, a: Attempt, o: Ctx & { readonly written: readonly Written[]; readonly bases: ReadonlyMap<string, Runs> }): Promise<Seen> => {
  const mine = o.written.find((w) => w.a.id === a.id);
  const rivals = o.written.filter((w) => w.a.id !== a.id);
  const at = { ...o, base: a.base ?? '' };
  return inCheckout(o.cut, a.branch ?? '', async (dir) => {
    const own = mine === undefined ? new Map<string, FileRun>() : await ranAlone(dir, binding(mine, o.bases).filter(existsIn(dir)), at);
    const here = new Map<string, Here>();
    for (const w of rivals) here.set(w.a.id, await overlaid(repo, dir, w, { ...at, files: binding(w, o.bases) }));
    return { own, rivals: here };
  }, (why) => ({ own: unknownAll(mine?.files ?? [], why), rivals: new Map(rivals.map((w) => [w.a.id, { runs: unknownAll(w.files, why), lacks: new Map() }])) }));
};

/** One rival file's verdict on an attempt: not counted before it runs (`standing`), else judged on its run here. */
const fileTally = (file: string, s: { readonly base: FileRun; readonly author: FileRun; readonly here: Here | undefined }): Tally => {
  const stands = standing(s.base, s.author);
  if (stands !== null) return 'unbound' in stands ? { ran: 0, failed: [], unrun: [], unbound: [file] } : { ran: 0, failed: [], unrun: [{ name: file, why: stands.why }], unbound: [] };
  return judged(file, s.here?.runs.get(file) ?? NOT_RUN, { author: s.author, lacks: s.here?.lacks.get(file) ?? [] });
};

const tallied = (a: Attempt, w: Written, o: { readonly bases: ReadonlyMap<string, Runs>; readonly seen: ReadonlyMap<string, Seen> }): Crossed => {
  const base = o.bases.get(w.a.id) ?? new Map<string, FileRun>();
  const own = o.seen.get(w.a.id)?.own ?? new Map<string, FileRun>(), here = a.id === w.a.id ? { runs: own, lacks: new Map() } : o.seen.get(a.id)?.rivals.get(w.a.id);
  const parts = [...base.keys()].map((file) => fileTally(file, { base: base.get(file) ?? NOT_RUN, author: own.get(file) ?? NOT_RUN, here }));
  return { attempt: a.id, rival: w.a.id, ran: parts.reduce((n, p) => n + p.ran, 0), failed: parts.flatMap((p) => p.failed), unrun: parts.flatMap((p) => p.unrun), unbound: parts.flatMap((p) => p.unbound) };
};

/** The checks declared at each base whose scoped form takes `{tests}`, read once a base. */
const checksOf = (repo: string): Ctx['checks'] => {
  const read = new Map<string, Promise<readonly DeclaredCheck[]>>();
  return (base) => {
    const was = read.get(base) ?? declaredChecks(repo, base).then((d) => d.checks.filter(takesTests));
    read.set(base, was);
    return was;
  };
};

/** **Every finished attempt against every attempt's test files, its own included**, one verdict per pair: an attempt
 *  that wrote tests is held to them as its rivals are. With fewer than two finished, or no test written, nothing runs. */
export const crossRuns = async (repo: string, done: readonly Attempt[], bench: Bench = {}): Promise<readonly Crossed[]> => {
  if (done.length < PAIR) return [];
  const written = (await Promise.all(done.map(async (a) => ({ a, files: await testsOf(repo, a) })))).filter((w) => w.files.length > 0);
  if (written.length === 0) return [];
  return checkedFor(repo, done.map((a) => a.id), () => crossed(repo, { done, written }, bench));
};
const crossed = async (repo: string, { done, written }: { readonly done: readonly Attempt[]; readonly written: readonly Written[] }, bench: Bench): Promise<readonly Crossed[]> => {
  const o: Ctx = { cut: bench.checkout ?? ((ref) => checkoutAt(git, repo, ref, { shared: true })), runner: bench.runner ?? ((dir) => runnerIn(dir, { whole: true })), checks: checksOf(repo) };
  const bases = await onBases(repo, written, o);
  const seen = new Map<string, Seen>();
  for (const a of done) seen.set(a.id, await onAttempt(repo, a, { ...o, written, bases }));
  return done.flatMap((a) => written.map((w) => tallied(a, w, { bases, seen })));
};

/** Per finished attempt, how many attempts' tests it passes, its own included: those of which no case counted against
 *  it (`crossRuns`). What could not run is no failure. With fewer than two finished, nothing is run. */
export const crossPassed = async (repo: string, done: readonly Attempt[], bench: Bench = {}): Promise<ReadonlyMap<string, number>> => {
  const scores = new Map<string, number>();
  if (done.length < PAIR) return scores;
  const runs = await crossRuns(repo, done, bench);
  for (const a of done) scores.set(a.id, runs.filter((r) => r.attempt === a.id && r.failed.length === 0).length);
  return scores;
};
