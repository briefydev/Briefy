// **Every turn the store holds a start of holds one end.** A turn's start is kept before the turn runs and its end
// only after, so a daemon killed in between leaves the start alone, and nothing ever came to close it: each client
// made up the end as it read the history, and the store went on holding a turn that never ended.
import type { RootBus, Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from './store.js';

/** How many of the newest starts and ends a boot reads. A start left open before them stays as it was. */
const READ = 1000;
const TURN_EVENTS = ['turn.started', 'turn.done', 'turn.error'];

type Started = Extract<Stamped, { readonly type: 'turn.started' }>;

/** The starts with no end after them, oldest first. Turn ids count from `t0` again in every life and in every repo,
 *  so an end closes the newest open start of its id in its repo, and an id begun twice is two turns. */
const openIn = (events: readonly Stamped[]): readonly Started[] => {
  const open = new Map<string, Started[]>();
  for (const e of events.toSorted((a, b) => a.seq - b.seq)) {
    if (e.type !== 'turn.started' && e.type !== 'turn.done' && e.type !== 'turn.error') continue;
    const key = JSON.stringify([e.repo ?? '', e.turnId]);
    if (e.type === 'turn.started') open.set(key, [...(open.get(key) ?? []), e]);
    else open.get(key)?.pop();
  }
  return [...open.values()].flat().toSorted((a, b) => a.seq - b.seq);
};

/** Ends each turn the last lives left open, in the repo it began in, and answers how many. Called once, before this
 *  life attaches a repo, so no turn read here is one of its own. */
export const endLeftTurns = (store: Pick<Store, 'recent'>, bus: Pick<RootBus, 'forRepo'>, message: string): Result<number, Error> => {
  const read = store.recent(TURN_EVENTS, READ);
  if (!read.ok) return read;
  const left = openIn(read.value);
  for (const e of left) bus.forRepo(e.repo ?? '').emit({ type: 'turn.error', turnId: e.turnId, message });
  return ok(left.length);
};
