// **What a request's allowance can hold on the route a task starts on, said before its work** (the architecture plan,
// "Budget and context": "Where a CLI reports usage late or lacks a per-action maximum, an exact hard token or cost cap is
// unavailable. Label that limit as advisory … Unsupported control must be visible before unattended work begins"). The
// first product reader of a route's `spendCap` and `usage` (`workers/adapter.ts RouteControls`): the start line (#240's,
// `tasks.ts startedOn`) says it in plain words, once per request and route, and says nothing where the cap is hard.
import type { Limits } from '../core/limits.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import type { RouteControls } from '../workers/adapter.js';
import { UNTESTED_HELD, type Untested } from '../workers/route-versions.js';
import type { EventBus } from '../core/events.js';
import { humanTokens } from './front-format.js';
import { admittedRequest } from './request-room.js';

/** How far back the log is read for a start that already said it: one request's starts sit near each other. */
const STARTS_READ = 500;

/** What the allowance cannot hold on `route`, as the part of the sentence a request says once; '' where it holds. */
const advisoryOn = (route: string, controls: Pick<RouteControls, 'spendCap' | 'usage'>): string => {
  if (controls.spendCap === 'hard') return '';
  if (controls.usage === 'none') return `cannot hold ${route}: it reports no usage, so only what its request already spent stops a new step`;
  if (controls.usage === 'during-turn') return `is advisory on ${route}: its usage is counted call by call and no call is capped, so one call can pass it`;
  return `is advisory on ${route}: its usage arrives after each turn, so one turn can pass it`;
};

/** Whether a task of this request already started saying it: the start line is in the log (`task.started`). */
const saidBefore = (store: Store, request: RequestIdentity, part: string): boolean => {
  const tasks = store.requestTasks(request), started = store.recent(['task.started'], STARTS_READ);
  if (!tasks.ok || !started.ok) return true;
  const mine = new Set(tasks.value);
  return started.value.some((e) => e.type === 'task.started' && mine.has(e.taskId) && e.reason.includes(part));
};

type Route = { readonly adapter: string; readonly worker: { readonly capability: { readonly controls: Pick<RouteControls, 'spendCap' | 'usage'> } } };
/** The start line's notes: #240's untested-version sentence or hold (`route-versions.ts untestedOn`), and, the first time
 *  a request starts on a route its allowance cannot hold to the token, that sentence. A request its gate cannot establish
 *  says nothing here: its first leg is refused there (`request-room.ts`). */
export const advisedStart = (o: { readonly store: Store; readonly limits: () => Pick<Limits, 'taskRequestTokens' | 'goalRequestTokens'> }, at: { readonly taskId: string; readonly lease: Route }, untested: Untested): Untested => {
  if (untested.held !== '') return untested;
  const part = advisoryOn(at.lease.adapter, at.lease.worker.capability.controls);
  const admitted = part === '' ? null : admittedRequest(o.store, at.taskId, o.limits());
  if (admitted?.ok !== true || saidBefore(o.store, admitted.value.request, part)) return untested;
  // Before #240's untested-version sentence, which ends the line as it always has.
  return { said: ` · its request’s ${humanTokens(admitted.value.allowance)}-token allowance ${part}${untested.said}`, held: '' };
};

/** **A start held for want of someone to ask carries on once someone can be** (the first-run walk, 2026-11-28: the plan
 *  card's first answer put the dial at full-auto on a CLI newer than its route's range, both tasks of the goal were held
 *  before their first turn, and going on took `/mode` and then a `/resume` typed for each). The dial moved to where a
 *  person answers — `nobody` says whether one still is not (`never.ts nobodyAskedFor`) — so each task here paused on that
 *  hold is resumed as Briefy's own, as the hold's own words promise (`route-versions.ts WAY_ON`). */
export const carriedOnAsked = (o: { readonly store: Pick<Store, 'tasks'>; readonly bus: EventBus; readonly nobody: () => boolean; readonly resume: (taskId: string) => void }): { readonly stop: () => void } => ({
  stop: o.bus.subscribe((e) => {
    if (e.type !== 'profile.changed' || o.nobody()) return;
    const rows = o.store.tasks();
    for (const row of rows.ok ? rows.value : []) if (row.state === 'paused' && row.summary.includes(UNTESTED_HELD)) o.resume(row.id);
  }),
});
