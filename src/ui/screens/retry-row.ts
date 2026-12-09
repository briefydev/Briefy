// The line under the front's working row while its vendor tries again (`turn.retry`, `providers/retry.ts`): the
// reference CLI's `⎿ <reason> · Retrying in 4s · attempt 3/10` — the reason in the failing ink, the rest dim, the
// wait counting down on the frame's clock. The reason is what gives way on a narrow pane; the count never does.
import { ageDue } from '../paint/living.js';
import { c, type Row } from '../paint/model.js';
import type { Retrying } from '../state.js';
import { resultRows } from './parts.js';

const SECOND = 1000;

/** `retrying in 4s`; `retrying now` once the wait is spent; `retrying` where the vendor said no wait; and no count
 *  at all is a vendor waiting for the network to come back (Codex, past its last try). */
const when = (r: Retrying, now: number): string => {
  if (r.attempt === null) return 'waiting for the network';
  if (r.inMs === null) return 'retrying';
  const left = Math.ceil((r.at + r.inMs - now) / SECOND);
  // The count goes down a second at a time, so it asks for the frame of its next second (task 496).
  if (left > 0) ageDue(r.at + r.inMs - (left - 1) * SECOND);
  return left > 0 ? `retrying in ${String(left)}s` : 'retrying now';
};

export const retryRows = (r: Retrying, now: number, width: number): readonly Row[] => {
  const count = r.attempt === null || r.of === null ? '' : ` · attempt ${String(r.attempt)}/${String(r.of)}`;
  const tail = [c('t4', ` · ${when(r, now)}${count}`)];
  return resultRows([c('fail', r.reason), ...tail], [], width);
};
