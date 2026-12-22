// What a first commit would take, and what it would leave — counted before the folder is touched.
//
// The numbers are **git's**: a hand-rolled ignore matcher would disagree with `git add -A` at the edges. So the count
// comes from `git status`, run from a throwaway git dir with the developer's folder as its work tree. And nothing is
// written into the folder: "not now" leaves it bit-identical, so the proposed ignore lines go into the *probe's*
// `info/exclude` — not `-c core.excludesFile`, which *replaces* the developer's own global excludes.
import { execFile } from 'node:child_process';
import { mkdtemp, opendir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { INIT } from '../core/budgets.js';
import { ignoreFor, MANIFEST_NAMES } from '../core/ignore.js';
import { BULK_DIRS, riskOf, secretFiles, withinBudget } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { walkFiles } from '../core/walk.js';

const run = promisify(execFile);

type Skip = { readonly name: string; readonly count: number };

/** Why the probe could not answer. It returned a bare `probed: false` for **any** failure and named none of
 *  them, so the one sentence a person got — "briefy could not read <folder> well enough to say what a first
 *  commit would take" — was the same whether the folder had been deleted under them, macOS was refusing the
 *  daemon access to `~/Documents`, the walk was simply large, or git itself had something to say (§4b). */
type ProbeFailure = { readonly kind: 'missing' | 'denied' | 'timeout' | 'git'; readonly detail: string };

export type Inspection = {
  /** Whether git actually answered. `false` means the probe failed — a folder briefy could not read is **not**
   *  an empty one, and telling them apart is the difference between birthing a folder for free and committing
   *  everything in one nobody could look at (R20 review). Every caller must refuse on `false`. */
  readonly probed: boolean;
  /** Why, when it did not. Absent on a probe that answered. */
  readonly failure?: ProbeFailure;
  /** Files the first commit would take. */
  readonly takes: number;
  /** What it would leave behind, biggest first — `node_modules 12904`. */
  readonly skips: readonly Skip[];
  /** Secrets the ignore file **caught** — `.env`, a key. The card names these because being told what was kept
   *  out is the reassurance; a number alone never says whether the dangerous one was in it. */
  readonly protected: readonly string[];
  /** Secrets that would be committed **anyway**: the ignore file did not match them. Rare and the loud case —
   *  everything else on this card is reassurance, and this is the one line that is not. */
  readonly risky: readonly string[];
  /** Files it would take that were too large to read for secrets in time (`INIT.secretReadBytes`): never committed unasked. */
  readonly unread?: readonly string[];
  /** Repositories inside this folder. Any at all and the offer is refused. */
  readonly nested: readonly string[];
  /** The ignore file that produced these numbers, for `e`. */
  readonly ignore: string;
  /** The bytes the first commit would take: what a birth with no card is sized against (the owner, 2026-11-30: over 2 GB
   *  asks once). Absent on a probe that failed. */
  readonly bytes?: number;
};

/** A `git status --porcelain` line: two status characters, a space, then the path. */
const pathOf = (line: string): string => line.slice(INIT.statusPathAt);
const unquote = (p: string): string => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p);

/** With `--untracked-files=all` git lists every file it can reach — so a directory that still arrives whole,
 *  with a trailing slash, is one it refused to descend into: another repository. That is the detection, and it
 *  costs nothing extra. */
const isDir = (p: string): boolean => p.endsWith('/');

const firstSegment = (p: string): string => p.split('/')[0] ?? p;

const tally = (paths: readonly string[]): readonly Skip[] => {
  const counts = new Map<string, number>();
  for (const p of paths) counts.set(firstSegment(p), (counts.get(firstSegment(p)) ?? 0) + 1);
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
};

const manifestsIn = async (folder: string): Promise<{ readonly manifests: readonly string[]; readonly dirs: readonly string[] }> => {
  const entries = await tryCatch(() => readdir(folder, { withFileTypes: true }));
  if (!entries.ok) return { manifests: [], dirs: [] };
  return {
    manifests: MANIFEST_NAMES.filter((m) => entries.value.some((e) => e.isFile() && e.name === m)),
    dirs: entries.value.filter((e) => e.isDirectory()).map((e) => e.name),
  };
};

/** How many files the folder holds outside the generated directories, counted **only far enough to answer**.
 *
 *  The size cap cannot ask for an exact number: counting is the expensive walk the cap exists to avoid. So this
 *  stops at the cap, and the caller compares with `>=`. It also stops at a deadline, and a folder that could
 *  not be counted in that long is reported as being at the cap — a refusal, which is the safe direction for a
 *  question whose yes is irreversible.
 *
 *  It is the shared walker (R7), which skips dotfiles, so this under-counts them. That is fine for what it is
 *  asked — "is this one project, or somebody's whole disk" — and it is deliberately not the number the card
 *  shows: that one is git's, from `inspect`, and it counts everything. */
export const countFiles = async (folder: string): Promise<number> => {
  let seen = 0;
  const walked = walkFiles(folder, { skip: new Set(BULK_DIRS), maxDepth: INIT.countDepth, limit: INIT.maxFiles }, (e) => {
    if (!e.isDirectory) seen += 1;
  });
  const timer = new Promise<'slow'>((resolve) => {
    setTimeout(() => {
      resolve('slow');
    }, INIT.countMs).unref();
  });
  return (await Promise.race([walked.then(() => 'done' as const), timer])) === 'slow' ? INIT.maxFiles : seen;
};

/** What is known about a folder git could not be asked about: nothing, and that fact. Every field is empty and
 *  `probed` is false, so a caller that forgets to check reads it as "no files", which is why `probed` exists. */
const blindOf = (ignore: string, failure: ProbeFailure): Inspection => ({ probed: false, failure, takes: 0, skips: [], protected: [], risky: [], nested: [], ignore });

/** What went wrong, from what the folder and the error say. `ENOENT` on the folder itself is the commonest —
 *  a folder picked and then moved, or a path typed that never existed — and it is the one git reports as
 *  `fatal: this operation must be run in a work tree`, which is not a sentence anybody can act on. */
const DENIED: ReadonlySet<unknown> = new Set(['EACCES', 'EPERM']);
const codeOf = (e: unknown): unknown => (isObject(e) ? e['code'] : undefined);
const failureOf = async (folder: string, e: unknown): Promise<ProbeFailure> => {
  const said = e instanceof Error ? e.message : String(e);
  if (!existsSync(folder)) return { kind: 'missing', detail: said };
  // git says in words alone that it was kept out, so the folder is opened to ask.
  const opened = await tryCatch(async () => { await (await opendir(folder)).close(); });
  if (DENIED.has(codeOf(e)) || (!opened.ok && DENIED.has(codeOf(opened.error)))) return { kind: 'denied', detail: said };
  if (isObject(e) && e['killed'] === true) return { kind: 'timeout', detail: said };
  // git's own first line, which is the half worth showing: the rest is the command it was given.
  return { kind: 'git', detail: (said.split('\n').find((l) => l.trim() !== '') ?? said).trim() };
};

/** git's answer, asked the expensive way first. `--ignored=traditional` lists every ignored *file*, the only way to say
 *  "node_modules 12904" (`matching` collapses a wholly-ignored directory to one line). It costs a line per ignored
 *  file, so past the buffer or the deadline the cheap form answers, and the card names what is skipped without a number. */
const statusOf = async (gitDir: string, folder: string): Promise<{ readonly stdout: string } | { readonly failed: unknown }> => {
  const ask = (mode: string): Promise<{ readonly stdout: string }> =>
    // Run **in** the folder it asks about: git reads its own cwd first, and a daemon whose start folder had been
    // deleted answered `Unable to read current working directory` — for every folder (2026-09-16).
    run('git', ['--git-dir', join(gitDir, '.git'), '--work-tree', folder, 'status', '--porcelain', '--untracked-files=all', `--ignored=${mode}`], {
      cwd: folder,
      timeout: INIT.probeMs,
      maxBuffer: INIT.probeBuffer,
    });
  const full = await tryCatch(() => ask('traditional'));
  if (full.ok) return { stdout: full.value.stdout };
  const cheap = await tryCatch(() => ask('matching'));
  return cheap.ok ? { stdout: cheap.value.stdout } : { failed: cheap.error };
};

/** The proposed ignore file, and git's own answer to what it leaves; bounded, as a client waits on it. */
export const inspect = async (folder: string): Promise<Inspection> => {
  const found = await manifestsIn(folder);
  // A folder's own `.gitignore` stays as it is and git honours it; where it misses a secret, `risky` says so.
  const ignore = existsSync(join(folder, '.gitignore')) ? '' : ignoreFor(found);
  const made = await tryCatch(() => mkdtemp(join(tmpdir(), 'briefy-inspect-')));
  if (!made.ok) return blindOf(ignore, await failureOf(folder, made.error));
  // The probe's own git goes with its answer (task row 83): it was left behind, one folder per offer to make a repo.
  try {
    return await probed(folder, ignore, join(made.value, 'git'));
  } finally {
    await rm(made.value, { recursive: true, force: true });
  }
};

/** The probe itself, in a git of its own at `gitDir` that nothing else reads. */
const probed = async (folder: string, ignore: string, gitDir: string): Promise<Inspection> => {
  const started = await tryCatch(() => run('git', ['init', '-q', gitDir], { timeout: INIT.probeMs }));
  if (!started.ok) return blindOf(ignore, await failureOf(folder, started.error));
  const excluded = await tryCatch(() => writeFile(join(gitDir, '.git', 'info', 'exclude'), ignore, 'utf8'));
  if (!excluded.ok) return blindOf(ignore, await failureOf(folder, excluded.error));
  const status = await statusOf(gitDir, folder);
  if ('failed' in status) return blindOf(ignore, await failureOf(folder, status.failed));
  const lines = status.stdout.split('\n').filter((l) => l.trim() !== '');
  const ignored = lines.filter((l) => l.startsWith('!!')).map((l) => unquote(pathOf(l)));
  const taken = lines.filter((l) => !l.startsWith('!!')).map((l) => unquote(pathOf(l)));
  const nested = taken.filter(isDir).filter((d) => existsSync(join(folder, d, '.git')));
  const files = taken.filter((p) => !isDir(p));
  const sizes = await Promise.all(files.map(async (p) => { const at = await tryCatch(() => stat(join(folder, p))); return at.ok ? at.value.size : 0; }));
  // A secret by its name or by what it holds (a value of your environment, a credential's format); past the budget, named.
  const { read, unread } = withinBudget(files, sizes, INIT.secretReadBytes), named = (p: string): boolean => riskOf(p) === 'secret';
  const risky = await secretFiles(folder, [...read, ...unread.filter(named)], { known: secretsKnown().map((k) => k.value), held: [] });
  return {
    probed: true,
    bytes: sizes.reduce((sum, n) => sum + n, 0),
    takes: files.length,
    skips: tally(ignored),
    protected: ignored.filter((p) => riskOf(p) === 'secret'),
    risky: risky.secret.map((f) => f.path),
    unread: unread.filter((p) => !named(p)),
    nested,
    ignore,
  };
};
