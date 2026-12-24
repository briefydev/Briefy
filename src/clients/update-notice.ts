// The daemon's half of "a newer Briefy" (T30 row 3): the release's signed `latest.json` read as a window opens and
// every hour — over `fetch`, a miss ignored — and folded into the config's `update` block. **An install updates itself** (the owner, 2026-10-13, as
// agent CLIs do): a copy the install laid out (`core/versions.ts`) fetches the newer binary and moves its link
// (`self-update.ts`), and the daemon restarts onto it at its next safe point (`safe-update.ts`). Each step is said to
// `phase`, which the status line's pill draws (`clients/update-pill.ts`). `update.auto` false, a checkout or an npm
// install: the pill says the release is out. Never a fetch in tests or under an eval set; none with `update.check` false.
import type { Config } from '../core/config.js';
import { err, type Result } from '../core/result.js';
import { newer, noticed, type UpdateShown } from '../core/update-check.js';
import { installedAs, runningCopy } from '../harness/install.js';
import { latestRelease, newestRelease, releaseBase, type Latest, type Newest } from '../core/latest-release.js';
import { updateTo, type Updated } from '../harness/self-update.js';

export type NoticeDeps = {
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  /** This copy's version, or null where none is known (a checkout with no manifest): then nothing is said. */
  readonly version: () => string | null;
  /** The release's newest, its signature checked, or why not: the network, replaced in a test. */
  readonly latest?: () => Promise<Result<Latest, string>>;
  /** The same for a person who asked (`core/latest-release.ts newestRelease`). */
  readonly newest?: () => Promise<Result<Newest, string>>;
  /** This copy brought to `latest`: an install's own update, nothing anywhere else. Replaced in a test. */
  readonly install?: (latest: Latest, current: string, percent: (p: number) => void) => Promise<Result<Updated, string>>;
  /** The daemon restarted at its next safe point: onto the version the link names now. */
  readonly restart?: () => void;
  /** Where an install's own update stands: downloading, installed and waiting for the restart, or failed and why. */
  readonly phase?: (p: UpdateShown | null) => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly env?: NodeJS.ProcessEnv;
};

/** Whether this daemon may ask the network at all: not a test's, not an eval's. */
export const mayFetch = (env: NodeJS.ProcessEnv): boolean => env['BRIEFY_EVAL_SET'] === undefined && env['NODE_ENV'] !== 'test' && env['VITEST'] === undefined;

/** The one-line install's own update; null for a copy that does not update itself — a checkout, an npm install, a
 *  binary standing alone — whose pill says the release is out. */
const installHere = (env: NodeJS.ProcessEnv): NonNullable<NoticeDeps['install']> | null => {
  const copy = runningCopy(env);
  return installedAs(copy) === 'line' ? (latest, current, percent) => updateTo({ layout: copy.layout, current, latest, base: releaseBase(env), percent }) : null;
};

/** Where an install's answer leaves the update: failed and why, installed and waiting for the restart, or over. */
const afterInstall = (done: Result<Updated, string>, version: string): UpdateShown | null =>
  !done.ok ? { kind: 'failed', version, how: done.error } : 'to' in done.value ? { kind: 'restart', version, how: '' } : null;

/** How often the daemon asks the release by itself, beside each window that opens: a daemon runs for days. */
const LOOK_EVERY_MS = 3_600_000;

export type UpdateNotice = {
  /** The release asked, the answer kept, and an install brought to it — a download that failed gone on with. Says why
   *  the release did not answer, '' where it did or was not asked. `doubted`: a person asked, and is told before
   *  anything is fetched why a newer release may be out, where one may. */
  readonly check: (doubted?: (why: string) => void) => Promise<string>;
  /** The check now and every hour after, for as long as the daemon lives. */
  readonly watch: () => void;
};

export const updateNotice = (d: NoticeDeps): UpdateNotice => {
  const now = d.now ?? Date.now;
  const env = d.env ?? process.env;
  const latest = d.latest ?? (() => latestRelease({ base: releaseBase(env) }));
  const newest = d.newest ?? (() => newestRelease({ base: releaseBase(env) }));
  const install = d.install ?? installHere(env);
  /** The version installed and waiting for the restart: a look meanwhile fetches it no second time. */
  let ready = '';
  /** Whether this copy takes `release` by itself: a version to compare, `update.auto` on, and the release newer and not `ready`. */
  const takes = (release: Latest, current: string | null): current is string => current !== null && d.config().update.auto && release.version !== ready && newer(release.version, current);
  let bringing = false;
  /** This copy brought to `release` where it takes it, one download at a time; the daemon restarts onto it. */
  const bring = async (release: Latest): Promise<void> => {
    const current = d.version(), version = release.version;
    if (install === null || bringing || !takes(release, current)) return;
    bringing = true;
    const getting = (how: string): void => { d.phase?.({ kind: 'getting', version, how }); };
    getting('');
    const done = await install(release, current, (p) => { getting(`${String(p)}%`); }).catch((e: unknown) => err(String(e)));
    bringing = false;
    if (!done.ok) d.log?.(`update to ${version}: ${done.error}`);
    const next = afterInstall(done, version);
    d.phase?.(next);
    if (next?.kind !== 'restart') return;
    ready = version;
    d.restart?.();
  };
  const askedBy = async (doubted: (why: string) => void): Promise<Result<Latest, string>> => { const got = await newest(); if (got.ok) doubted(got.value.doubt); return got; };
  const check = async (doubted?: (why: string) => void): Promise<string> => {
    if (!mayFetch(env) || !d.config().update.check) return '';
    // A release that does not answer — no network, a slow morning — is a miss, never a throw.
    const got = await (doubted === undefined ? latest() : askedBy(doubted)).catch(() => err('the release did not answer'));
    await d.save({ update: noticed(d.config().update, got.ok ? got.value.version : '', now()) });
    if (got.ok) await bring(got.value);
    return got.ok ? '' : got.error;
  };
  return {
    check,
    watch: () => {
      void check();
      setInterval(() => void check(), LOOK_EVERY_MS).unref();
    },
  };
};
