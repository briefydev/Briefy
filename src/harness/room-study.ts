// Earned autonomy, measured (rooms P2, task row 6; the reference's pillar: "rooms record their own events … success is
// judged by your active minutes per merged change, never by feel"). A room records its reading when it changes, each
// minute you typed into it, and each round its ready card closed. Checks on idle are already every room's (quiet
// checks at each turn's end, `room-checks.ts`), so the rung earned here is the next one: after a streak of clean
// rounds in a repo — checks passed, nothing blocking, the work taken — one card offers to take a small clean change by
// itself. A yes is a grant, listed and revoked in /memory with the rest, and it lapses with them. `/study` says what it
// bought: your minutes per merged change, by hand and taken by itself.
import { GRANT, ROOM_AUTONOMY } from '../core/budgets.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { deliveryText } from './delivery.js';
import type { Asker } from './ask.js'; import { isOff, type Asked } from '../core/cut-off.js';

/** The tool and target an earned auto-take is recorded under. */
const TOOL = 'autonomy';
const TARGET = 'room-take';
const YES = 'yes, small clean ones';
const NOT_NOW = 'not now';
const ROOM_EVENTS: readonly string[] = ['room.input', 'room.round', 'task.merged'];
const TENTH = 10;

export type RoomMarks = {
  /** A key you typed into the room: its minute is counted once. */
  readonly typed: (taskId: string) => void;
  /** The room's reading, recorded when it changes. */
  readonly state: (taskId: string, state: string) => void;
};

export const createRoomMarks = (bus: Pick<EventBus, 'emit'>, now: () => number = Date.now): RoomMarks => {
  const minutes = new Map<string, number>();
  const states = new Map<string, string>();
  return {
    typed: (taskId) => {
      const minute = Math.floor(now() / ROOM_AUTONOMY.minuteMs);
      if (minutes.get(taskId) === minute) return;
      minutes.set(taskId, minute);
      bus.emit({ type: 'room.input', taskId, minute });
    },
    state: (taskId, state) => {
      if (states.get(taskId) === state) return;
      states.set(taskId, state);
      bus.emit({ type: 'room.state', taskId, state });
    },
  };
};

type Read = Pick<Store, 'recent'>;
export type Earned = { readonly store: Pick<Store, 'recent' | 'grant' | 'matchGrant'>; readonly asker: Pick<Asker, 'ask'>; readonly repo: string; readonly bus: Pick<EventBus, 'emit'> };

const roundsOf = (store: Read, repo: string): readonly Extract<Stamped, { type: 'room.round' }>[] => {
  const rows = store.recent(['room.round'], ROOM_AUTONOMY.read, repo);
  return rows.ok ? rows.value.filter((e): e is Extract<Stamped, { type: 'room.round' }> => e.type === 'room.round') : [];
};

/** Clean rounds in a row, newest back. */
export const streakOf = (store: Read, repo: string): number => {
  const rounds = roundsOf(store, repo);
  const broke = rounds.findLastIndex((r) => !r.clean);
  return rounds.length - 1 - broke;
};

/** Whether this repo's rooms have earned — and you granted — taking a small clean change by itself. */
const earned = (d: Pick<Earned, 'store' | 'repo'>): boolean => {
  const g = d.store.matchGrant({ repo: d.repo, tool: TOOL, target: TARGET, now: Date.now() });
  return g.ok && g.value !== null;
};

/** Whether this change may be taken with nobody asked: earned, and small and clean. */
export const takesItself = (d: Pick<Earned, 'store' | 'repo'> & Readonly<Asked>, blocking: number, lines: number): boolean => !isOff(d.off) && blocking === 0 && lines <= ROOM_AUTONOMY.smallLines && earned(d);

/** A round closed: recorded, and on the streak's mark — not yet earned — the offer, once per streak. */
export const roundClosed = async (d: Earned, round: { readonly taskId: string; readonly clean: boolean; readonly lines: number; readonly auto: boolean }): Promise<void> => {
  d.bus.emit({ type: 'room.round', ...round });
  if (!round.clean || earned(d) || streakOf(d.store, d.repo) % ROOM_AUTONOMY.streak !== 0) return;
  const n = String(streakOf(d.store, d.repo));
  const small = String(ROOM_AUTONOMY.smallLines);
  const answer = await d.asker.ask(`${n} clean rounds in a row in this repo: checks passed, nothing blocking, taken.\nTake a clean change of at most ${small} lines by itself from now on? You still see each one on its row.`, [YES, NOT_NOW], { taskId: round.taskId, outcomes: { [YES]: `small clean changes are taken by themselves for 7 days — revoke it in /memory`, [NOT_NOW]: `every change waits on your card; asked again after ${String(ROOM_AUTONOMY.streak)} more` } });
  if (answer === YES) grantTake(d, `streak:${n}`);
};

/** Auto-take granted for this repo's rooms: a grant like any other, lapsing with them and revoked in /memory. */
export const grantTake = (d: Pick<Earned, 'store' | 'repo'>, source: string): void => {
  const now = Date.now();
  d.store.grant({ repo: d.repo, tool: TOOL, target: TARGET, createdAt: now, expiresAt: now + GRANT.ttlMs, source });
};

const perChange = (minutes: number, changes: number): string => (changes === 0 ? '—' : String(Math.round((minutes / changes) * TENTH) / TENTH));

/** `/study`: what your rooms cost you, in the one number the reference judges autonomy by. */
const roomsText = (d: Pick<Earned, 'store' | 'repo'>): string => {
  const rows = d.store.recent(ROOM_EVENTS, ROOM_AUTONOMY.read, d.repo);
  if (!rows.ok) return rows.error.message;
  const minutes = new Map<string, number>();
  const rounds = new Map<string, boolean>();
  const merged = new Set<string>();
  for (const e of rows.value) {
    if (e.type === 'room.input') minutes.set(e.taskId, (minutes.get(e.taskId) ?? 0) + 1);
    else if (e.type === 'room.round') rounds.set(e.taskId, e.auto);
    else if (e.type === 'task.merged') merged.add(e.taskId);
  }
  const taken = [...rounds.keys()].filter((id) => merged.has(id));
  if (taken.length === 0) return 'no agent’s work merged yet — /drive <cli>, then /done: its minutes are counted from your first key';
  const sum = (ids: readonly string[]): number => ids.reduce((n, id) => n + (minutes.get(id) ?? 0), 0);
  const auto = taken.filter((id) => rounds.get(id) === true);
  const hand = taken.filter((id) => rounds.get(id) !== true);
  const streak = streakOf(d.store, d.repo);
  const mark = ROOM_AUTONOMY.streak;
  return [
    `agents: ${String(taken.length)} merged — ${String(hand.length)} by your card, ${String(auto.length)} taken by themselves`,
    `your active minutes per merged change: ${perChange(sum(taken), taken.length)} (by hand ${perChange(sum(hand), hand.length)} · by themselves ${perChange(sum(auto), auto.length)})`,
    earned(d) ? `auto-take: on — a clean change of at most ${String(ROOM_AUTONOMY.smallLines)} lines is taken by itself · revoke it in /memory` : `clean rounds in a row: ${String(streak)} — at ${String(mark * (Math.floor(streak / mark) + 1))} Briefy offers to take small clean changes by itself`,
  ].join('\n');
};

/** `/study`: what Briefy's own work took to deliver this week (`delivery.ts`, front-door E6), then what your rooms cost you. */
export const studyText = (d: Pick<Earned, 'repo'> & { readonly store: Earned['store'] & Pick<Store, 'tasks' | 'goals'>; readonly places: Parameters<typeof deliveryText>[0]['places'] }): string => `${deliveryText(d)}\n\n${roomsText(d)}`;
