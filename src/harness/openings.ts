// What a filed task's row and card say around its brief: the paid-route start card, the command that stops a task, and
// the reading of an `assumed …` line a row written by an older filing may still carry.
import { SPEC_ROW, specPhaseOf } from '../core/words.js';

/** The prefix an older filing wrote its assumptions on the row under. */
const ASSUMED = 'assumed ';

/** Whether a row's line says what was assumed: its whole line at filing, or kept after the spec's step once the task
 *  is starting (row 59) — the step took the row over within a millisecond, and the assumption went with it. */
export const saysAssumed = (line: string): boolean => {
  // The spec's phase, where one is said, stands between the step and the assumption (S205).
  const phase = specPhaseOf(line);
  return line.startsWith(ASSUMED) || line.startsWith(`${SPEC_ROW} · ${phase === '' ? '' : `${phase} · `}${ASSUMED}`);
};

/** **The one card work the chat chose still waits on** (the owner, 2026-11-30): its worker bills a key per call, so it
 *  starts only from your answer. What it costs first, then the brief as it will run — the task, what done means, its
 *  limits — **each item on its own line** under its label (the owner, 2026-10-14: joined with `·` the card read as one
 *  dense block); a long one wraps under its own words (`dialog.ts about`). */
export const paidCard = (id: string, brief: { readonly task: string; readonly doneWhen: readonly string[]; readonly constraints: readonly string[] }): string =>
  [`#${id} runs on your API key, which is paid per call.`, brief.task, ...listed('Done when:', brief.doneWhen), ...listed('Limits:', brief.constraints), ...(brief.doneWhen.length + brief.constraints.length === 0 ? [] : ['Briefy’s chat wrote these, not you.']), 'Start it?'].join('\n');

/** A label, then each of its items on a line of its own; nothing at all for none. */
const listed = (label: string, items: readonly string[]): readonly string[] => (items.length === 0 ? [] : [label, ...items.map((item) => `· ${item}`)]);

/** The end of every started task's ack: the one command that always stops it (the owner, 2026-11-30 — no start card). */
export const stopsIt = (id: string): string => `/kill ${id} stops it`;
