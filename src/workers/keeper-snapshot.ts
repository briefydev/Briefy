// The room holder runs from a copy of the code nothing changes (scale step 3, design §4.4 and §7 B1; the owner
// 2026-10-22: "Bundle, keep 3"). Started over the checkout, a holder read modules from it all its life — a thread, a
// lazy import — so a pull or an update changed a holder halfway through its rooms. Now:
// - the compiled binary: the version's own file (`~/.local/share/briefy/versions/<v>/briefy`), never the install's link,
//   which an update moves; the updater keeps every version a holder runs from (`harness/self-update.ts`);
// - over the sources: one bundle of the holder and its threads under `~/.briefy/holders/<hash>`, named by its bytes,
//   so the same code is the same folder; the newest three are kept, and any a holder still runs from;
// - `scale.holderBundle` off: the checkout itself, as before.
// No token or key is in a bundle: the holder asks the daemon for them at the call, as it always has.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { built } from '../core/build-info.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { compiled, self, type Command } from '../core/runtime.js';
import { snapshotsInUse } from './keeper-identity.js';
import { notLink } from './jail-paths.js';

const run = promisify(execFile);
const KEEP = 3;
const BUILD_MS = 60_000;
const HASH_CHARS = 16;
/** The holder's entry and every thread it may start (`core/runtime.ts threadOf`), each flat beside the others. */
const ENTRIES = ['keeper-main', 'vt-thread', 'egress-thread', 'spawn-thread'];
/** What the bundler leaves out, as `scripts/binary.mjs` does: modules a holder's graph names and never runs. */
const EXTERNAL = ['chromium-bidi', 'electron'];
const ENTRY_FILE = 'keeper-main.js';

/** Where this holder runs from, said in its identity so nothing removes it while it runs: its bundle's folder, the
 *  binary's own file, or null over the checkout. */
export const snapshotOf = (): string | null => (built.bundle !== null ? dirname(process.argv[1] ?? '') : compiled ? process.execPath : null);

const holders = (): string => join(paths.home, 'holders');

/** The bundle's bytes, by file name in order: what names its folder. */
const hashOf = async (dir: string): Promise<string> => {
  const hash = createHash('sha256');
  for (const name of (await readdir(dir)).sort()) hash.update(name).update('\0').update(await readFile(join(dir, name)));
  return hash.digest('hex').slice(0, HASH_CHARS);
};

/** The holder bundled from this checkout into `holders/<hash>`, where an identical one is not there already. */
const bundled = async (at: string): Promise<Result<string, string>> => {
  const here = dirname(fileURLToPath(import.meta.url));
  const building = join(at, `.building-${String(process.pid)}-${String(Date.now())}`);
  const made = await tryCatch(async () => {
    await mkdir(building, { recursive: true, mode: 0o700 });
    const sources = ENTRIES.map((name) => join(here, `${name}.ts`));
    await run(process.execPath, ['build', ...sources, '--target=bun', '--format=esm', '--splitting', `--outdir=${building}`, '--entry-naming=[name].[ext]', ...EXTERNAL.flatMap((e) => ['-e', e]), '--define', `BRIEFY_BUNDLE=${JSON.stringify(resolve(here, '..', '..'))}`], { timeout: BUILD_MS });
    const named = join(at, await hashOf(building));
    if ((await tryCatch(() => stat(named))).ok) return named;
    await rename(building, named);
    return named;
  });
  await rm(building, { recursive: true, force: true });
  return made.ok ? ok(made.value) : err(`the room holder could not be bundled: ${made.error.message}`);
};

/** Bundles past the newest `KEEP` go, never one in `kept` (a running holder's, the one just made); a build a crash
 *  left goes too. */
export const pruneBundles = async (kept: readonly string[], at: string = holders()): Promise<number> => {
  if (!notLink(at)) return 0;
  const names = (await tryCatch(() => readdir(at))).ok ? await readdir(at) : [];
  const dated = await Promise.all(names.map(async (name) => ({ name, mtime: (await stat(join(at, name))).mtimeMs })));
  const newest = dated.filter((d) => !d.name.startsWith('.')).sort((a, b) => b.mtime - a.mtime).slice(0, KEEP).map((d) => d.name);
  const keep = new Set([...newest, ...kept.map((dir) => basename(dir))]);
  const gone = dated.filter((d) => !keep.has(d.name) && !(d.name.startsWith('.building-') && Date.now() - d.mtime < BUILD_MS));
  for (const d of gone) await rm(join(at, d.name), { recursive: true, force: true });
  return gone.length;
};

/** Once a new holder answers: the bundles past the newest `KEEP` pruned, every one a holder says it runs from kept — none
 *  where any holder did not say. */
export const keepSnapshots = async (): Promise<number> => {
  const inUse = await snapshotsInUse();
  return inUse.ok ? pruneBundles(inUse.value) : 0;
};

/** How a new holder is started (`keeper-link.ts`). `bundle` is `scale.holderBundle`; `at`, the bundles' folder. */
export const holderCommand = async (o: { readonly bundle: boolean; readonly at?: string }): Promise<Result<Command & { readonly from: string | null }, string>> => {
  if (compiled) return ok({ file: process.execPath, args: ['keeper'], env: process.env, from: process.execPath });
  if (!o.bundle) return ok({ ...self('keeper'), from: null });
  const dir = await bundled(o.at ?? holders());
  return dir.ok ? ok({ file: process.execPath, args: [...process.execArgv, join(dir.value, ENTRY_FILE)], env: process.env, from: dir.value }) : dir;
};
