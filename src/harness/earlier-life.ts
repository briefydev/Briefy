// **What an earlier life left, given back at boot** (task rows 83 and 86, 2026-10-07). A clean stop takes away what a run
// made for itself; a killed or crashed daemon, a cut-short film, a test that ended mid-run do not, and nothing else ever
// would. Measured that day: six throwaway checkouts of ~24 MB and four folder probes in the owner's temp dir, sixteen
// terminal files from 8 September on, a jailed CLI's launcher from 29 August, two MCP doors' tokens of daemons long
// gone, eighteen screenshot folders of tasks finished weeks before, a dropped picture from 24 September, and a
// `client.log` grown to 2 MB in three weeks.
//
// Two moments. **Before this life makes anything** (`clearRunFiles`, `trimLogs`): the files a run keeps while it lives
// are an earlier run's — the single-daemon guard has passed, and nothing of this one exists yet. **Behind the boot**
// (`afterBoot`): what is only disk, by age or by a row that says its task is spent.
import { closeSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { KEPT, WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { plural } from '../core/words.js';
import { taskRows, type Store } from '../memory/store.js';
import { forgetWorkerPlugins } from '../workers/vendor-home.js';
import { removeWhere, setAsideBefore } from '../workers/left-behind.js';
import { dropEndedCopies } from '../workers/left-copies.js';
import { CHAT_PICTURES, CHECKOUT_PICTURES, scratchKey } from '../workers/scratch.js';
import { namedCheckouts } from './reclaim.js';
import { EDITS } from './snapshot.js';

const DAY_MS = 86_400_000;
/** The daemon's own temp folders, by the prefix each maker gives them: a re-gate's throwaway checkout
 *  (`throwaway.ts`, now under the home), a folder probe's own git (`inspect.ts`). A day untouched is an earlier life's;
 *  a checkout whose maker is gone and that nothing uses goes at once (`workers/left-copies.ts`). */
const LEFT: readonly string[] = ['briefy-checkout-', 'briefy-inspect-'];
/** What a run keeps under the home while it lives, each made again by the next: a terminal's FIFO and tty name
 *  (`workers/pty.ts` before task row 128: an older Briefy's home still holds them), a jailed CLI's launcher (`workers/codex.ts`), a forwarder's socket (`workers/forward.ts`), an
 *  MCP door's token (`providers/mcp-http.ts`), a worker's hook answers (`workers/hooks.ts`). */
const RUN_DIRS: readonly string[] = ['ptys', 'jails', 'bridge', 'mcp', 'answers', 'tmp'];
/** A task that ends here: its screenshots are read no more once it has been left a week. */
const ENDED: ReadonlySet<string> = new Set(['done', 'failed', 'merged']);

/** Untouched `days` before `now`, by the entry's own modified time. */
const olderThan = (dir: string, now: number, days: number) => async (name: string): Promise<boolean> => {
  const seen = await tryCatch(() => stat(join(dir, name)));
  return seen.ok && now - seen.value.mtimeMs >= days * DAY_MS;
};

/** Remove each of the daemon's own temp folders untouched for a day; the ones it removed, by name. */
export const sweepTempLeftovers = (dir: string = tmpdir(), now: number = Date.now()): Promise<readonly string[]> => {
  const aged = olderThan(dir, now, 1);
  return removeWhere(dir, (name) => LEFT.some((prefix) => name.startsWith(prefix)) && aged(name));
};

/** Empty each of the home's run folders; how many entries went. Only before this life has made anything. */
export const clearRunFiles = async (home: string, kept: readonly string[] = []): Promise<number> => {
  const gone = await Promise.all(RUN_DIRS.filter((dir) => !kept.includes(dir)).map((dir) => removeWhere(join(home, dir), () => true)));
  return gone.reduce((n, names) => n + names.length, 0);
};

/** Each log past the cap cut back to its newest part, from the start of a line. Written in place: every writer opens a
 *  log to append (`cli.ts`, launchd, systemd's `append:`), so the daemon's own next line lands after what is kept. */
export const trimLogs = (files: readonly string[], kept: { readonly cap: number; readonly keep: number } = { cap: KEPT.logCapBytes, keep: KEPT.logKeptBytes }): readonly string[] =>
  files.filter((file) => {
    const size = attempt(() => statSync(file).size);
    if (!size.ok || size.value <= kept.cap) return false;
    return attempt(() => {
      const fd = openSync(file, 'r');
      const tail = Buffer.alloc(kept.keep);
      const read = readSync(fd, tail, 0, kept.keep, size.value - kept.keep);
      closeSync(fd);
      const text = tail.subarray(0, read).toString('utf8');
      writeFileSync(file, text.slice(text.indexOf('\n') + 1));
    }).ok;
  });

/** The screenshots of each task finished and left `WORKER.reclaimAfterDays`: what showed its work is read no more. A
 *  folder no row names is not known to be spent, and stays. */
const spentShots = (store: Pick<Store, 'tasks'>, now: number) => {
  const cutoff = now - WORKER.reclaimAfterDays * DAY_MS;
  const rows = new Map(taskRows(store).map((r) => [r.id, r]));
  return (name: string): boolean => {
    const row = rows.get(name);
    return row !== undefined && ENDED.has(row.state) && row.updatedAt <= cutoff;
  };
};

/** Behind the boot: the temp dir's leftovers, the plugins a worker's CLI fetched, spent tasks' screenshots and old
 *  dropped pictures — each line to log, one per kind that removed anything. */
export const afterBoot = async (o: { readonly store: Pick<Store, 'tasks' | 'goals'>; readonly home: string; readonly tmp?: string; readonly now?: number }): Promise<readonly string[]> => {
  const now = o.now ?? Date.now(), named = namedCheckouts(o.store), live = new Set((named ?? []).map((c) => scratchKey(c))), checks = join(o.home, basename(paths.checks));
  const weekOld = (dir: string): Promise<readonly string[]> => removeWhere(join(o.home, dir), olderThan(join(o.home, dir), now, WORKER.reclaimAfterDays));
  const unheld = (dir: string): Promise<readonly string[]> => removeWhere(join(o.home, dir), async (name) => named !== null && !live.has(name) && (await olderThan(join(o.home, dir), now, 0)(name)));
  const [temp, cut, plugins, shots, drops, chat, edits, scratch, pages, aside] = await Promise.all([
    sweepTempLeftovers(o.tmp ?? tmpdir(), now),
    sweepTempLeftovers(checks, now).then(async (aged) => [...aged, ...(await dropEndedCopies(checks))]),
    forgetWorkerPlugins(join(o.home, 'vendor')),
    removeWhere(join(o.home, 'shots'), spentShots(o.store, now)),
    weekOld('drops'),
    weekOld(CHAT_PICTURES),
    // The copies `^Z` puts back a file the chat changed from (task row 99): a week on, nobody undoes that change.
    weekOld(EDITS),
    // A worker's scratch (`scratch.ts`) a crash left, kept with `tmp` for a room holder (`clearRunFiles`): one no row's
    // checkout holds, made before this life, goes. A store that cannot be read keeps them all.
    unheld('tmp'),
    unheld(CHECKOUT_PICTURES),
    setAsideBefore(o.home, o.now ?? performance.timeOrigin),
  ]);
  const said: readonly { readonly names: readonly string[]; readonly what: string }[] = [
    { names: temp, what: `${plural(temp.length, 'temp folder')} an earlier daemon left` },
    { names: cut, what: `${plural(cut.length, 'throwaway checkout')} an earlier daemon left` },
    { names: plugins, what: `the plugin downloads in ${plural(plugins.length, 'worker home')}` },
    { names: shots, what: `the screenshots of ${plural(shots.length, 'task')} finished a week ago or more` },
    { names: [...drops, ...chat], what: `${plural(drops.length + chat.length, 'picture')} dropped, or taken of a page for the chat, a week old or more` },
    { names: edits, what: `the copies of ${plural(edits.length, 'file')} the chat changed, kept for ^Z, a week old or more` },
    { names: scratch, what: `${plural(scratch.length, 'worker scratch folder')} no task holds` },
    { names: pages, what: `the page pictures of ${plural(pages.length, 'checkout')} no task holds` },
    { names: aside, what: `${plural(aside.length, 'folder')} Briefy had set aside` },
  ];
  return said.flatMap(({ names, what }) => (names.length === 0 ? [] : [`boot: removed ${what} (${names.join(', ')})`]));
};

