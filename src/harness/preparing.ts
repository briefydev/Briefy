// **A filing seen at once while it prepares** (front-door E1, docs/research/front-door-2026-10-27.md C1): the row of a
// `+` or `briefy say --task` exists the moment it is filed (`delegated.ts fileAlone`, `task.created`), and the line that
// filed it was still answered only after its setup — its checks read, `.briefy.json` refreshed in the checkout's own
// turn (behind any merge holding it), its worker started. A setup that ends within `soonOrNews`' window answers in its
// own words, as before; one still running answers with the task it filed and that it prepares, the row says so, and how
// setup ended is news only where it did not start the task — the board shows one that did.
import type { EventBus } from '../core/events.js';
import type { Result } from '../core/result.js';
import { PREPARING_ROW, PREPARING_SAID } from '../core/words.js';
import type { Store } from '../memory/store.js';
import { soonOrNews } from './front-actions.js';

type Preparing = {
  readonly store: Pick<Store, 'task' | 'updateTask'>;
  readonly bus: Pick<EventBus, 'emit'>;
  /** Where a setup that ended after its answer, and did not start its task, is said. */
  readonly news: (line: string) => Promise<void> | void;
};

/** A row's wait, said in the store and on the bus at once: one fact, every surface. A no-start with no `why` is the row's
 *  alone — the conversation draws nothing for it (`ui/forms.ts drawn`). */
const onRow = (o: Preparing, taskId: string, detail: string): void => {
  o.store.updateTask(taskId, { lastAction: detail });
  o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail });
};

/** Setup over on a row that said it prepared: what the row says now, said again — `preparing` gone where nothing
 *  replaced it — unless its worker has taken it already, which says its own. */
const prepared = (o: Preparing, taskId: string): void => {
  const row = o.store.task(taskId);
  if (!row.ok || row.value?.state !== 'queued') return;
  onRow(o, taskId, row.value.lastAction === PREPARING_ROW ? '' : row.value.lastAction);
};

/** The filing's answer: setup's own words where it ends within the window, else the task's ack and that it prepares.
 *  `setup` is ok for a task started or carded, an error for one parked with how to start it again (`delegated.ts`). */
export const preparing = async (o: Preparing, task: { readonly id: string; readonly ack: string }, setup: Promise<Result<string, string>>): Promise<string> => {
  const state = { ended: false, said: false };
  void setup.then(() => {
    state.ended = true;
    if (state.said) prepared(o, task.id);
  });
  const r = await soonOrNews(setup, '', { news: (ended) => (ended.ok ? null : ended.error), say: o.news, taken: `${task.ack}\n${PREPARING_SAID}` });
  if (!state.ended) {
    state.said = true;
    onRow(o, task.id, PREPARING_ROW);
  }
  return r.ok ? r.value : r.error;
};
