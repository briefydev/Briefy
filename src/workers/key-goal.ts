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

/** About what a goal uses, in round figures: an estimate, never a bound. */
const TYPICAL = { input: 0, output: 2_000, cacheRead: 50_000, cacheWrite: 20_000 } as const;
const TENS = 10;
/** Rounded up to one figure, as an estimate knows no more. */
const aboutUsd = (model: string): string => {
  const usd = costUsd(model, TYPICAL);
  if (usd === null) return 'price unknown';
  const step = Math.max(CENT, TENS ** Math.floor(Math.log10(Math.max(usd, CENT))));
  return `about $${(Math.ceil(usd / step) * step).toFixed(CENTS)} for a typical goal, an estimate: a long one costs more`;
};

/** A key's yes, as it stands: `given` is read afresh each time, so a yes taken back is asked for again. */
export type Yes = { readonly name: string; readonly word: string; /** Whether the key is still the one the goal was opened on. */ readonly stands: () => boolean; readonly given: () => boolean; readonly give: () => void };
/** Asked before each message of a goal: whether its key still stands, and for the user's yes where that key has none. */
export const yesAsk = (yes: Yes, model: string) => async (card: DriveDeps['card']): Promise<End | null> => {
  const gone: End = { by: 'needs user', said: `your ${yes.name} was changed or switched off, so this goal stopped. Send it again to go on` };
  if (!yes.stands()) return gone;
  if (yes.given()) return null;
  const said = await card({ tool: 'mcp__briefy__browser', input: { model }, what: `run browser goals on your ${yes.name}, ${model}: ${aboutUsd(model)}`, blastRadius: `it spends money on your key. Each answer says what its goal cost. Briefy keeps a yes for this key; /key ${yes.word} ask takes it back`, reversible: false });
  if (said === 'allowed' && !yes.stands()) return gone;
  if (said === 'allowed') { yes.give(); return null; }
  const how = `browser goals on your ${yes.name} need your yes: send the goal again and allow it`;
  return { by: said === 'refused' ? 'refused' : 'needs user', said: how };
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
