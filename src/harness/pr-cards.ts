// **A card never holds up what does not wait on it** (2026-10-28: cards for two PRs stayed up 46 minutes, and none of the
// 19 opened meanwhile was read): the watch goes on past a PR whose card is up, a stop takes the card down, and a card that
// came down unanswered leaves nothing behind — what raised it keeps no outcome, and asks again.
import { toError } from '../core/result.js';
import { WITHDRAWN, cardId, type Asker } from './ask.js';

/** What raised the card ends here: nobody answered, so nothing was decided. */
export class CardDown extends Error {}

/** The cards of one act: `raised` settles once one is up unanswered, `up` while it is, and `down` takes it and any after it. */
export type HeldCard = { readonly asker: Asker; readonly raised: Promise<void>; readonly up: () => boolean; readonly down: () => void };
export const heldCard = (given: Asker): HeldCard => {
  const taken = new AbortController();
  const raised = Promise.withResolvers<undefined>();
  let waiting = false;
  const ask: Asker['ask'] = async (text, options, extra) => {
    const id = extra?.id ?? cardId('q');
    const answer = given.ask(text, options, { ...extra, id, signal: taken.signal });
    waiting = given.pending().some((card) => card.questionId === id);
    if (waiting) raised.resolve(undefined);
    try {
      const said = await answer;
      if (said === WITHDRAWN) throw new CardDown(text);
      return said;
    } finally { waiting = false; }
  };
  return { asker: { ...given, ask }, raised: raised.promise, up: () => waiting, down: () => { taken.abort(); } };
};

type Act = { readonly card: HeldCard; readonly work: Promise<void>; readonly head: string };
/** The acts in flight, one a PR. `begin` settles when its act ends or comes to wait on a card; `held` is the head a card
 *  up was asked of, null where none is. */
export type PrActs = { readonly begin: (id: string, head: string, act: (asker: Asker) => Promise<void>) => Promise<void>; readonly busy: (id: string) => boolean; readonly held: (id: string) => string | null; readonly down: (id: string) => void; readonly stop: () => void; readonly drain: () => Promise<void> };
export const createPrActs = (asker: Asker, failed: (error: Error) => void): PrActs => {
  const acts = new Map<string, Act>();
  const cardOf = (id: string): HeldCard | undefined => acts.get(id)?.card;
  return {
    begin: async (id, head, act) => {
      const card = heldCard(asker);
      const work = (async () => {
        try { await act(card.asker); } catch (error) { if (!(error instanceof CardDown)) throw error; }
      })().finally(() => { acts.delete(id); });
      acts.set(id, { card, work, head });
      if (await Promise.race([work.then(() => false), card.raised.then(() => true)])) work.catch((error: unknown) => { failed(toError(error)); });
    },
    busy: (id) => acts.has(id),
    held: (id) => (cardOf(id)?.up() === true ? acts.get(id)?.head ?? null : null),
    down: (id) => cardOf(id)?.down(),
    stop: () => { for (const act of acts.values()) act.card.down(); },
    drain: async () => { await Promise.allSettled([...acts.values()].map((act) => act.work)); },
  };
};
