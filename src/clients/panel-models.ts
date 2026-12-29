// What the side panel shows of the chat's model: the rows of the terminal's `/model` list, in the words it says them in.
import type { PanelModel, ToPanel } from '../browser/protocol.js';
import { frontListResult, type FrontListResult } from '../core/rpc.js';
import type { Client } from '../ui/client.js';
import { groupOf, rideOf, rowName } from '../ui/screens/model-words.js';
import { HEADING } from '../ui/screens/picker-rows.js';

type Models = Extract<ToPanel, { type: 'models' }>;

/** The panel starts no sign-in, so such a row says where one is made. */
const SIGN_IN = 'sign in from the terminal';

/** Every row the chat can be on; one that only runs tasks is not the chat's. */
export const modelsOf = ({ fronts }: Pick<FrontListResult, 'fronts'>): PanelModel[] => fronts.filter((f) => f.taskOnly === undefined).map((f) => {
  const out = f.login?.signedIn === false, ride = rideOf({ ...f, mark: '' }, { said: true });
  return { id: f.id, name: rowName(f), group: groupOf(f, fronts) ?? HEADING[f.quota], said: out ? `${ride} · ${SIGN_IN}` : ride, ...(f.selected ? { on: true } : {}), ...(out ? { off: true } : {}) };
});

/** The list as the daemon last said it, and the choices still waiting for the answers before them. */
export const chatModels = (client: Pick<Client, 'call'>, tell: (m: Models) => void): { readonly read: () => Promise<void>; readonly waits: (id: string, chosen: () => Promise<void>) => Promise<void> } => {
  let models: PanelModel[] = [], reads = 0;
  const waiting: string[] = [];
  const say = (): void => {
    const last = waiting.at(-1), next = models.find((m) => m.id === last)?.name;
    tell({ type: 'models', models, ...(next === undefined ? {} : { next }) });
  };
  const read = async (): Promise<void> => {
    const mine = reads += 1;
    const list = await client.call('front.list');
    const parsed = list.ok ? frontListResult.safeParse(list.value) : null;
    // An older read that comes back late says what no longer holds.
    if (parsed?.success !== true || mine !== reads) return;
    models = modelsOf(parsed.data);
    say();
  };
  return {
    read,
    waits: async (id, chosen) => {
      waiting.push(id);
      say();
      await chosen();
      waiting.splice(waiting.indexOf(id), 1);
      await read();
    },
  };
};
