import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { ToolContext } from '../tools/types.js';
import type { Front } from './front.js';

/** Bound once when a stateless tool context is made; delayed calls retain that request. */
export const accountingDoors = (front: Pick<Front, 'sealedFor' | 'zoomFor' | 'goal'>, parent?: RequestIdentity): Pick<ToolContext, 'sealed' | 'zoom' | 'cheap' | 'goal'> => {
  const bill = parent === undefined ? {} : { request: parent }, goal = front.goal.forBill(bill);
  return { sealed: front.sealedFor(bill), zoom: front.zoomFor(bill), cheap: goal.quick, goal: { plan: goal.plan, warm: front.goal.warm } };
};
