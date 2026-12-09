// The pointer's captured drags (1.38, P6, T20): a press picks a handle or the draft up, every report until the
// release belongs to it whatever it is over, and the release lets go. They live in one place so `pointing.ts`
// keeps to parsing and dispatch (R6), and a drag is one shape everywhere: a report and the state in, whether it
// was this drag's out.
//
// **One drag for the four edges.** The rail, the dock's border, the diff's edge and a split were three code
// paths with three clamps; they are one now — a press on a grip records the edge and how far the hand was from
// its line, a move puts the line under the hand less that offset (`edges.ts edgeTo`, the same clamp `^A ←→↑↓`
// uses), and a release lets go. Only the **grip** picks up (`Target.handle`): the rest of an edge is a rule.
import { selectedText } from './select.js';
import type { Mouse } from '../ui/mouse.js';
import type { Rects } from '../ui/screens/layout.js';
import { composerSpot, targetAt } from '../ui/screens/cockpit-hit.js';
import { edgeUnder } from '../ui/screens/grips.js';
import type { SelectHow } from '../ui/editor.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { edgeReset, edgeTo, lineOf, vertical, type Edge } from '../ui/edges.js';
import type { Clicks } from './clicks.js';
import type { Session } from './session.js';

/** A press on the line you type into: the caret goes there (M1), and `how` says whether this press is a caret,
 *  the far end of a drag, a word or a line (1.38). The loop's own, handed in. */
export type ComposerPress = (at: { readonly row: number; readonly column: number; readonly rows: number; readonly width: number; readonly how: SelectHow }) => boolean;

export type Drags = {
  /** A press on a grip picks its edge up, a move drags it, a release lets go; a second press on the same grip
   *  within a gesture puts the edge back where it opens (T20). */
  readonly grip: (at: Mouse, r: Rects) => boolean;
  /** A move or a release while the draft is being dragged (1.38). */
  readonly dragText: (at: Mouse, dock: Rects['dock']) => boolean;
  /** Whether either took the report: the handles first, then the draft. */
  readonly any: (at: Mouse, r: Rects) => boolean;
};

/** What a second press in one cell means on a handle: back to the default. */
const DOUBLE = 2;

export const createDrags = (s: Session, o: { readonly composer: ComposerPress; readonly clicks: Clicks; readonly copy: (text: string) => void }): Drags => {
  /** The pointer's place along the edge's own axis: its column for a vertical edge, its row for a horizontal one. */
  const across = (e: Edge, at: Mouse): number => (vertical(e) ? at.column : at.row);

  const grip = (at: Mouse, r: Rects): boolean => {
    const st = s.state();
    const { rows, cols } = st.size;
    if (at.kind === 'down') {
      // **The rectangle the frame drew**, not an arithmetic copy of it (E35's rule): the grip is the three cells
      // `gripsOf` put on the edge, and a press anywhere else on the edge is a press on a rule.
      const e = edgeUnder(targetAt(cockpitFrom(s.frame()), at.column, at.row, { cols, rows }));
      if (e === null) return false;
      // Twice on the grip within a gesture: the edge goes back to its default and nothing is picked up — a
      // reset that also began a drag would move the edge again on the next report.
      if (o.clicks.count(at) === DOUBLE) return patched(edgeReset(st.ui, e));
      // The offset from the hand to the line is kept, so the edge follows the pointer from where it is rather
      // than jumping under the press.
      const line = lineOf(e, r, st.ui.cockpit) ?? across(e, at);
      return patched({ dragging: { edge: e, offset: line - across(e, at) } });
    }
    const held = st.ui.dragging;
    if (held === null || typeof held === 'string') return false;
    // A release only lets go: the moves have already landed, so a bare press and release moves nothing.
    if (at.kind === 'up') return patched({ dragging: null });
    return patched(edgeTo(st.ui, held.edge, across(held.edge, at) + held.offset, { rows, cols, rects: r }));
  };

  const patched = (p: Parameters<Session['patch']>[0]): boolean => {
    s.patch(p);
    return true;
  };

  /** The **press captured the pointer**, the way the handles do, so a drag that wanders onto the sidebar goes
   *  on selecting text instead of picking a repo up on its way past — and `composerSpot` clamps into the rows
   *  the frame drew rather than giving up at the edge, so a drag off the top of a scrolled draft keeps reaching
   *  earlier text. A press on the composer is what sets `dragging`, in `pointing.ts`'s `grabbed`. */
  const dragText = (at: Mouse, dock: Rects['dock']): boolean => {
    const st = s.state();
    if (at.kind === 'down' || st.ui.dragging !== 'composer') return false;
    // **Only a move extends.** A release is the hand coming off the button and nothing else: extending to where
    // it happened would collapse a double-click's word back to a caret the instant the second press ended.
    if (at.kind === 'up') {
      const text = selectedText(s);
      if (text !== '') o.copy(text);
      return patched({ dragging: null });
    }
    const spot = composerSpot(cockpitFrom(s.frame()), at.column, at.row, dock);
    if (spot !== null) o.composer({ ...spot.at, how: 'extend' });
    return true;
  };

  return { grip, dragText, any: (at, r) => grip(at, r) || dragText(at, r.dock) };
};
