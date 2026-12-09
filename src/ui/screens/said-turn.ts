// Where a reply stands in its turn (task row 81; the owner: "people struggle for ugly responses"). Before a tool call of
// the same turn, a reply is the model saying what it was about to do — "I'll merge g10 to main first" — which is the
// status row's business while it runs, so once the call is out it steps back to the tool rows' quiet ink and the answer
// is the one bright thing. After a task the turn filed, a reply's first line may only say the filing again — `→ run
// #N · done when: …`, the tool's own answer, echoed by the model under the block that says it (the owner's store,
// 2026-10-04) — and that line goes.
import { ACK } from '../../core/events.js';
import type { Ink, Row } from '../paint/model.js';
import type { Keyed } from '../state.js';

/** Whether a line opens the turn a reply of `turnId` is in: one you typed, or the daemon's news **this reply answers**,
 *  which opens a turn as a typed line does — `→ merge 1` answering it is its answer, never an echo of a task filed
 *  before it (row 62, `state.ts blockNear`). News of another turn opens nothing here: a task's own news starts as a
 *  turn inside the turn that filed it, and read as opening one it hid the task's block from the echo under it — "waits
 *  for your start" was then said by the notice, by the echo and by the card (the live room, 2026-11-26). */
const opens = (l: Keyed | undefined, turnId: string): boolean => l?.kind === 'you' || (l?.kind === 'note' && l.news === turnId);

/** Whether a task block of this turn stands above line `n`: the turn filed work, so the acknowledgement is drawn. */
export const filedBefore = (lines: readonly Keyed[], n: number): boolean => {
  const reply = lines[n];
  const turnId = reply?.kind === 'reply' ? reply.turnId : '';
  for (let i = n - 1; i >= 0; i -= 1) {
    const l = lines[i];
    if (opens(l, turnId)) return false;
    if (l?.kind === 'compiled') return true;
  }
  return false;
};

/** Whether a tool call of the same turn follows line `n`: the reply led into it. */
export const calledAfter = (lines: readonly Keyed[], n: number): boolean => {
  for (let i = n + 1; i < lines.length; i += 1) {
    const kind = lines[i]?.kind;
    if (kind === 'you' || kind === 'ended') return false;
    if (kind === 'call') return true;
  }
  return false;
};

/** The blank lines a reply opens on, and each line before them that says the filing again (`core/intent.ts ackOf`). */
const LEADING_ECHO = new RegExp(`^(?:\\s*${ACK.trim()}[^\\n]*(?:\\n|$))+\\n*`, 'u');
/** A reply's words without the lines it opens on that say the filing again; a reply that is nothing else says nothing.
 *  **Every one, after any blank line** (the repeat walk, 2026-11-28): a model wrote the tool's answer back after each of
 *  its calls — `\n\n→ implement #3 · waits for your start on its card`, twice — and only a first line was dropped, the
 *  empty one before the echo, so the wait was said twice under the card and stood there after the task ran. */
export const unechoed = (text: string): string => text.replace(LEADING_ECHO, '');

/** The quiet ink of a tool's rows, which a reply that led into a call steps back to. */
const QUIET: Ink = 't3';
export const quiet = (rows: readonly Row[]): readonly Row[] => rows.map((r) => ({ ...r, cells: r.cells.map((cell) => (cell.ink === 'plain' ? cell : { ...cell, ink: QUIET })) }));
