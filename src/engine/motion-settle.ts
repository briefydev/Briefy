// **What a change sets moving at once**, rather than on the clock's next tick (`motion.ts`): an overlay that closed is
// closed at once (Esc reverses the rise) and the next one rises from the bottom; `+`'s panel and the card tray turned by
// a key start their way at the key (`motion.ts turned`); and the tray's height as it stands open is held, which its glass
// shrinks from once its card is answered or put away (`motion.ts trayRows`). Its own file because `loop.ts` is at the
// 300-line rule.
import { trayFullIn } from '../ui/screens/cockpit-dialog.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { advance, closed, inFlight, trayRows, turned, wheelOwes, type Wheel } from './motion.js';
import type { Modal } from '../ui/screens/cockpit.js';
import type { Session } from './session.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { release, WHEEL_MS } from './wheel.js';

export const turnsAt = (s: Pick<Session, 'alive' | 'state' | 'set' | 'frame' | 'targets'>, now: number): void => {
  if (!s.alive) return;
  if (!s.targets().overlay && s.state().motion.overlay > 0) s.set({ motion: closed(s.state().motion) });
  s.set({ motion: turned(s.state().motion, s.targets(), now, s.targets().tray ? undefined : lastCard.get(s)) });
  trayHeld(s);
};

/** How often the clock ticks for what is on its way; null while nothing is. */
export const motionPace = (s: Pick<Session, 'alive' | 'state' | 'targets'>): number | null => {
  if (!s.alive) return null;
  const { motion } = s.state();
  if (wheelOwes(motion)) return WHEEL_MS;
  return inFlight(motion, s.targets()) ? FRAME_MS : null;
};

/** One tick of the clock: the wheel's debt a frame's worth paid (`wheel.ts`), and every other moving value on its way.
 *  Those count frames, and the clock runs twice as fast while the wheel owes rows (`WHEEL_MS`), so then they move on
 *  every other tick and take as long as ever. */
export const createStepper = (s: Session): ((now: number) => void) => {
  let between = false;
  return (now) => {
    const { motion } = s.state();
    between = wheelOwes(motion) && !between;
    s.set({ now, motion: s.alive && !between ? advance(motion, s.targets(), now) : motion });
    release(s, now);
  };
};

/** A chunk of input was read, and `was` is the wheel before it: what the chunk owed starts to move in the frame that
 *  chunk draws, instead of waiting for the clock's next tick. One payment a chunk, however many reports it held, so a
 *  terminal that lands them in uneven chunks still moves evenly; the clock pays the rest. */
export const landed = (s: Session, was: Wheel, now: number): void => {
  const { wheel } = s.state().motion;
  if (wheel !== was && wheel.at === was.at) release(s, now);
};

/** More frames than any tween needs to arrive: a flush never spins. */
const SETTLE_FRAMES = 120;
/** Everything mid-flight brought to rest: a test compares the settled frame, never a frame on its way. */
export const atRest = (s: Session, now: number): void => {
  release(s, now, { whole: true });
  for (let i = 0; i < SETTLE_FRAMES && s.alive && inFlight(s.state().motion, s.targets()); i += 1) s.set({ motion: advance(s.state().motion, s.targets()) });
};

/** The card each client's tray last showed: it is gone from the state by the time the tray sinks with its words. */
const lastCard = new WeakMap<object, Modal>();

/** Read only while a card is in the tray, and set only when it moved, so a settled frame is never built twice. */
const trayHeld = (s: Pick<Session, 'state' | 'set' | 'frame'>): void => {
  const m = s.state().motion;
  if (!m.tray.open) return;
  const view = cockpitFrom(s.frame());
  const card = view.modals?.at(-1);
  if (card?.tray === true) lastCard.set(s, card);
  const next = trayRows(m, trayFullIn(view, { cols: s.state().size.cols, rows: s.state().size.rows }));
  if (next !== m) s.set({ motion: next });
};
