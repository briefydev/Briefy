// The conversation's tests' two helpers (task row 62): events stamped one after another, a second apart, as the bus
// stamps them, and the look every transcript test draws in. `alive.test.ts` and `task-card.test.ts` both read them —
// one fixture rather than the same lines twice (jscpd, R7).
import type { Complete } from './complete.js';
import { tailRows, type ConversationInput } from './conversation.js';
import type { Line } from './markdown.js';
import { paintRow } from './paint/paint.js';
import { asStamped, type Stamped } from '../core/events.js';

/** A stamper of its own per test file: each counts its own sequence, from 1. */
const MS_PER_SECOND = 1000;

export const stamper = (): ((o: Record<string, unknown>) => Stamped) => {
  let seq = 0;
  return (o) => asStamped(o, { seq: (seq += 1), at: seq * MS_PER_SECOND, repo: '' });
};

export const LOOK = { look: { depth: 'truecolor' as const, theme: 'clay' as const } };

/** Nothing used, touched or selected: what `/` and `@` rank by in a test that is not about the ranking. */
export const EMPTY_COMPLETE: Complete = { recent: {}, now: 0, touched: [], preview: { selected: null, model: '', profile: '', branch: '', running: 0, theme: '', motion: true, details: false, task: () => null } };

/** The live tail painted, as the conversation's tests read it; the product lays its rows under the transcript's. */
export const tailLines = (i: ConversationInput): readonly Line[] => tailRows(i).map((r) => paintRow(r, i.look));
