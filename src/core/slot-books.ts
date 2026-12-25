// What the daemon's slots and the machine have given out (`semaphore.ts`): each running start's bytes, cores and place, a
// sub-agent's unit, a check's bytes, and the counts over them. It decides nothing.
import type { Start } from './pressure.js';
import type { Lane } from './semaphore.js';

/** The bytes one start holds: its task's, or a sub-agent's `unit`, which its own give-back returns; a running check's
 *  hold no place, so no lane. */
export type Booking = { readonly id: string | null; readonly group: string; readonly lane: Lane | null; readonly bytes: number; readonly start: Start | undefined; readonly unit?: true };
/** Where a running task was placed, and whose places it holds. */
type Placed = { readonly start: Start | undefined; readonly lane: Lane };

export type SlotBooks = {
  readonly booked: readonly Booking[];
  /** Where each running task was placed when it got its slot: a worker runs where it started, so this is what its cap
   *  is read off for the header and for its sub-agents. */
  readonly placed: ReadonlyMap<string, Placed>;
  readonly taken: Readonly<Record<Lane, number>>;
  /** Each repo's running workers: what its own cap is held to. Its reviews are not counted here. */
  readonly runningIn: (group: string) => number;
  readonly reserved: () => number;
  readonly book: (b: Booking) => void;
  /** The booking struck and its place freed; false where it already was. */
  readonly strike: (b: Booking) => boolean;
  /** A start's place given back while its booking stands; its group, or null where it holds none or gave it already. */
  readonly stepAside: (id: string) => string | null;
  /** That place taken again, whatever the count says; nothing where none was given. */
  readonly stepBack: (id: string) => void;
  /** Given back by the task it was booked for, else the group's last start. */
  readonly release: (group: string, id: string | undefined) => void;
};

export const slotBooks = (): SlotBooks => {
  const booked: Booking[] = [];
  const placed = new Map<string, Placed>();
  /** The bookings whose place is given back for now, each with its lane. */
  const aside = new Map<Booking, Lane>();
  const running = new Map<string, number>();
  const taken: Record<Lane, number> = { work: 0, review: 0 };
  const runningIn = (group: string): number => running.get(group) ?? 0;
  const count = (group: string, lane: Lane, by: 1 | -1): void => {
    taken[lane] = Math.max(0, taken[lane] + by);
    if (lane === 'work') running.set(group, Math.max(0, runningIn(group) + by));
  };
  const strike = (b: Booking): boolean => {
    const at = booked.indexOf(b);
    if (at < 0) return false;
    booked.splice(at, 1);
    if (b.lane !== null && !aside.delete(b)) count(b.group, b.lane, -1);
    return true;
  };
  return {
    booked, placed, taken, runningIn, strike,
    reserved: () => booked.reduce((sum, b) => sum + b.bytes, 0),
    book: (b) => {
      booked.push(b);
      if (b.lane === null) return;
      count(b.group, b.lane, 1);
      if (b.id !== null && b.id !== '' && b.unit !== true) placed.set(b.id, { start: b.start, lane: b.lane });
    },
    stepAside: (id) => {
      const own = booked.findLast((b) => b.id === id && b.unit !== true);
      if (own === undefined || own.lane === null || aside.has(own)) return null;
      aside.set(own, own.lane);
      count(own.group, own.lane, -1);
      return own.group;
    },
    stepBack: (id) => {
      for (const [own, lane] of aside) {
        if (own.id !== id) continue;
        aside.delete(own);
        count(own.group, lane, 1);
      }
    },
    release: (group, id) => {
      const starts = booked.filter((b) => b.lane !== null && b.unit !== true);
      const gone = starts.findLast((b) => id !== undefined && b.id === id) ?? starts.findLast((b) => b.group === group);
      if (gone === undefined) count(group, 'work', -1);
      else strike(gone);
      if (id !== undefined) placed.delete(id);
    },
  };
};
