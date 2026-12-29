// What the side panel shows of the chat's model: the rows of the terminal's `/model` list, in the words it says them in,
// and the effort it is asked at.
import type { PanelModel, ToPanel } from '../browser/protocol.js';
import type { Stamped } from '../core/events.js';
import { frontListResult, settingsView, type FrontListResult } from '../core/rpc.js';
import { asEffort, OWN_EFFORT, type Effort } from '../harness/effort.js';
import { listedOn } from '../providers/acp-effort.js';
import type { Client } from '../ui/client.js';
import { capital } from '../ui/doing-words.js';
import { cliRowOf, groupOf, rideOf, rowName } from '../ui/screens/model-words.js';
import { HEADING } from '../ui/screens/picker-rows.js';
import { effortOn } from './panel-effort.js';

type Models = Extract<ToPanel, { type: 'models' }>;

/** The panel starts no sign-in, so such a row says where one is made. */
const SIGN_IN = 'sign in from the terminal';
const LOCAL = 'Local';
/** A key of yours pays, or an installed CLI that is signed in with one. */
const billed = (f: FrontListResult['fronts'][number]): boolean => f.quota === 'api' || f.login?.billing === 'api';
/** What a row shows, or its agent does, before it is pressed. */
const marksOf = (f: FrontListResult['fronts'][number]): Pick<PanelModel, 'apart' | 'billed' | 'ownEffort'> => ({ ...(f.apart === undefined ? {} : { apart: f.apart }), ...(billed(f) ? { billed: true } : {}), ...(listedOn(f.id)?.length === 0 ? { ownEffort: true } : {}) });

/** Every row the chat can be on; one that only runs tasks is not the chat's. */
export const modelsOf = ({ fronts }: Pick<FrontListResult, 'fronts'>): PanelModel[] => fronts.filter((f) => f.taskOnly === undefined).map((f, _i, chats) => {
  const out = f.login?.signedIn === false, ride = rideOf({ ...f, mark: '' }, { said: true });
  return { id: f.id, name: rowName(f), group: groupOf(f, fronts) ?? (f.quota === 'local' ? LOCAL : capital(HEADING[f.quota])), said: out ? SIGN_IN : ride, agent: chats.some((x) => x.id === cliRowOf(f.id)) ? cliRowOf(f.id) : f.quota, ...marksOf(f), ...(f.selected ? { on: true } : {}), ...(out ? { off: true } : {}) };
});

/** The chat moved to another model, what it can be on changed, or a setting did. */
const MOVES: ReadonlySet<Stamped['type']> = new Set(['front.selected', 'models.discovered', 'settings.changed']);
const wordIn = settingsView.pick({ effort: true });

type ChatModels = {
  readonly read: () => Promise<void>;
  /** An event of the bus, for what it changes here. */
  readonly hear: (e: Stamped) => void;
  readonly waits: (id: string, chosen: () => Promise<void>) => Promise<void>;
  /** The project's effort set by its word, `set` making the call and saying whether it held; a word that names no level is dropped. */
  readonly tunes: (word: string, set: (effort: Effort | null) => Promise<boolean>) => Promise<void>;
};

/** The list and the effort as the daemon last said them, and the choices still waiting for the answers before them. */
export const chatModels = (client: Pick<Client, 'call'>, tell: (m: Models) => void): ChatModels => {
  let fronts: FrontListResult['fronts'] = [], word: string | null = null, reads = 0, later = false;
  /** What a CLI said of its level, while the same one answers at the same word. */
  let heard: { readonly on: string; readonly said: string } | null = null;
  const waiting: string[] = [], running = new Set<string>();
  const answering = (): FrontListResult['fronts'][number] | undefined => fronts.find((f) => f.selected);
  const standing = (): string => `${answering()?.id ?? ''} ${word ?? ''}`;
  const effort = (): Pick<Models, 'effort'> => {
    const front = answering();
    if (front === undefined || word === null) return {};
    const on = effortOn({ front, word, heard: heard?.on === standing() ? heard.said : null });
    return { effort: { ...on, ...(later ? { next: on.asked ?? OWN_EFFORT } : {}) } };
  };
  const say = (): void => {
    const models = modelsOf({ fronts }), last = waiting.at(-1), next = models.find((m) => m.id === last)?.name;
    tell({ type: 'models', models, ...(next === undefined ? {} : { next }), ...effort() });
  };
  const read = async (): Promise<void> => {
    const mine = reads += 1;
    const [list, settings] = await Promise.all([client.call('front.list'), client.call('settings.get')]);
    const parsed = list.ok ? frontListResult.safeParse(list.value) : null;
    // An older read that comes back late says what no longer holds.
    if (parsed?.success !== true || mine !== reads) return;
    fronts = parsed.data.fronts;
    word = settings.ok ? wordIn.safeParse(settings.value).data?.effort ?? null : null;
    say();
  };
  const over = (turnId: string): void => {
    running.delete(turnId);
    // An agent CLI lists its levels with its answer.
    if (running.size > 0 || (!later && answering()?.id.startsWith('acp:') !== true)) return;
    later = false;
    say();
  };
  return {
    read,
    hear: (e) => {
      if (e.type === 'turn.started') running.add(e.turnId);
      else if (e.type === 'turn.done' || e.type === 'turn.error') over(e.turnId);
      else if (e.type === 'turn.unmodeled' && e.kind === 'effort') {
        heard = { on: standing(), said: e.text };
        say();
      }
      else if (MOVES.has(e.type)) void read();
    },
    waits: async (id, chosen) => {
      waiting.push(id);
      say();
      await chosen();
      waiting.splice(waiting.indexOf(id), 1);
      await read();
    },
    tunes: async (wanted, set) => {
      const level = asEffort(wanted);
      if (level === null && wanted !== OWN_EFFORT) return;
      later = running.size > 0;
      if (!(await set(level))) later = false;
    },
  };
};
