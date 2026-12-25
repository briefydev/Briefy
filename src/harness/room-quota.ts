// A room carried on in another CLI when its own says it is out of quota (task row 52). The room's CLI says so in its own
// words, where it says them (`room-refusal.ts`); here the refusal is recorded where every other choice reads quota —
// as the vendor's own word, the way its rate-limit signal is (`quota.ts`), so the next task's placement and the next
// room's hand-over see it — and one card offers the room to another CLI that can take it: one whose room opens here,
// signed in, with nothing in the quota against it, the most headroom first. You decide; the switch is `/switch`'s
// (`room-handover.ts`) — the same agent, in its own tab (task row 113) — at the room's rest, which the refusal is. Your next prompt to the
// room takes a card still up down — its CLI is at work again — and its next answered turn says its quota is back.
import type { Asked } from '../core/cut-off.js';
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { AdapterId, RoomDoor, RoomNews } from '../workers/adapter.js';
import type { Asker } from './ask.js';
import { lineOf } from './landing.js';
import type { Quota } from './quota.js';
import { cliFace, paidSaid } from '../providers/index.js';
import { USAGE_LIMIT } from '../providers/plan-limits.js';
import { GO_ON, handOver } from './room-handover.js';
import { roomRefused, roomSignIn } from './room-login.js';
import type { RoomCliOffer, Rooms } from './rooms-api.js';

/** What a refusal reaches: the bus the quota hears, the card, the logins its rooms were given, the quota, each CLI's
 *  door, the rooms themselves, and the room's row. */
export type RefusalDeps = {
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly store: Pick<Store, 'doorOf'>;
  readonly quota: Pick<Quota, 'load' | 'view'>;
  readonly doorOf: (cli: AdapterId) => RoomDoor | undefined;
  readonly rooms: () => Pick<Rooms, 'clis' | 'ledger' | 'said' | 'carry'>;
  readonly say: (taskId: string, line: string) => void;
};

/** The most CLIs one card offers. */
const OFFERED = 3;
const WORDS_CHARS = 200;
const NOT_NOW = 'not now';
type Taker = Pick<RoomCliOffer, 'id' | 'paid'>;
/** An option says what pays: picking it starts the work there at once. */
const to = ({ id, paid }: Taker): string => `go on in ${cliFace(id).name} (${paidSaid(paid)})`;
/** The refused turn a card belongs to: the room's next prompt starts another, and takes it down. Its own key, not the
 *  task's — the room's checks take the task's cards down after every turn (`room-checks.ts`), this one among them. */
const refusedTurn = (taskId: string): string => `#${taskId} refused`;

/** The room's CLI said no, or said yes again, as the quota hears a vendor's own signal — which window, its words do
 *  not say. */
const quotaSaid = (o: RefusalDeps, adapter: AdapterId, status: 'rejected' | 'allowed'): void => {
  o.bus.emit({ type: 'worker.quota', adapter, status, utilization: null, resetsAt: null, window: 'unknown' });
};

/** Whether a room of this CLI opens on a login here: a key its rooms were given that it reads, or one of yours to copy in. */
const signedIn = async (o: RefusalDeps, cli: AdapterId): Promise<boolean> => (await roomRefused({ store: o.store }, o.doorOf(cli), cli)) === null && o.doorOf(cli)?.readsKey?.() !== false && (await roomSignIn({ store: o.store }, o.doorOf(cli), cli)) === '';

/** How full a CLI's window is, where the quota knows: one it knows nothing of comes after every one it does. */
const fullness = (o: RefusalDeps, cli: AdapterId): number => {
  const load = o.quota.load(cli);
  return Number.isFinite(load) ? load : Number.MAX_VALUE;
};

/** The CLIs a room of `from` could be handed to: another CLI's room that opens here, signed in, not out of quota. */
const takers = async (o: RefusalDeps, from: AdapterId): Promise<readonly Taker[]> => {
  const out = o.quota.view();
  const open = o.rooms().clis().filter(({ id }) => id !== from && out[id]?.status !== 'rejected');
  const signed = await Promise.all(open.map(async (c) => ((await signedIn(o, c.id)) ? [c] : [])));
  return signed.flat().sort((a, b) => fullness(o, a.id) - fullness(o, b.id));
};

/** The one card: the CLI's words, and the CLIs that can take the room; on your word, the hand-over. */
const offer = async (o: RefusalDeps, r: { readonly taskId: string; readonly from: AdapterId; readonly words: string }): Promise<void> => {
  const clis = (await takers(o, r.from)).slice(0, OFFERED);
  if (clis.length === 0) {
    o.say(r.taskId, `${cliFace(r.from).name} is out of quota: ${lineOf(r.words, WORDS_CHARS)} — no other CLI signed in here has quota left to take it; + opens an agent on one of your API keys`);
    return;
  }
  const text = [`#${r.taskId}'s ${cliFace(r.from).name} is out of quota: ${lineOf(r.words, WORDS_CHARS)}`, 'carry it on in another CLI — the same agent, in its own tab, with your asks, the answers and the work'].join('\n');
  const outcomes = { ...Object.fromEntries(clis.map((cli): readonly [string, string] => [to(cli), `#${r.taskId} goes on in ${cliFace(cli.id).name} from where it stopped`])), [NOT_NOW]: `#${r.taskId} stays as it is — switch it later from its row` };
  const by: Asked = {};
  const answer = await o.asker.ask(text, [...clis.map(to), NOT_NOW], { taskId: r.taskId, stopsWithTurn: refusedTurn(r.taskId), outcomes, answeredOff: (off) => { by.off = off; } });
  const picked = clis.find((cli) => to(cli) === answer);
  if (picked === undefined) return;
  // Its last ask was cut short: the chat goes on in the CLI picked, and so does the work (task row 122).
  const handed = await handOver(o.rooms(), r.taskId, { adapter: picked.id, note: GO_ON }, by.off);
  if (!handed.ok) o.say(r.taskId, handed.error);
};

/** A room's news, as its quota hears it: its CLI's refusal recorded and carded; your next prompt takes the card down;
 *  its next answered turn is its quota back. So does its plan's limit cleared where a call on it answered again — the
 *  chat's, the supervisor's (`keys.ts planBack`): every card about that plan comes down with it, not at the next prompt. */
export const roomRefusals = (o: RefusalDeps): ((taskId: string, adapter: AdapterId | undefined, news: RoomNews) => void) => {
  const refused = new Map<string, AdapterId>();
  const down = (taskId: string): void => {
    refused.delete(taskId);
    o.asker.withdraw(refusedTurn(taskId));
  };
  o.bus.subscribe((e) => {
    if (e.type !== 'worker.quota' || e.status !== 'allowed' || e.window !== USAGE_LIMIT) return;
    for (const [taskId, from] of [...refused]) if (from === e.adapter) down(taskId);
  });
  return (taskId, adapter, news) => {
    if (adapter === undefined) return;
    if (news.kind === 'refused') {
      refused.set(taskId, adapter);
      quotaSaid(o, adapter, 'rejected');
      void offer(o, { taskId, from: adapter, words: news.words });
    } else if (news.kind === 'asked') down(taskId);
    else if (news.kind === 'claimed' && o.quota.view()[adapter]?.status === 'rejected') quotaSaid(o, adapter, 'allowed');
  };
};
