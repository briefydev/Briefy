// Where a ground is painted, and where the terminal's own shows through (§0, §2).
//
// The room's premise was surfaces instead of borders, so every row of it carried a ground: without one, Briefy's
// text sat on whatever colour the terminal happened to be, and `raise` and `sink` had nothing to be raised above
// or sunk below. The cockpit's premise is herdr's, and it is the opposite one — the sidebar and the pane
// interiors are the terminal's *default* background, and only the lifts, the chips, the dialogs, the toasts and
// the tab strip carry a surface. Painting them wrote one hex into all 4,800 cells of every frame.
//
// So both invariants are asserted, each on the surface it belongs to: the cockpit's rows carry no ground, a full
// screen that still uses the room's rows carries one on every row including its filler, and no depth that cannot
// paint a background invents one.
import { describe, expect, it } from 'vitest';
import { planFrame } from './frame.js';
import { frameInput, workerStarted } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree } from '../tree.js';

/** A task on the screen with the agents focused, in full colour: its focused row is a lift, and its own rows are base. */
const withAgent = (): ReturnType<typeof planFrame> => {
  const f = frameInput();
  const live = { ...f.live, tree: workerStarted({ taskId: '60', workerId: 'w60', at: 1 }).reduce(reduceTree, emptyTree()) };
  return planFrame({ ...f, live, look: { depth: 'truecolor', theme: 'clay' }, ui: { ...f.ui, focus: 'agents' } });
};

describe('where a ground is painted', () => {
  it('gives the cockpit no ground at all: every row is the terminal’s own background', () => {
    for (const depth of ['truecolor', '256'] as const) {
      const rows = planFrame({ ...frameInput(), look: { depth, theme: 'clay' } });
      expect(rows.filter((r) => r.bg !== undefined)).toHaveLength(0);
    }
  });

  it('still paints the surfaces that are lifts: the strip, a chip, a focused row', () => {
    // A focused row, since the composer stands on the room's own ground (2026-12-11) and the empty front has no lift.
    const rows = withAgent();
    // The ground rides on the cells rather than on the row, so the lift's own colour is a cell's `bg`.
    const painted = rows.flatMap((r) => r.line).filter((span) => span.bg !== undefined);
    expect(painted.length).toBeGreaterThan(0);
  });

  it('gives the blank rows filling a full screen the room’s own ground', () => {
    // Only a *full screen* pads to the terminal's height, and that padding is where the seam appeared: painted
    // rows above, unpainted filler below. A base row and a filler row must agree.
    // A task on the screen, so it has base rows of its own: the key strip that was its only one is gone (slice 6a).
    const rows = withAgent();
    const filler = rows.findLast((r) => r.line.length === 0);
    const base = rows.find((r) => r.line.length > 0 && r.row?.surface === 'base');
    expect(filler?.bg).toBeDefined();
    expect(filler?.bg).toBe(base?.bg);
  });

  it('paints nothing at the depths that cannot, rather than inventing a colour', () => {
    for (const depth of ['16', 'mono'] as const) {
      const rows = planFrame({ ...frameInput(), look: { depth, theme: 'clay' } });
      expect(rows.every((r) => r.bg === undefined)).toBe(true);
    }
  });
});
