// The money of a browser goal held on an API key: what it cost so far, and the day's limit it stops or asks at.
import type { DriveDeps } from '../drive/drive.js';
import type { End } from '../drive/program.js';
import { costUsd } from '../providers/models.js';
import type { Usage } from '../providers/types.js';

/** `over`: '' while the day has room, else what was spent and the limit. `own`: the user set that limit. */
export type Day = { readonly over: string; readonly own: boolean };

const CENTS = 2, CENT = 0.01;
/** A use that was not said has no price either. */
export const costTally = (asked: string): { readonly priced: <U extends Usage & { readonly model?: string | undefined }>(used: U) => U & { readonly costUsd: number }; readonly said: () => string } => {
  let usd = 0, known = true;
  return {
    priced: (used) => {
      const cost = used.cacheKnown === false ? null : costUsd(used.model ?? '', used) ?? costUsd(asked, used);
      if (cost === null) known = false; else usd += cost;
      // The ledger has no word for an unknown price: $0 on a key's row is read as one.
      return { ...used, costUsd: cost ?? 0 };
    },
    said: () => (!known ? 'price unknown' : usd > 0 && usd < CENT ? 'under $0.01' : `$${usd.toFixed(CENTS)}`),
  };
};

/** What the user can do about it, as the goal's caller is told: another goal would only stop there again. */
const lift = (over: string): string => `raise the day’s limit with “/budget day <usd>”, or wait: ${over}`;
/** Read afresh each time, as other work spends beside the goal. `held`: before every request, the user's own limit alone,
 *  as nobody can be asked there. `may`: before each message, where a card can wait outside the goal's time. */
export const dayAsk = (day: () => Day): { readonly held: () => Promise<string>; readonly may: (card: DriveDeps['card']) => Promise<End | null> } => {
  let allowed = false;
  const stops = ({ over, own }: Day): string => (over !== '' && own ? lift(over) : '');
  return {
    held: () => Promise.resolve(stops(day())),
    may: async (card) => {
      const now = day(), why = stops(now);
      if (why !== '') return { by: 'needs user', said: why };
      if (now.over === '' || allowed) return null;
      const said = await card({ tool: 'mcp__briefy__browser', input: { over: now.over }, what: `go on with this browser goal on your API key: ${now.over}`, blastRadius: 'it spends money on your key until the goal ends', reversible: false });
      allowed = said === 'allowed';
      if (allowed) return null;
      return said === 'refused' ? { by: 'refused', said: `going on past the day’s limit: ${now.over}` } : { by: 'needs user', said: lift(now.over) };
    },
  };
};
