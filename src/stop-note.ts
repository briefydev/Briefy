// What `briefy stop` says when it leaves the daemon running (`stop.ts`): each task a stop would cut, named as the
// daemon named it (`daemon.held`, `harness/held-work.ts`) — the first-time walk, 2026-11-28: "1 task is running on this
// daemon" named none, and the one it counted was an agent tab closed days before.
import { REVIEWING, type HeldTask } from './core/rpc.js';
import type { Held } from './stop.js';
import { shortClock } from './ui/paint/units.js';

/** One held task as the refusal names it: `#12 in linkbox: running 2m11s`. */
const heldLine = (t: HeldTask, now: number): string => `#${t.id} in ${t.repo}: ${t.doing}${t.since === undefined ? '' : ` ${shortClock(now - t.since)}`}`;

/** Why `briefy stop` leaves the daemon running, naming what it would cut. */
export const busyNote = (held: Held | null, now: number): string => {
  if (held === null) return 'this daemon did not say whether tasks are running on it — stopping would pause any where they stand; `briefy stop --force` stops it anyway';
  const n = held.count, one = n === 1;
  const which = held.named.length === 0 ? `${String(n)} ${one ? 'task is' : 'tasks are'} running on this daemon` : `${String(n)} ${one ? 'task holds' : 'tasks hold'} a worker on this daemon — ${held.named.map((t) => heldLine(t, now)).join(' · ')}`;
  // A review only reads: what a stop costs it is the review so far, never a change of yours — said, so the choice is plain.
  if (held.named.length > 0 && held.named.every((t) => t.doing === REVIEWING)) return `${which} — a review only reads, so stopping changes nothing of yours: it loses the review so far, and \`/review <task> again\` asks for a fresh one. wait for it to finish, or \`briefy stop --force\` stops it now`;
  return `${which} — stopping pauses ${one ? 'it' : 'them'} where ${one ? 'it stands' : 'they stand'}, resumable by id; \`briefy stop --force\` stops it anyway`;
};
