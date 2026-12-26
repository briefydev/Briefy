// **Every turn the store holds a start of holds one end.** A turn's start is kept before the turn runs and its end
// only after, so a daemon killed in between leaves the start alone, and nothing ever came to close it: each client
// made up the end as it read the history, and the store went on holding a turn that never ended.
import type { RootBus, Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { pressedIn, type ActedRow } from './pressed.js';
import type { Store } from './store.js';

/** How many of the newest starts and ends a boot reads. A start left open before them stays as it was. */
const READ = 1000;
const TURN_EVENTS = ['turn.started', 'turn.done', 'turn.error', 'turn.acted'];

type TurnRow = Extract<Stamped, { readonly type: 'turn.started' | 'turn.done' | 'turn.error' | 'turn.acted' }>;
const isTurnRow = (e: Stamped): e is TurnRow => TURN_EVENTS.includes(e.type);
type Left = { readonly start: Extract<Stamped, { readonly type: 'turn.started' }>; readonly acted: ActedRow[] };

/** The starts with no end after them, oldest first. Turn ids count from `t0` again in every life and in every repo,
 *  so an end closes the newest open start of its id in its repo, and an id begun twice is two turns. */
const openIn = (events: readonly Stamped[]): readonly Left[] => {
  const open = new Map<string, Left[]>();
  for (const e of events.filter(isTurnRow).toSorted((a, b) => a.seq - b.seq)) {
    const key = JSON.stringify([e.repo ?? '', e.turnId]);
    if (e.type === 'turn.started') open.set(key, [...(open.get(key) ?? []), { start: e, acted: [] }]);
    else if (e.type === 'turn.acted') open.get(key)?.at(-1)?.acted.push(e);
    else open.get(key)?.pop();
  }
  return [...open.values()].flat().toSorted((a, b) => a.start.seq - b.start.seq);
};

/** Ends each turn the last lives left open, in the repo it began in, with what its browser goals had pressed, and answers how
 *  many. Called once, before this life attaches a repo, so no turn read here is one of its own. */
export const endLeftTurns = (store: Pick<Store, 'recent'>, bus: Pick<RootBus, 'forRepo'>, message: string): Result<number, Error> => {
  const read = store.recent(TURN_EVENTS, READ);
  if (!read.ok) return read;
  const left = openIn(read.value);
  for (const { start, acted } of left) bus.forRepo(start.repo ?? '').emit({ type: 'turn.error', turnId: start.turnId, message: [message, pressedIn(acted)].filter((x) => x !== '').join(' · ') });
  return ok(left.length);
};
