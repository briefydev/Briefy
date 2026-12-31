// What becomes of the reminders a chat's CLI had set, said from the lists the store kept and never to the model.
import { basename } from 'node:path';
import { dueAfter, holdsAt, timerWhen, timerWords, type ChatTimer, type PendingTimer } from '../core/chat-timers.js';
import type { EventBus, Stamped } from '../core/events.js';
import { valuesOf } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { TimersListener } from './claude-timers.js';
import type { OpenedOn } from './types.js';

type Listed = Extract<Stamped, { type: 'chat.timers' }>;
export type TimersFolder = { readonly bus: Pick<EventBus, 'emit'>; readonly store: Pick<Store, 'recent'>; readonly folder: string; readonly now?: () => number };
type Said = Extract<Stamped, { type: 'chat.timer' }>['said'];

/** Enough of a folder's lists to hold the newest of each session it has had. */
const READ = 200;

/** The newest list of each session, in one folder or in all, where it still holds a timer. */
const newestLists = (store: Pick<Store, 'recent'>, folder?: string): readonly Listed[] => {
  const seen = new Set<string>();
  // The store gives the newest rows oldest first.
  return valuesOf(store.recent(['chat.timers'], READ, folder)).filter((e): e is Listed => e.type === 'chat.timers').reverse().filter((e) => {
    const first = !seen.has(e.session);
    seen.add(e.session);
    return first && e.timers.length > 0;
  });
};

type Held = { readonly timers: readonly ChatTimer[]; readonly at: number };
const say = (o: TimersFolder, said: Said, timer: ChatTimer, { at, why }: { readonly at: number; readonly why?: string }): void => {
  o.bus.emit({ type: 'chat.timer', said, prompt: timerWords(timer), when: timerWhen(timer, at), ...(why === undefined ? {} : { why }) });
};

/** A one-shot whose minute, read from the moment its list was seen, lies at or before `now`. */
const cameDue = (timer: ChatTimer, seenAt: number, now: number): boolean => {
  const due = dueAfter(timer, seenAt);
  return due !== null && due <= now;
};

/** The first list a resumed session gives: what its last one held, is gone, and did not come due since, is no longer set. */
const unset = (o: TimersFolder, had: Held, timers: readonly ChatTimer[], now: number): void => {
  for (const t of had.timers) if (!timers.some((x) => x.id === t.id) && !cameDue(t, had.at, now)) say(o, 'unset', t, { at: had.at });
};

/** A list as said: marked left where its chat is not the open one, plain where it is. */
const storedAgain = (o: TimersFolder, session: string, timers: readonly ChatTimer[], { open }: { readonly open: boolean }): void => {
  o.bus.emit({ type: 'chat.timers', session, timers: [...timers], ...(open ? {} : { left: true as const }) });
};

/** One session's last list at an opening: its missed one-shots said, and, where the opening does not go on in it, the
 *  rest said left and the list stored again marked so — that chat can be opened again, and its CLI may bring them back.
 *  A list so marked stays silent until its chat is the open one. What is left for a session it goes on in, else null. */
const opened = (o: TimersFolder, list: Listed, { goesOn, at, why }: { readonly goesOn: boolean; readonly at: number; readonly why: string }): readonly ChatTimer[] | null => {
  const wasLeft = list.left === true;
  if (wasLeft && !goesOn) return null;
  const missed = list.timers.filter((t) => cameDue(t, list.at, at));
  const left = list.timers.filter((t) => !missed.includes(t));
  for (const t of missed) say(o, 'missed', t, { at: list.at });
  if (!goesOn) for (const t of left) say(o, 'left', t, { at: list.at, why });
  if (missed.length > 0 || !goesOn || wasLeft) storedAgain(o, list.session, left, { open: goesOn });
  return goesOn ? left : null;
};

/** **At a chat's opening.** In each session's last list, a one-shot whose minute passed since that list is said missed;
 *  where the opening does not go on in that session, every other timer is said left, with `why`. What it said is
 *  stored as said, so the next opening says none of it again. Returns what hears the lists to come: on the first of a
 *  session it went on in, a timer it held that is gone and has not come due since is said no longer set. A new
 *  session's first list, empty, is not stored: there is nothing to say of it. */
export const timersOn = (o: TimersFolder, on: OpenedOn, why: string): TimersListener => {
  const resumed = [on.resume, on.yours?.resume];
  const now = o.now ?? Date.now, openedAt = now();
  const held = new Map<string, Held>();
  for (const list of newestLists(o.store, o.folder)) {
    const left = opened(o, list, { goesOn: resumed.includes(list.session), at: openedAt, why });
    if (left !== null) held.set(list.session, { timers: left, at: list.at });
  }
  const known = new Set(held.keys());
  return (session, timers) => {
    const had = held.get(session);
    held.delete(session);
    if (had !== undefined) unset(o, had, timers, now());
    if (timers.length === 0 && !known.has(session)) return;
    known.add(session);
    o.bus.emit({ type: 'chat.timers', session, timers: [...timers] });
  };
};

/** **What `briefy stop` names**: in every folder, the timers of each session's newest list still to come — a recurring
 *  one, or a one-shot whose minute has not passed or passed a few minutes ago, as it may start late — but not a list
 *  left with a chat that is not the open one. */
export const pendingTimers = (store: Pick<Store, 'recent'>, now: number): readonly PendingTimer[] =>
  newestLists(store).filter((list) => list.left !== true).flatMap((list) => list.timers.filter((t) => !cameDue(t, list.at, now) || holdsAt(dueAfter(t, list.at), now)).map((t) => ({ repo: basename(list.repo ?? ''), prompt: timerWords(t), when: timerWhen(t, list.at), due: dueAfter(t, list.at) })));

/** **The one-shots that hold now**, in one folder or in all: in lists not left with a chat that is not the open one,
 *  their minute from a few minutes ago to an hour ahead (`chat-timers.ts holdsAt`). A recurring timer never holds. */
export const timersHolding = (store: Pick<Store, 'recent'>, { folder, now }: { readonly folder?: string; readonly now: number }): number =>
  newestLists(store, folder).filter((list) => list.left !== true).flatMap((list) => list.timers.map((t) => dueAfter(t, list.at))).filter((due) => holdsAt(due, now)).length;
