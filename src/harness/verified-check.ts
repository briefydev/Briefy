// One writer of a `task.verified` event's checks (`tasks.ts verify`): a Check as that event keeps it.
import type { Stamped } from '../core/events.js';
import type { Check, Verification } from './verify.js';
import type { Store } from '../memory/store.js';
import { KILL } from '../core/budgets.js';

/** **What this worker has heard of Briefy's own checks**: the ones an earlier verdict of its task sent back, and every
 *  one once no more is sent back — they never end a task (`verify.ts onceOnly`). */
export const heardBy = (store: Pick<Store, 'events'>, taskId: string, retries: number): ((check: string) => boolean) => {
  const seen = store.events(taskId, KILL.verifyRetries + 1, ['task.verified']);
  const told = new Set((seen.ok ? seen.value : []).flatMap((e) => (e.type === 'task.verified' ? e.checks.filter((c) => !c.ok).map((c) => c.name) : [])));
  return (check) => retries >= KILL.verifyRetries || told.has(check);
};

const marksOf = (c: Check): Pick<Check, 'notChecked' | 'tests' | 'declared'> => ({ ...(c.notChecked === true ? { notChecked: true } : {}), ...(c.tests === true ? { tests: true } : {}), ...(c.declared === true ? { declared: true } : {}) });
/** The files a check kept (`kept.ts`), as the event keeps them: its own copies, never the verifier's list. */
const keptState = (c: Check): { readonly kept?: import('../core/events.js').KeptFile[] } => (c.kept === undefined ? {} : { kept: c.kept.map((file) => ({ ...file })) });

/** **A check as its `task.verified` keeps it** — the one writer of that event's checks (`tasks.ts verify`). The run's
 *  own facts ride along when it has them, so the store can tell a cap kill from a slow file, load or a hang. */
export const verifiedCheck = (c: Check): Extract<Stamped, { type: 'task.verified' }>['checks'][number] => ({
  name: c.name, ok: c.ok, evidence: c.evidence, rule: '', ...(c.warning === true ? { warning: true } : {}), ...(c.ungated === true ? { ungated: true } : {}),
  ...(c.execution === undefined ? {} : { execution: c.execution }), ...marksOf(c),
  ...(c.picked === undefined ? {} : { picked: [...c.picked] }), ...(c.pinned === undefined ? {} : { pinned: [...c.pinned] }), ...(c.ranMs === undefined ? {} : { ranMs: c.ranMs }), ...(c.timedOut === true ? { timedOut: true } : {}), ...(c.load === undefined ? {} : { load: { ...c.load } }), ...(c.refused === undefined ? {} : { refused: [...c.refused] }), ...keptState(c),
});

/** **A verdict's rows as its `task.verified` keeps them** (`tasks.ts verify`): the project's `checks`, and apart from them
 *  what the checks the task's own `.briefy.json` added said (`own`, `verify.ts Verification`), where it added any.
 *  `claimed`: how many changes the report names. Only a report that names none is right about an empty branch. */
export const verifiedRows = (v: Pick<Verification, 'checks' | 'own'>, claimed?: number): Pick<Extract<Stamped, { type: 'task.verified' }>, 'checks' | 'own'> =>
  ({ checks: v.checks.map((c) => ({ ...verifiedCheck(c), ...(claimed === 0 && c.empty === true ? { empty: true as const } : {}) })), ...(v.own === undefined || v.own.length === 0 ? {} : { own: v.own.map(verifiedCheck) }) });
