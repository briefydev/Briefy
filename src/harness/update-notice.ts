// The daemon's half of "a newer Briefy" (T30 row 3): the release's signed `latest.json` read once a day — over
// `fetch`, a miss ignored — and folded into the config's `update` block; and the line an attach greets with, read
// off that block and moved on (`core/update-check.ts`). **An install updates itself** (the owner, 2026-10-13, as agent
// CLIs do): a copy the install laid out (`core/versions.ts`) fetches the newer binary and moves its link
// (`self-update.ts`), and the daemon restarts onto it at its next safe point (`safe-update.ts`) — the next attach
// says `updated to X`. `update.auto` false, a checkout or an npm install: the line alone. Never a fetch in tests or
// under an eval set: those daemons have no business on the network; and none at all when `update.check` is false.
import type { Config } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import { dueForCheck, greeting, newer, noticed } from '../core/update-check.js';
import { installedAs, runningCopy, upgradeWith } from './install.js';
import { latestRelease, releaseBase, updateTo, type Latest, type Updated } from './self-update.js';

export type NoticeDeps = {
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  /** This copy's version, or null where none is known (a checkout with no manifest): then nothing is said. */
  readonly version: () => string | null;
  /** The release's newest, its signature checked, or why not: the network, replaced in a test. */
  readonly latest?: () => Promise<Result<Latest, string>>;
  /** This copy brought to `latest`: an install's own update, nothing anywhere else. Replaced in a test. */
  readonly install?: (latest: Latest, current: string) => Promise<Result<Updated, string>>;
  /** The daemon restarted at its next safe point: onto the version the link names now. */
  readonly restart?: () => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly env?: NodeJS.ProcessEnv;
};

/** Whether this daemon may ask the network at all: not a test's, not an eval's. */
export const mayFetch = (env: NodeJS.ProcessEnv): boolean => env['BRIEFY_EVAL_SET'] === undefined && env['NODE_ENV'] !== 'test' && env['VITEST'] === undefined;

/** The one-line install's own update; a checkout, an npm install or a binary standing alone has the line alone. */
const installHere = (env: NodeJS.ProcessEnv) => (latest: Latest, current: string): Promise<Result<Updated, string>> => {
  const copy = runningCopy(env);
  return installedAs(copy) === 'line' ? updateTo({ layout: copy.layout, current, latest, base: releaseBase(env) }) : Promise.resolve(ok({ current }));
};

/** How often the daemon looks whether the day's check is due (`dueForCheck`): a daemon runs for days. */
const LOOK_EVERY_MS = 3_600_000;

export type UpdateNotice = {
  /** The check, when it is due: the release asked, the answer kept, and an install brought to it. Quiet otherwise. */
  readonly check: () => Promise<void>;
  /** The check now and every hour after, for as long as the daemon lives. */
  readonly watch: () => void;
  /** What an attach greets with — `updated to …`, `briefy 0.2.0 is out · <how, upgradeWith>` — once;
   *  '' when there is nothing to say. Saying it moves the snooze on. */
  readonly greet: () => Promise<string>;
};

export const updateNotice = (d: NoticeDeps): UpdateNotice => {
  const now = d.now ?? Date.now;
  const env = d.env ?? process.env;
  const latest = d.latest ?? (() => latestRelease({ base: releaseBase(env) }));
  const install = d.install ?? installHere(env);
  /** This copy brought to `release` where it is newer and `update.auto` is on; the daemon restarts onto it. */
  const bring = async (release: Latest): Promise<void> => {
    const current = d.version();
    if (current === null || !d.config().update.auto || !newer(release.version, current)) return;
    const done = await install(release, current).catch((e: unknown) => err(String(e)));
    if (!done.ok) d.log?.(`update to ${release.version}: ${done.error}`);
    else if ('to' in done.value) d.restart?.();
  };
  const check = async (): Promise<void> => {
    if (!mayFetch(env) || !dueForCheck(d.config().update, now())) return;
    // A release that does not answer — no network, a slow morning — is a miss, never a throw.
    const got = await latest().catch(() => err('the release did not answer'));
    await d.save({ update: noticed(d.config().update, got.ok ? got.value.version : '', now()) });
    if (got.ok) await bring(got.value);
  };
  return {
    check,
    watch: () => {
      void check();
      setInterval(() => void check(), LOOK_EVERY_MS).unref();
    },
    greet: async () => {
      const current = d.version();
      if (current === null) return '';
      const g = greeting(d.config().update, current, now(), upgradeWith());
      if (JSON.stringify(g.next) !== JSON.stringify(d.config().update)) await d.save({ update: g.next });
      return g.line;
    },
  };
};
