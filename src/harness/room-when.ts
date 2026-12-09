// **When-rules in a room** (task row 87): your "when an agent's turn ends, say …", acted on the moment its CLI's own hook
// says the turn ended (`room-terminal.ts endedBy`) — never a word read off its screen. The words go into its prompt and
// wait for your Enter, by the one door a draft has (`room-checks.ts drafted`: never into a closed room or one at work);
// or, where you let briefy send them from the rule's card (`when-preview.ts`), they are its next prompt by `/tell`'s
// door — its CLI opened again on its session with your words, never typed into it (`rooms.ts told`).
//
// **Sent at most once per prompt of yours.** Sent words start a turn, and that turn's end is the rule's moment again:
// sent every time, "when an agent finishes, say continue" would run an agent on your plan until it ran out. So a rule
// sends after a turn you started, and the turn its own words started ends with a draft. It fails closed: a CLI whose
// hook never says your next prompt keeps getting drafts.
//
// **Once a turn.** A CLI may say a turn ended twice — Cursor maps both its `afterAgentResponse` and its `stop` to the
// room's `Stop` — and two drafts in one prompt are a muddle: a rule acts once until the next turn begins (a prompt, or
// the room at work again).
import { EVERY_REPO } from '../memory/grants.js';
import type { Store } from '../memory/store.js';
import { memoryRef } from '../memory/rules.js';
import { whenOf, type Moment, type When } from '../memory/when.js';
import { roomAdapterOf, type AdapterId, type RoomNews } from '../workers/adapter.js';
import type { Rooms } from './rooms-api.js';

export type WhenDeps = {
  readonly store: Pick<Store, 'byKind' | 'matchGrant'>;
  readonly repo: string;
  readonly say: (taskId: string, line: string) => void;
  readonly rooms: () => Pick<Rooms, 'draft' | 'tell'>;
};

/** The leave to send a when-rule's words, as a grant like every other (`grants.ts`): one rule, by its number, on every
 *  repo the rule holds in — the rule's own scope already says where. */
export const WHEN_TOOL = 'when';
const sendsTarget = (id: number): string => `#${String(id)} sends`;
export const sendsGrant = (id: number): { readonly repo: string; readonly tool: string; readonly target: string } => ({ repo: EVERY_REPO, tool: WHEN_TOOL, target: sendsTarget(id) });

type Kept = { readonly id: number; readonly when: When };

/** Whether a rule names this room's CLI: any agent, or the one you named as you type it at your shell. */
const names = (w: When, cli: AdapterId): boolean => w.who === '' || roomAdapterOf(w.who) === cli;

/** The newest of the repo's when-rules for this moment and this CLI. One acts: two drafts in one prompt are a muddle. */
export const ruleFor = (store: WhenDeps['store'], o: { readonly repo: string; readonly cli: AdapterId; readonly moment: Moment }): Kept | null => {
  const rows = store.byKind('rule', o.repo);
  const kept = (rows.ok ? rows.value : []).flatMap((m) => {
    const when = whenOf(m.text);
    return when !== null && when.moment === o.moment && names(when, o.cli) ? [{ id: m.id, when }] : [];
  });
  return kept.at(-1) ?? null;
};

/** The news that a room's next turn began: a prompt, or its reading at work. */
const began = (news: RoomNews): boolean => news.kind === 'asked' || (news.kind === 'reading' && news.state === 'working');

/** A room's news, as its when-rules hear it: a turn's end acted on, once; a prompt you typed lets a rule send again. */
export const roomWhens = (o: WhenDeps): ((taskId: string, adapter: AdapterId | undefined, news: RoomNews) => void) => {
  /** The words a rule sent each room, while the turn they started has not been followed by a prompt of yours. */
  const sent = new Map<string, string>();
  const sends = (k: Kept, taskId: string): boolean => {
    if (sent.has(taskId)) return false;
    const g = o.store.matchGrant({ ...sendsGrant(k.id), repo: o.repo, now: Date.now() });
    return g.ok && g.value !== null;
  };
  const act = async (taskId: string, k: Kept): Promise<void> => {
    const by = `when ${memoryRef(k.id)}`;
    if (!sends(k, taskId)) {
      o.say(taskId, `${by}: ${await o.rooms().draft(taskId, k.when.words)}`);
      return;
    }
    const told = o.rooms().tell(taskId, k.when.words);
    if (told.ok) sent.set(taskId, k.when.words);
    o.say(taskId, told.ok ? `${by} sent “${k.when.words}” — the turn it starts ends with a draft` : `${by}: ${told.error}`);
  };
  /** The rooms whose turn has had its end acted on. */
  const ended = new Set<string>();
  return (taskId, adapter, news) => {
    if (began(news)) ended.delete(taskId);
    if (news.kind === 'asked' && news.prompt.trim() !== sent.get(taskId)) sent.delete(taskId);
    if (news.kind !== 'ended' || adapter === undefined || ended.has(taskId)) return;
    ended.add(taskId);
    const k = ruleFor(o.store, { repo: o.repo, cli: adapter, moment: news.how });
    if (k !== null) void act(taskId, k);
  };
};
