// A question on Briefy's card that stays open after the hook it was asked from has ended, for a CLI that ends its hooks before
// the user can be expected to answer. The call is refused meanwhile, and the answer is for the next one that is the same.
import { within } from '../core/time.js';
import type { PermissionRequest, RoomPermit } from '../workers/adapter.js';

type Said = Awaited<ReturnType<RoomPermit>>;
type Card = { readonly said: Promise<Said>; readonly down: AbortController; /** The hooks that wait on it now. */ waits: number; /** The turns that ended since it was put up. */ turns: number };
/** A card, and a yes to it that no call has spent, end with the turn after the one it was asked in. */
const TURNS = 2;
/** How long a call waits for its card: its hook, which has already waited for the call to be read, ends itself after
 *  `PTY.askedHookS`. */
const WAITED_MS = 25_000;

/** `ask`: the answer to the card of `key`, given once: `another` where a call that is the same had it, or `open` where there is
 *  none yet. `turnEnded`: a turn of the session's did.
 *  `close`: takes every card down. */
export type LastingCards = { readonly ask: (key: string, req: PermissionRequest, signal: AbortSignal | undefined, how?: { /** Its yes is for every later call of `key`, until `close`. */ readonly keepsYes?: true }) => Promise<Said | 'open' | 'another'>; readonly turnEnded: () => void; readonly close: () => void };
export const lastingCards = (permit: RoomPermit, waitedMs = WAITED_MS): LastingCards => {
  const cards = new Map<string, Card>(), allowed = new Set<string>();
  /** Whether this card was still there to take. */
  const taken = (key: string, card: Card): boolean => cards.get(key) === card && cards.delete(key);
  const put = (key: string, req: PermissionRequest, keepsYes: true | undefined): Card => {
    const down = new AbortController(), card: Card = { said: permit(req, down.signal, { here: true }), down, waits: 0, turns: 0 };
    cards.set(key, card);
    // One that ended with no answer is asked again.
    void card.said.then((said) => { if (said === null) taken(key, card); else if (said === 'allow' && keepsYes === true && taken(key, card)) allowed.add(key); }, () => { taken(key, card); });
    return card;
  };
  /** What is known of a call with no card for it: that it was stopped, or that a kept yes lets it go. */
  const before = (key: string, signal: AbortSignal | undefined): 'allow' | null | undefined => (signal?.aborted === true ? null : allowed.has(key) ? 'allow' : undefined);
  const ended = (key: string, card: Card): void => { if (taken(key, card)) card.down.abort(); };
  return {
    ask: async (key, req, signal, how) => {
      const said = before(key, signal);
      if (said !== undefined) return said;
      const card = cards.get(key) ?? put(key, req, how?.keepsYes);
      // The user stopped the call in the CLI before its hook was let go, so nothing asks any more.
      const stopped = (): void => { if (card.waits === 1) ended(key, card); };
      card.waits += 1;
      signal?.addEventListener('abort', stopped, { once: true });
      try {
        const answer = await within(card.said.then((said) => ({ said })), waitedMs);
        if (answer === null) return 'open';
        return allowed.has(key) || taken(key, card) ? answer.said : answer.said === null ? null : 'another';
      } finally {
        card.waits -= 1;
        signal?.removeEventListener('abort', stopped);
      }
    },
    turnEnded: () => {
      for (const [key, card] of [...cards]) {
        card.turns += 1;
        if (card.turns === TURNS) ended(key, card);
      }
    },
    close: () => { allowed.clear(); for (const [key, card] of [...cards]) ended(key, card); },
  };
};
