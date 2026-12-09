// **Which of a line's tasks a wait is on** (`clients/wait.ts`), said once as its turn ends, with what it filed: each task
// it set going, where several are. The last is always one, as it was when a wait took that one alone, and the rest only
// where they are work of their own: a race's attempts are one piece of work, some of them lost by design (`race.ts`), and
// a task the same turn dropped, stopped or paused is set aside.
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Filing } from './front-lane.js';
import { raceOf } from './race.js';

const SET_ASIDE: ReadonlySet<string> = new Set(['dropped', 'paused']);
const ofItsOwn = (row: TaskRow | undefined): boolean =>
  row !== undefined && !SET_ASIDE.has(row.state) && row.dismissedAt === 0 && (row.stopReason ?? '') === '' && raceOf(row.brief) === null;

export const filingIn = (store: Pick<Store, 'task'>) => (filed: readonly string[]): Filing => {
  const last = filed.at(-1);
  const tasks = [...new Set(filed)].filter((id) => id === last || ofItsOwn(taskIn(store, id)));
  return tasks.length > 1 ? { filed, tasks } : { filed };
};
