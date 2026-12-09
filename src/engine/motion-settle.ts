// **What a change sets moving at once**, rather than on the clock's next tick (`motion.ts`): an overlay that closed is
// closed at once (Esc reverses the rise) and the next one rises from the bottom; `+`'s panel and the card tray turned by
// a key start their way at the key (`motion.ts turned`); and the tray's height as it stands open is held, which its glass
// shrinks from once its card is answered or put away (`motion.ts trayRows`). Its own file because `loop.ts` is at the
// 300-line rule.
import { trayFullIn } from '../ui/screens/cockpit-dialog.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { closed, trayRows, turned } from './motion.js';
import type { Session } from './session.js';

export const turnsAt = (s: Pick<Session, 'alive' | 'state' | 'set' | 'frame' | 'targets'>, now: number): void => {
  if (!s.alive) return;
  if (!s.targets().overlay && s.state().motion.overlay > 0) s.set({ motion: closed(s.state().motion) });
  s.set({ motion: turned(s.state().motion, s.targets(), now) });
  trayHeld(s);
};

/** Read only while a card is in the tray, and set only when it moved, so a settled frame is never built twice. */
const trayHeld = (s: Pick<Session, 'state' | 'set' | 'frame'>): void => {
  const m = s.state().motion;
  if (!m.tray.open) return;
  const next = trayRows(m, trayFullIn(cockpitFrom(s.frame()), { cols: s.state().size.cols, rows: s.state().size.rows }));
  if (next !== m) s.set({ motion: next });
};
