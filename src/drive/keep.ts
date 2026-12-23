// What a done goal leaves behind (T8, D3, D15): the flow that got it there — every step by its words, with
// its print — kept for the next time, and the site module told. Four cases, each said in one log line: a
// goal done for the first time is kept and the module written; a kept flow run as it was counts one more
// run; a kept flow whose steps ran as kept but whose elements stand elsewhere now is renewed — the step is
// stale, never the flow; a kept flow that was healed on the way supersedes the one it came from, and the
// module is fixed for that goal alone. A goal that asked the user for something is not kept at all: what
// they typed — a password, a code — is nobody's to store; nor is a goal the planner had no step for (found
// already met, on the validator's word): a flow with nothing to run and nothing to check proves nothing next
// time. And once a goal has run to done on two sites, what the two flows share is a workflow (T9, D14):
// learned here, after every flow kept, from every site's.
import { isHand, refsOfHand } from '../browser/hand-steps.js';
import type { Flow, FlowKey, Flows, GoalFlow, Kept, Print, Request } from './flows.js';
import { samePrints, sameSteps } from './flows.js';
import type { PlanStep } from './plan.js';
import { stepSaid } from './plan.js';

/** The site module, from the driver's side (T8 rung C): what `browser/sites.ts` is behind. */
export type Sites = {
  /** A goal that ran to done: `new` — the module's first goal on this site, or one more — or `fix`, a goal the
   *  ladder healed, to be rewritten in the module with nothing else changed. */
  readonly write: (o: { readonly origin: string; readonly goal: string; readonly steps: readonly PlanStep[]; readonly kind: 'new' | 'fix' }) => void;
  /** The module's steps for a kept goal, once its test passed today — null to run the kept steps, and why. */
  readonly steps: (kept: Kept, o: { readonly origin: string; readonly goal: string; readonly tree: string }) => Promise<{ readonly steps: readonly PlanStep[] | null; readonly note: string }>;
};

/** The workflows, from the driver's side (T9 D14): what `browser/workflows.ts` is behind. */
export type Workflows = {
  /** A goal done on the sites given: the workflow they share learned, or renewed — what was learned, as one line,
   *  or null when nothing new. */
  readonly learn: (key: FlowKey, flows: readonly GoalFlow[]) => string | null;
  /** The workflows that reached this goal elsewhere, as the planner is told them: one line each. */
  readonly offered: (hands: string, goal: string) => readonly string[];
};

type Done = { readonly flow: readonly { readonly step: PlanStep; readonly print: Print }[]; readonly askedFor: boolean; readonly pays?: boolean };

const said = (p: Print): string => (p === null ? '—' : `"${p.text}" at ${p.path === '' ? '?' : p.path}`);

/** The first step whose print moved, said. */
const movedLine = (kept: readonly Print[], now: readonly Print[], steps: readonly PlanStep[]): string => {
  const i = now.findIndex((p, k) => JSON.stringify(p) !== JSON.stringify(kept[k]));
  const step = steps[i];
  return `step ${String(i + 1)} ${step === undefined ? '' : stepSaid(step)} moved: ${said(kept[i] ?? null)} → ${said(now[i] ?? null)}`;
};

export type KeepDeps = { readonly flows: Flows; readonly sites: Sites | null; readonly workflows: Workflows | null; readonly hands: string; readonly log: (line: string) => void };

/** The flow kept, as one of the four cases; then the workflow its goal has across sites, learned or renewed. */
export const keepFlow = (d: KeepDeps, key: FlowKey, done: Done, o: { readonly kept: Kept | null; readonly start: string; readonly requests: readonly Request[]; readonly ended?: string }): void => {
  if (done.askedFor) {
    d.log(`${d.hands}: the flow is not kept — it needed something you typed`);
    return;
  }
  if (done.flow.length === 0) {
    d.log(`${d.hands}: the flow is not kept — no step ran and nothing was checked`);
    return;
  }
  // A hand's point is an element by its ref (`browser/hand-steps.ts`), and a ref means another element on the next
  // visit: a flow that uploads, drags or draws there is planned again each time, never replayed onto the wrong one.
  if (done.flow.some((x) => isHand(x.step) && refsOfHand(x.step).length > 0)) {
    d.log(`${d.hands}: the flow is not kept — a hand step in it is placed by a ref, which the next visit does not keep`);
    return;
  }
  const flow: Flow = { start: o.start, steps: done.flow.map((x) => x.step), prints: done.flow.map((x) => x.print), requests: o.requests, ...(o.ended === undefined ? {} : { ended: o.ended }), ...(done.pays === true ? { pays: true } : {}) };
  settled(d, key, flow, o.kept);
  const learned = d.workflows?.learn(key, d.flows.everywhere(key)) ?? null;
  if (learned !== null) d.log(`${d.hands}: ${learned}`);
};

const settled = (d: KeepDeps, key: FlowKey, flow: Flow, kept: Kept | null): void => {
  if (kept === null) {
    d.flows.put(key, flow);
    d.log(`${d.hands}: the flow is kept — ${String(flow.steps.length)} steps for “${key.goal}” on ${key.origin}`);
    d.sites?.write({ origin: key.origin, goal: key.goal, steps: flow.steps, kind: 'new' });
    return;
  }
  if (sameSteps(kept.steps, flow.steps) && kept.pays === flow.pays) {
    if (samePrints(kept.prints, flow.prints)) {
      d.flows.ran(kept.id);
      return;
    }
    d.flows.put(key, flow);
    d.log(`${d.hands}: the flow stands, renewed — ${movedLine(kept.prints, flow.prints, flow.steps)}`);
    return;
  }
  d.flows.put(key, flow);
  d.log(`${d.hands}: the flow is healed — ${String(flow.steps.length)} steps now for “${key.goal}” on ${key.origin}`);
  d.sites?.write({ origin: key.origin, goal: key.goal, steps: flow.steps, kind: 'fix' });
};
