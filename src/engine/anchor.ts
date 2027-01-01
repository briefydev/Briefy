// The anchor: a region you scrolled up to stays where it is while rows arrive below it, or the reply moves under the
// pointer. One rule, `anchoredBack`, and the regions that keep it: the conversation in the dock, and
// every pane of the current tab.
//
// A settle (`loop.ts settle()`) follows an input or a batch of events. But rows do not only arrive that way: a worker's
// screen lands from the daemon on a promise and paints at once, `say` puts a line in the conversation and paints at
// once, the diff pane's hunks land the same way — none of them a settle. Anchored at a settle alone, the frame painted
// from those rows is one the anchor has never seen: the view drifts by what arrived and the next settle snaps it back,
// and a notch landing between the two reads as five rows or one. So the anchor runs
// **before every paint** as well — the painter asks for it — and a frame the anchor has already seen costs nothing: the
// frame input is memoised per state, and the same object is not anchored twice.
import type { FrameInput } from '../ui/screens/frame.js';
import { anchorPanes, shownBack, tabOf, type Cockpit, type PaneRows } from '../ui/cockpit-tree.js';
import { paneRowsOf } from '../ui/screens/cockpit-live.js';
import { talkEver } from '../ui/screens/cockpit-talk.js';
import { DOCK_ID } from '../ui/screens/cockpit-dock.js';
import type { Session } from './session.js';

/** Every pane of the tab on screen at its live end, with nothing below it unread: nothing for the anchor to hold. */
export const atRest = (c: Cockpit): boolean => Object.values(tabOf(c).panes).every((p) => p.back === 0 && (p.unseen ?? 0) === 0);

/** The conversation line at the top of a dock read back through, and how many rows into it: what the reader keeps
 *  when `ctrl+o` opens folds above and below them alike, which no count of rows appended can say. */
type Reading = { readonly seq: number; readonly into: number };
const topOf = (f: FrameInput, shown: number): number => talkEver(f) - f.talkRetired - (tabOf(f.ui.cockpit).panes[DOCK_ID]?.back ?? 0) - shown;
const readingOf = (f: FrameInput, shown: number): Reading | null => {
  if ((tabOf(f.ui.cockpit).panes[DOCK_ID]?.back ?? 0) <= 0) return null;
  const top = topOf(f, shown), at = f.talk.slice(0, top + 1).findLastIndex((r) => r.line !== undefined);
  return at < 0 ? null : { seq: f.talk[at]?.line ?? 0, into: top - at };
};

export const createAnchor = (s: Session): (() => void) => {
  let reading: { readonly details: boolean; readonly at: Reading | null } = { details: false, at: null };
  /** The rows each region had ever had on the last pass (`paneRowsOf`), kept here because `ui/` is pure and must not
   *  carry it. Null while every pane rests at its live end: nothing was counted, and the next count is the baseline. */
  let paneRows: PaneRows | null = null;
  let anchored: FrameInput | null = null;
  return () => {
    if (s.frame() === anchored) return;
    const f = s.frame(), dock = s.rooms()[DOCK_ID];
    if (reading.details !== f.ui.details && reading.at !== null && dock !== undefined) {
      const at = f.talk.findIndex((r) => r.line === reading.at?.seq);
      if (at >= 0) s.patch({ cockpit: shownBack(f.ui.cockpit, DOCK_ID, talkEver(f) - f.talkRetired - dock.shown - at - reading.at.into, dock) });
      paneRows = null;
    }
    reading = { details: s.frame().ui.details, at: dock === undefined ? null : readingOf(s.frame(), dock.shown) };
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
