// The client's own state patched, and the scroll marks that patch lit (the owner, 2026-11-11). A region's mark is
// lit only while the region moves under your hand (`screens/scroll.ts GLOW`): the one writer of the state asks
// `scrolled.ts` what a patch scrolled, and each such region's flash is set beside the row flashes and the pane
// pulses (`motion.ts`), so the same clock counts it down and stops when it is out. Apart from `session.ts`, which is
// at its line cap.
import { patchedUi } from '../ui/ui-patch.js';
import { scrolledRegions } from '../ui/scrolled.js';
import { GLOW, glowKey } from '../ui/screens/scroll.js';
import type { Ui } from '../ui/keymap.js';
import { flashed, type Motion } from './motion.js';

/** `ui` patched, and — where anything may move at all — `motion` with every region the patch scrolled lit. A patch
 *  that touches no scroll place, and a client with motion off, keep the motion they had. */
export const patchedLit = (st: { readonly ui: Ui; readonly motion: Motion; readonly now: number }, p: Partial<Ui>, o: { readonly alive: boolean }): { readonly ui: Ui; readonly motion: Motion } => {
  const ui = patchedUi(st.ui, p, st.now);
  const lit = o.alive && (p.cockpit !== undefined || p.cockpitAt !== undefined) ? scrolledRegions(st.ui, ui) : [];
  return { ui, motion: lit.reduce((m, id) => flashed(m, glowKey(id), 'accent', GLOW.frames), st.motion) };
};
