// **The chat's effort on an agent's session**: a setting of category `thought_level`, where the agent offers one for its
// model. Only a level it lists is sent. For any other, and where you chose none, the agent's own stays or comes back.
import { tryCatch } from '../core/result.js';
import { offerIn } from './acp-models.js';
import type { Live } from './acp-session.js';
import type { ChatRequest } from './types.js';

const CATEGORY = 'thought_level';
type Answer = Readonly<Record<string, unknown>>;
/** The level a session stands on; null where the agent offers none. */
export const levelOf = (answer: Answer): string | null => offerIn(answer, CATEGORY)?.on ?? null;

type Stood = { readonly now: string; readonly own: string | null; readonly offered: readonly string[] };
const saidOf = ({ now, own, offered }: Stood, chosen: string | null): string => {
  if (chosen === null) return now === own ? `Effort is ${now}, this CLI’s own.` : `Effort stays at ${now}: this CLI ${own === null ? 'does not say which level is its own' : `did not go back to its own, ${own}`}.`;
  if (now === chosen) return `Effort is ${now}.`;
  return offered.includes(chosen) ? `This CLI did not take effort ${chosen}, so it stays at ${now}.` : `This CLI does not offer effort ${chosen} for its model, so it stays at ${now}. It offers ${offered.join(', ')}.`;
};
const NONE = 'This CLI offers no effort setting for its model, so it keeps its own.';

type Offer = NonNullable<ReturnType<typeof offerIn>>;
/** The session moved to `chosen` where that is listed, else to the agent's own level. */
const moved = async (at: Live, { option, on, models }: Offer, chosen: string | null): Promise<void> => {
  const to = chosen !== null && models.includes(chosen) ? chosen : at.ownLevel;
  if (to === null || to === on || !models.includes(to)) return;
  const set = await tryCatch(() => at.wire.call('session/set_config_option', { sessionId: at.session, configId: option, value: to }));
  if (set.ok) at.stands = { ...at.stands, configOptions: set.value['configOptions'] };
};

/** The levels each row's CLI last listed for its model, by the row's id: none listed is an empty list. */
const listed = new Map<string, readonly string[]>();
/** The levels a row's CLI lists; undefined until it has said, with the first line of a chat on it. */
export const listedOn = (row: string): readonly string[] | undefined => listed.get(row);
type Row = { readonly front?: string | undefined; readonly pick?: string | undefined };
const lists = ({ front, pick }: Row, offer: Offer | null): void => {
  if (front !== undefined) listed.set(['acp', front, ...(pick === undefined ? [] : [pick])].join(':'), offer?.models ?? []);
};

/** The session put on the effort you chose, before its line, and what to say of the level in force: null where that was
 *  said last, and where none was ever chosen. */
export const levelled = async (at: Live, effort: ChatRequest['effort'], { shown, ...row }: Row & { readonly shown: { effort: string | null } }): Promise<string | null> => {
  const chosen = effort === undefined || effort === 'none' ? null : effort, offer = offerIn(at.stands, CATEGORY);
  lists(row, offer);
  if (offer !== null) await moved(at, offer, chosen);
  if (chosen === null && shown.effort === null) return null;
  const said = offer === null ? NONE : saidOf({ now: levelOf(at.stands) ?? offer.on, own: at.ownLevel, offered: offer.models }, chosen);
  if (said === shown.effort) return null;
  shown.effort = said;
  return said;
};
