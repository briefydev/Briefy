// A goal's planning line in the chat (the owner, 2026-10-23: the chat sat blank ~50 s after "planning … the plan card
// follows"): where it stands in the transcript, kept apart from `state.ts`, which owns the lines and hands its own `push`.
import type { Stamped } from '../core/events.js';
import type { Line, Screen } from './state.js';

/** **A planning goal's line stands under the ack**: `goal.planning` is said as the goal is filed, before the front has
 *  written `→ goal g1: planning …`, so each turn's end puts every goal still planning last again. */
export const planningLast = (s: Screen, push: (s: Screen, line: Line) => Screen): Screen => {
  const live = s.lines.filter((l) => l.kind === 'pair' && l.live?.says === 'planning');
  return live.length === 0 ? s : live.reduce<Screen>((acc, l) => push(acc, l), { ...s, lines: s.lines.filter((l) => !live.includes(l)) });
};

/** A goal planned again — your feedback on its card, a restart — ticks on a line of its own: the earlier round's settled
 *  line keeps its place and its words (`place` would otherwise put the new round far up the transcript). */
export const replanned = (s: Screen, e: Stamped): Screen => {
  if (e.type !== 'goal.planning') return s;
  const key = `planning:${e.goalId}`;
  return { ...s, lines: s.lines.map((l) => (l.kind === 'pair' && l.key === key && l.live === undefined ? { ...l, key: `${key}:${String(l.seq)}` } : l)) };
};
