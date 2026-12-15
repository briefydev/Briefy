// The public price list behind the daemon (task row 63): fetched when the kept one is a day old — at boot, and when a
// client reads the model list — kept beside the model catalog, and read from it at the next boot before anything is
// priced (R1: nothing waits on the network). What it fills, and why, is `providers/prices.ts`. The daemon's alone:
// never a fetch in a test or an eval (`mayFetch`), as the release check never is.
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { toError, tryCatch, type Result } from '../core/result.js';
import { fetchPrices, keepPrices, loadPrices, prices, setPrices, type Prices } from '../providers/prices.js';
import { askingWhenStale, type Asking } from './discovery.js';
import { mayFetch } from '../clients/update-notice.js';

/** Beside `models.json`: what the public list priced, and when it was fetched. */
export const pricesPath = (home: string = paths.home): string => join(home, 'prices.json');

/** What the last daemon fetched, made current before the first candidate is priced. */
export const loadPriced = async (file: string): Promise<void> => {
  setPrices(await loadPrices(file));
};

/** A day: a vendor prices a model on the day it ships and seldom after, and the list is five megabytes. */
export const PRICES_STALE_MS = 86_400_000;
/** A fetch that did not land is tried again an hour after it began — not on every read of the model list. */
export const PRICES_RETRY_MS = 3_600_000;

export type Pricing = {
  readonly file: string;
  readonly log: (line: string) => void;
  /** The lists, stubbed by a test; the daemon takes the live ones. */
  readonly fetch?: () => Promise<Result<Prices, string>>;
  readonly clock?: () => number;
  readonly env?: NodeJS.ProcessEnv;
  /** The owner's switch (`config.ts update.prices`), read each time a fetch is due; absent, it is on. */
  readonly on?: () => boolean;
};

/** One fetch at a time, and only on a list a day old. A list that does not answer is one line in the daemon's log and
 *  the kept list stands — the dated table still prices its rows either way. */
export const pricing = (o: Pricing): Asking => {
  const land = async (got: Result<Prices, string>): Promise<void> => {
    if (!got.ok) {
      o.log(`prices: no list answered — ${got.error}`);
      return;
    }
    setPrices(got.value);
    const kept = await tryCatch(() => keepPrices(o.file, got.value));
    if (!kept.ok) o.log(`prices: ${o.file} was not written — ${kept.error.message}`);
  };
  return askingWhenStale({
    ask: async () => { await land(await (o.fetch ?? fetchPrices)()); },
    failed: (e) => { o.log(`prices: the fetch did not finish — ${toError(e).message}`); },
    at: () => prices().at,
    staleMs: PRICES_STALE_MS,
    retryMs: PRICES_RETRY_MS,
    clock: o.clock,
    may: () => o.on?.() !== false && mayFetch(o.env ?? process.env),
  });
};
