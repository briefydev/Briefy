// **A switch keeps the agent**: its number, tab, name, checkout, branch and turn ledger. Only its program changes: the CLI
// before is let go with its checkout kept (`pool.park`), and the one chosen takes that up (`pool.ts checkoutFor`). Two CLIs never
// share a home (`workers/room-homes.ts homeAside`). The same CLI on another model takes its own session up again on it
// (`RoomSpawn.retune`); another CLI is handed the chat (`wayOf`).
import { randomUUID } from 'node:crypto';
import type { AdapterId, RoomCli, RoomDoor, RoomSpawn, Worker } from '../workers/adapter.js';
import type { Leased, Pool } from '../workers/pool.js';
import type { Store, TaskRow } from '../memory/store.js';
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { newer } from '../core/update-check.js';
import { MAYBE_UNREAD, SWITCH_STEP, SWITCH_STEPS, switchingRow } from '../core/words.js';
import { cliFace } from '../providers/index.js';
import { loginAsks, runsOpen, type LoginAsks } from '../workers/own-login.js';
import { carriedInto } from '../workers/room-home.js';
import { homeAside, homeBack, homeOf } from '../workers/room-homes.js'; import { hasLeft } from '../workers/sandbox-move.js';
import { roomRefused } from './room-login.js';
import { roomStarted, type Carried, type Carry, type Handed } from './rooms-api.js';
import { board } from './task-row.js';

/** A carry with its CLI found and checked: the door it opens through, and the binary that answered its check. */
export type Target = Carry & { readonly adapter: AdapterId; readonly door: RoomDoor; readonly cli: RoomCli };

/** What a carry changes of a room it holds: its CLI, and what the CLI before said, which the next one never said. */
export type Swapping = { adapter: AdapterId; door: RoomDoor; claimed: string; said: string };

/** A room between two programs: one it waits for, or, after a pause, none. */
const betweenOf = (h: { readonly rests: number; readonly due: number }): string => (h.due === h.rests ? 'opening — switch it once it is up' : 'closing — switch it once it is closed');

/** A switch's CLI found and checked while the room's own still runs — a CLI that cannot open here leaves the room as it
 *  was — or why it cannot take the room: none held here, one opening now, no such CLI, no key for one that runs on one. One
 *  starting again in the sandbox takes it: the switch waits for that (`rooms.ts reopen`). */
export const targetFor = async (o: LoginAsks<Pick<Store, 'doorOf'>> & { readonly doorOf: (cli: AdapterId) => RoomDoor | undefined }, at: { readonly taskId: string; readonly h: { readonly adapter: AdapterId; readonly phase: string; readonly lease: (Pick<Leased, 'leaves'> & { readonly worker: Pick<Worker, 'open'> }) | null; readonly rests: number; readonly due: number } | undefined }, to: Carry): Promise<Result<Target, string>> => {
  if (at.h === undefined) return err(`#${at.taskId} is not an agent here`);
  if ((at.h.phase === 'resuming' || at.h.phase === 'closing') && (at.h.lease === null || !hasLeft(at.h.lease))) return err(`#${at.taskId} is ${betweenOf(at.h)}`);
  const adapter = to.adapter ?? at.h.adapter;
  const door = o.doorOf(adapter);
  if (door === undefined) return err(`${adapter} cannot be driven here`);
  const refused = await roomRefused(loginAsks(o, () => runsOpen(at.h)), door, adapter);
  const checked = refused === null ? await door.ready() : err(refused);
  return checked.ok ? ok({ ...to, adapter, door, cli: checked.value }) : checked;
};

/** `first`: words its CLI takes as its next prompt; `sent`: some of them are the user's or another sender's, not Briefy's; `ours`:
 *  its program's end is no death; `to`: a switch's; `rests`: the pauses the session had as it was asked for. */
export type Reopening = { readonly first?: string | undefined; readonly sent?: true | undefined; readonly ours?: true; readonly to?: Target; readonly rests?: number | undefined };
/** What a start is answered whose room was closed for good meanwhile. */
export const closedMeanwhile = (taskId: string): Result<never, string> => err(`#${taskId} was closed while it opened`);

/** The program before a start let go, its session made `ready` for the next, and what one without the sandbox left running waited
 *  for: last, before the words of the start are taken, so all that is said meanwhile goes with it. An error where it is `over` too. */
export const setAside = async <T>(pool: Pick<Pool, 'park' | 'left'>, { taskId, lease, over, ready }: { readonly taskId: string; readonly lease: Leased | null; readonly over: () => boolean; readonly ready: () => Promise<T> }): Promise<Result<T, string>> => {
  if (lease !== null) await pool.park(lease);
  if (over()) return closedMeanwhile(taskId);
  const next = await ready(), clear = await pool.left.before(taskId);
  if (!clear.ok) return clear;
  return over() ? closedMeanwhile(taskId) : ok(next);
};

/** Words for a room that is already starting again go with that one. A switch waits for it, and so does what is asked for after a
 *  pause gave it up. */
export const withWords = (waiting: Reopening, next: Reopening): Reopening | null => {
  if (next.to !== undefined || next.rests !== waiting.rests) return null;
  const first = [waiting.first, next.first].filter((said) => said !== undefined).join('\n\n');
  return { ...waiting, first: first === '' ? undefined : first, sent: waiting.sent ?? next.sent };
};

/** The words a CLI starts on, where there are any. */
export const saying = (first: string | undefined): { readonly first?: string } => (first === undefined ? {} : { first });
/** Words a program was started on that left as it started, said once: nothing tells whether it read them. */ export const sayUnread = (l: Leased, first: string | undefined, say: (line: string) => void): void => { if (first !== undefined && hasLeft(l)) say(`${MAYBE_UNREAD}: ${first}`); };

/** **How the chat reaches the CLI a switch hands the room to** (task row 122): as the CLI's own session, where its door
 *  draws a chat written there (`RoomDoor` `chat`) and there is one; else unseen in the room's word; else — a room with no
 *  word of its own — typed as its first words. */
const wayOf = (to: Target, h: Handed): 'chat' | 'word' | 'typed' => {
  if (to.door.chat !== undefined && !newer(to.door.chat, to.cli.version) && h.chat.length > 0) return 'chat';
  return to.door.ownWord === false ? 'typed' : 'word';
};
const handedBy = (to: Target | undefined): { readonly handed: Handed; readonly way: 'chat' | 'word' | 'typed' } | null => (to?.handed === undefined ? null : { handed: to.handed, way: wayOf(to, to.handed) });

/** The words the CLI a switch opens starts on: the hand-over, where it is typed; else your line, where you gave one. */
export const firstOf = (to: Target): string | undefined => {
  const by = handedBy(to);
  return by?.way === 'typed' ? by.handed.typed : to.first;
};

/** What a carry asks of the pool beyond a reopening: the model, where one was chosen. */
export const tunedTo = (to: Target | undefined): { readonly model?: string } => (to?.model === undefined ? {} : { model: to.model });

/** …and of the CLI's door: the effort chosen, and that both are a switch's — passed on a session taken up again too, over
 *  what that session last ran on — and the chat its session begins as, where it takes one. */
export const retuneOf = (to: Target | undefined): Pick<RoomSpawn, 'effort' | 'retune' | 'chat'> => {
  if (to === undefined) return {};
  const by = handedBy(to);
  return { retune: true, ...(to.effort === undefined ? {} : { effort: to.effort }), ...(by?.way === 'chat' ? { chat: by.handed.chat } : {}) };
};

/** A switch's step, said on the room's row as every room line is (`core/words.ts switchingRow`): its box draws the bar
 *  off it. */
const stepped = (o: Stepping, taskId: string, n: number, step: string): void => {
  const line = switchingRow(n, step);
  o.store.updateTask(taskId, { lastAction: line });
  o.bus.emit({ type: 'task.alert', taskId, kind: 'room', detail: line });
};
type Stepping = { readonly store: Pick<Store, 'updateTask'>; readonly bus: Pick<EventBus, 'emit'> };

/** The session the room opens on: its own, on its own CLI; on another, the home the one before ran on set aside, and a
 *  session of the new CLI's on the row — it never takes up another CLI's. A switch says its steps as it goes. */
export const carriedTo = async (o: Stepping, at: { readonly taskId: string; readonly session: string }, h: Swapping, to: Target | undefined): Promise<string> => {
  if (to === undefined) return at.session;
  const starting = `starting ${cliFace(to.adapter).name}`;
  if (to.adapter === h.adapter) {
    stepped(o, at.taskId, SWITCH_STEPS, starting);
    return at.session;
  }
  stepped(o, at.taskId, SWITCH_STEP.carrying, 'carrying the chat over');
  await homeAside(at.taskId, h.adapter);
  // Where the chat and the work stand, in the room's word of the home the new CLI opens on — unseen in its chat.
  const by = handedBy(to);
  if (by !== null && by.way !== 'typed') carriedInto(homeOf(at.taskId), by.way === 'chat' ? by.handed.word : by.handed.unseen);
  Object.assign(h, { adapter: to.adapter, door: to.door, claimed: '', said: '' });
  const session = randomUUID();
  o.store.updateTask(at.taskId, { room: session });
  stepped(o, at.taskId, SWITCH_STEPS, starting);
  return session;
};

/** A carry given up before its program was the room's: the room is on the CLI and the session it was on. */
export const carriedBack = async (o: Pick<Stepping, 'store'>, at: { readonly taskId: string; readonly session: string }, h: Swapping, was: Swapping): Promise<void> => {
  if (h.adapter === was.adapter) return;
  await homeBack(at.taskId, { cli: was.adapter, other: h.adapter });
  Object.assign(h, was);
  o.store.updateTask(at.taskId, { room: at.session });
};

/** The carry landed: the row says the CLI and model it runs on now, and every client hears a start — its tab and row wear
 *  the new CLI. A CLI that takes no first words on its command line has the hand-over put in its prompt, for you to send
 *  (`Worker.draft`): its first line as yours, the rest as one paste. */
export const carriedOn = async (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: Pick<EventBus, 'emit'> }, l: Leased, r: { readonly row: TaskRow; readonly first: string | undefined; readonly to: Target | undefined }): Promise<Carried> => {
  if (r.to === undefined) return 'said';
  if (!board(o, r.row.id, { state: 'running', fromStates: ['running', 'done'], workerId: l.worker.id, adapter: l.adapter, model: l.model, dismissedAt: 0 }).ok) return 'unsaid';
  roomStarted(o.bus, { taskId: r.row.id, lease: l, row: r.row }, [`your own ${r.to.adapter} ${r.to.cli.version}`, r.to.cli.note].filter((w) => w !== '').join(' · '));
  if (r.first === undefined || r.to.door.takesFirst !== false) return handedBy(r.to)?.way === 'chat' ? 'chat' : 'said';
  const [ask = '', ...rest] = r.first.split('\n');
  return await l.worker.draft?.({ ask, evidence: rest.join('\n').trim() }) === true ? 'drafted' : 'unsaid';
};
