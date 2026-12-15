// **A call made for a request is held to its room before it is sent** (the architecture plan, "Budget and context":
// chat, routing, planning and model-assisted supervision all count, and an allowance is reserved before dispatch). A
// chat turn and every side call — a spec, a route, a planner's or a judge's aside, a worker's own call — reserves its
// most tokens on its own invocation row (`invocation-usage.ts`, v68), in the transaction that writes the row. The usage
// it books settles it; one whose usage never comes back holds it for good (`spend-reservations.ts callsHeld`). One its
// request cannot hold is not sent, and says so in one sentence. A worker leg's own calls are held by its leg's claim.
import type { Limits } from '../core/limits.js';
import type { InvocationStart } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import { humanTokens } from './front-format.js';
import { claimsNow, drawsReserve, roomOfRequest } from './spend-reservations.js';

type RequestLimits = () => Pick<Limits, 'taskRequestTokens' | 'goalRequestTokens'>;
/** What a call reserves, its most tokens, or the sentence it is refused in: asked as its row is written. */
export type CallReserve = (start: InvocationStart, most: number) => number | string;

/** The one sentence a call its request cannot hold is refused in; `over` is what the request has spent and holds. */
const notSent = (over: string, most: number): string => `Not sent: its request has no room left for this call, up to ${humanTokens(Math.round(most))} tokens (${over}); carrying its work on raises its allowance.`;

/** **The reservation a request's call makes**: its request's allowance fixed if this is its first admission, as the
 *  gate fixes a leg's (`request-room.ts admittedRequest`), then its most tokens against what the request has left. A call
 *  billed to a review or a repair may draw the delivery reserve, as that task's legs may (`drawsReserve`). */
export const callReserveOn = (store: Store, limits: RequestLimits): CallReserve => (start, most) => {
  const fixed = store.fixRequestAllowance(start.parent, (kind) => (kind === 'goal' ? limits().goalRequestTokens : limits().taskRequestTokens));
  if (!fixed.ok) throw fixed.error;
  const row = start.taskId === null ? null : store.task(start.taskId);
  if (row?.ok === false) throw row.error;
  const room = roomOfRequest(store, { request: start.parent, draws: drawsReserve(row?.value ?? null, {}) }, claimsNow(store));
  return room.room >= most ? most : notSent(room.over, most);
};
