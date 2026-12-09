// The anchor: a region you scrolled up to stays where it is while rows arrive below it (the owner: the reply
// moved under the pointer). One rule, `anchoredBack`, and the regions that keep it — the conversation, and
// every pane of the current tab, which had none, so a running worker's pane walked under the pointer (§2).
//
// It lived in `loop.ts settle()`, and a settle follows an input or a batch of events. But rows do not only
// arrive that way: a worker's screen lands from the daemon on a promise and paints at once, `say` puts a line
// in the conversation and paints at once, the diff pane's hunks land the same way — none of them a settle. The
// frame painted from those rows was one the anchor had never seen, so the view drifted by what arrived and the
// next settle snapped it back. Measured on the fake terminal (row 18, 2026-09-16): rows arriving under a
// scrolled-back worker pane, four frames painted, all four with the top row two or three rows off; a notch
// landing between the two read as five rows or one. So the anchor runs **before every paint** as well — the
// painter asks for it — and a frame the anchor has already seen costs nothing: the frame input is memoised per
// state, and the same object is not anchored twice.
import type { FrameInput } from '../ui/screens/frame.js';
import { anchorPanes, tabOf, type Cockpit, type PaneRows } from '../ui/cockpit-tree.js';
import { paneRowsOf } from '../ui/screens/cockpit-live.js';
import type { Session } from './session.js';

/** Every pane of the tab on screen at its live end, with nothing below it unread: nothing for the anchor to hold. */
export const atRest = (c: Cockpit): boolean => Object.values(tabOf(c).panes).every((p) => p.back === 0 && (p.unseen ?? 0) === 0);

export const createAnchor = (s: Session): (() => void) => {
  /** How many rows the conversation held on the last pass, and how many each pane had retired — the client's
   *  own bookkeeping, kept here because `ui/` is pure and must not carry it. */
  let talkRows = 0;
  /** Null while every pane rests at its live end: nothing was counted, and the next count is the baseline. */
  let paneRows: PaneRows | null = null;
  let anchored: FrameInput | null = null;
  return () => {
    if (s.frame() === anchored) return;
    const rows = s.talkRows();
    if (s.state().ui.scroll > 0 && rows > talkRows) s.patch({ scroll: s.state().ui.scroll + rows - talkRows });
    talkRows = rows;
    // **Nothing scrolled back, nothing to keep** (2026-10-23): a pane at its live end with nothing unseen comes out
    // of `anchorPanes` as it went in, yet every pane's rows were counted and every pane's room laid out on each
    // keystroke — 18% of a key's cost on a 200-row board. Counted again from the pass a pane is first read back on.
    if (atRest(s.state().ui.cockpit)) {
      paneRows = null;
      anchored = s.frame();
      return;
    }
    const panes = paneRowsOf(s.frame());
    const cockpit = paneRows === null ? s.state().ui.cockpit : anchorPanes(s.state().ui.cockpit, paneRows, panes, s.rooms());
    paneRows = panes;
    if (cockpit !== s.state().ui.cockpit) s.patch({ cockpit });
    anchored = s.frame();
  };
};
