// Where a reply stands in its turn (task row 81; the owner: "people struggle for ugly responses"). Before a tool call of
// the same turn, a reply is the model saying what it was about to do — "I'll merge g10 to main first" — which is the
// status row's business while it runs, so once the call is out it steps back to the tool rows' quiet ink and the answer
// is the one bright thing. Its words are drawn as written: a line that says the filing again stays (the owner's pick,
// 2026-12-12).
import type { Ink, Row } from '../paint/model.js';
import type { Keyed } from '../state.js';

/** Whether a tool call of the same turn follows line `n`: the reply led into it. */
export const calledAfter = (lines: readonly Keyed[], n: number): boolean => {
  for (let i = n + 1; i < lines.length; i += 1) {
    const kind = lines[i]?.kind;
    if (kind === 'you' || kind === 'ended') return false;
    if (kind === 'call') return true;
  }
  return false;
};

/** The quiet ink of a tool's rows, which a reply that led into a call steps back to. */
const QUIET: Ink = 't3';
export const quiet = (rows: readonly Row[]): readonly Row[] => rows.map((r) => ({ ...r, cells: r.cells.map((cell) => (cell.ink === 'plain' ? cell : { ...cell, ink: QUIET })) }));
