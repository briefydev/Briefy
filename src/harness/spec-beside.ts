// A compiled spec, kept: written into the task's row, then said on the bus to its open readers.
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { acceptanceOf, withSpec, type Spec } from './spec.js';
import type { Compiler } from './spec-expand.js';

type Compiled = Awaited<ReturnType<Compiler>>;
type Line = { readonly taskId: string; readonly line: string };

/** The one kept representation for every spec: row first, then the event its open readers receive.
 *  Resume, review and verification read the brief; race reads the same event metadata. */
type Kept = Line & { readonly spec: Spec; readonly ledger: { readonly asked: number; readonly assumed: number } };
type Keeper = { readonly store: Store; readonly bus: EventBus };

/** Every spec is kept at once: the row first, then the event its open readers receive. No worker is asked for one of
 *  its own (2026-12-08), so nothing is pending on a reply. A write that failed still hands the worker its brief, as
 *  the compile always has. */
export const compiledSpec = (d: Keeper, o: Kept): Compiled => {
  const brief = withSpec(o.line, o.spec);
  const counts = { size: o.spec.size, acceptance: acceptanceOf(o.spec).length, asked: o.ledger.asked, assumed: o.ledger.assumed };
  const lastAction = `spec compiled · ${counts.size} · ${String(counts.acceptance)} acceptance line${counts.acceptance === 1 ? '' : 's'}${counts.assumed === 0 ? '' : ` · ${String(counts.assumed)} assumed`}${counts.asked === 0 ? '' : ` · ${String(counts.asked)} answered`}`;
  d.store.updateTask(o.taskId, { brief, lastAction });
  d.bus.emit({ type: 'task.compiled', taskId: o.taskId, ...counts, lessons: [], brief });
  return { brief, refused: '' };
};
