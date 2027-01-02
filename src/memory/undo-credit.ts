// **Credit settles at the real outcome**. A task that passed renewed the facts its work stood on (`use.ts byUse`) and
// left the decisions it made (`learn.ts`) — at `task.done`, before anyone knew how its work would end. When the user
// undoes its merge, that credit rests on an outcome that did not hold: its decisions go, as a dropped task's do
// (`forget-task.ts`), and every fact it renewed is disputed — a worker's own keeps a day, in which a task that relies
// on it renews it; anyone else's stands and is said (`use.ts dispute`). A fact tied to a file needs nothing here — the
// revert commit touches its file, and `anchors.ts settleAnchored` lapses it on the next brief.
import type { EventBus } from '../core/events.js';
import { forgetTaught, putBackLine } from './forget-task.js';
import type { Store } from './store.js';
import { dispute } from './use.js';

/** How far back the renewals are read: newest first, far past any one task's — a cap, not a window. */
const RENEWALS_READ = 20_000;

/** The ids this task renewed by its use, as `memory.duplicate` said each time — newest of them first, each once. */
const renewedBy = (store: Pick<Store, 'recent'>, source: string): readonly number[] => {
  const rows = store.recent(['memory.duplicate'], RENEWALS_READ);
  const ids = (rows.ok ? rows.value : []).flatMap((e) => (e.type === 'memory.duplicate' && e.source === source ? [e.id] : []));
  return [...new Set(ids)];
};

/** What an undo settled: decisions taken back, the ones they had replaced put back, renewed facts disputed. */
export type Settled = { readonly forgot: number; readonly back: number; readonly disputed: number };

/** The merge of `taskId` was undone: its decisions taken back — what they corrected put back (task row 76) — and the
 *  facts it renewed disputed. Says how many each. */
export const creditUndone = (store: Store, bus: EventBus, taskId: string, o: { readonly repo: string; readonly now: number }): Settled => {
  const source = `task:${taskId}`;
  const { forgot, back } = forgetTaught({ store, bus }, taskId);
  let disputed = 0;
  for (const id of renewedBy(store, source)) {
    const found = store.memoryById(id);
    const m = found.ok ? found.value : null;
    if (m === null || (m.expiresAt !== null && m.expiresAt <= o.now)) continue;
    dispute(store, bus, m, { repo: o.repo, source, now: o.now, why: `#${taskId}'s merge was undone` });
    disputed += 1;
  }
  return { forgot, back, disputed };
};

/** What the undo line adds of it: nothing where there was nothing to take back. */
export const tookBack = (t: Settled): string => {
  const back = putBackLine(t.back);
  const parts = [
    ...(t.forgot === 0 ? [] : [`took back ${String(t.forgot)} decision${t.forgot === 1 ? '' : 's'} it made`]),
    ...(back === '' ? [] : [back]),
    ...(t.disputed === 0 ? [] : [`disputed ${String(t.disputed)} fact${t.disputed === 1 ? '' : 's'} it renewed`]),
  ];
  return parts.length === 0 ? '' : ` · ${parts.join(' · ')}`;
};

/** What the work taught rests on a merge that did not hold: each task of `ids` credited, said once. */
export const creditedBack = (store: Store, bus: EventBus, o: { readonly repo: string; readonly ids: readonly string[] }): string => {
  const credited = o.ids.map((id) => creditUndone(store, bus, id, { repo: o.repo, now: Date.now() }));
  return tookBack(credited.reduce((a, c) => ({ forgot: a.forgot + c.forgot, back: a.back + c.back, disputed: a.disputed + c.disputed }), { forgot: 0, back: 0, disputed: 0 }));
};
