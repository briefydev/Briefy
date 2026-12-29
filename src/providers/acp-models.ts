// **The models an agent CLI offers its chat.** The protocol says them in one place, the session it opens: a `select`
// option of category `model`, with the value it stands on and those it takes. So they are learned from the session the
// person's own chat opens, never from one opened to ask, and kept for the picker (`catalog.ts learned`).
import { z } from 'zod';
import type { Wire } from './acp-wire.js';
import { namedModels, type Named } from './acp-names.js';
import { discovered, learned, namesIn, type Family } from './catalog.js';

const value = z.object({ value: z.string().min(1), name: z.string().optional().catch(undefined) });
const option = z.object({
  id: z.string(), category: z.string(), currentValue: z.string(),
  // Flat, or in named groups.
  options: z.array(z.union([value, z.object({ options: z.array(value) })])),
});
/** Whether a setting a session offers is its model. */
export const isModel = (o: unknown): boolean => option.safeParse(o).data?.category === 'model';
type Offer = { readonly option: string; readonly on: string; readonly models: readonly string[]; /** What the CLI calls each, by its value. */ readonly names: Readonly<Record<string, string>> };

/** What a session's own answer says of its models, or of the values of another setting; null where it says none. */
export const offerIn = (answer: Readonly<Record<string, unknown>>, category = 'model'): Offer | null => {
  const options = z.array(z.unknown()).safeParse(answer['configOptions']).data ?? [];
  const at = options.map((o) => option.safeParse(o).data).find((o) => o?.category === category);
  if (at === undefined) return null;
  const all = at.options.flatMap((o) => ('value' in o ? [o] : o.options));
  const names = all.map((o) => [o.value, (o.name ?? '').replace(/\s+/gu, ' ').trim()] as const).filter(([, name]) => name !== '');
  return { option: at.id, on: at.currentValue, models: [...new Set(all.map((o) => o.value))], names: Object.fromEntries(names) };
};

const familyOf = (front: string): Family => `acp:${front}`;
/** The models this CLI's last session offered, each with what it is called. */
export const modelsOf = (front: string): ReadonlyMap<string, Named> => namedModels(discovered(familyOf(front)), namesIn(familyOf(front)));

type Answer = Readonly<Record<string, unknown>>;
/** The session put on `pick`, or refused in words where it will not stand there: another model never answers in its
 *  place. What the session said last of its options. */
const putOn = async (wire: Wire, made: Answer, offer: Offer | null, pick: string): Promise<Answer> => {
  if (offer?.on === pick) return made;
  if (offer?.models.includes(pick) !== true) throw new Error(`this CLI does not offer ${pick} now — /model lists what it does`);
  const said = await wire.call('session/set_config_option', { sessionId: made['sessionId'], configId: offer.option, value: pick }), now = offerIn(said);
  if (now?.on !== pick) throw new Error(`this CLI did not take ${pick}${now === null ? '' : ` and stayed on ${now.on}`} — /model lists what it offers`);
  return { ...made, configOptions: said['configOptions'] };
};

/** Keeps what a new session offers, and puts it on the model you chose, if you chose one: its answer, as it stands then. */
export const onModel = async (wire: Wire, made: Answer, o: { readonly front?: string | undefined; readonly pick?: string | undefined }): Promise<Answer> => {
  const offer = offerIn(made);
  if (offer !== null && o.front !== undefined) learned(familyOf(o.front), offer.models, offer.names);
  return o.pick === undefined ? made : putOn(wire, made, offer, o.pick);
};
