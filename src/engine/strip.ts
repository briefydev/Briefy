// The tab strip scrolled by hand: its `<` and `>`, and the wheel over the strip, move it a tab at a time, and the
// scroll holds until another tab comes to the front.
import type { Cockpit } from '../ui/cockpit-tree.js';
import { scrollStrip } from '../ui/tab-strip.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { stripScrollBy } from '../ui/screens/cockpit-tabs.js';
import type { Rect } from '../ui/screens/layout.js';
import type { Mouse } from '../ui/mouse.js';
import type { Session } from './session.js';

/** A trackpad's swipe is a burst of reports: one tab per this many milliseconds, or one swipe flies to the end. */
const STRIP_WHEEL_MS = 90;

/** The wheel over the strip, either axis: up or left is a tab back, down or right a tab on. False off the strip. */
export const createStripWheel = (s: Session, o: { readonly now: () => number; readonly strip: () => Rect; readonly patch: (c: Cockpit) => boolean }): ((at: Mouse) => boolean) => {
  let last = Number.NEGATIVE_INFINITY;
  return (at) => {
    const r = o.strip();
    if (r.h <= 0 || at.row < r.y || at.row >= r.y + r.h || at.column < r.x || at.column >= r.x + r.w) return false;
    if (o.now() - last < STRIP_WHEEL_MS) return true;
    last = o.now();
    return o.patch(scrollStrip(s.state().ui.cockpit, stripScrollBy(cockpitFrom(s.frame()).tabs, r, at.wheelUp ? -1 : 1)));
  };
};
