// The update pill, the window's side (the owner, 2026-12-11: "updated pill should be removed after few seconds, but its
// staying on screen all the time"). What the daemon says about an update stands while it stands — out, downloading,
// ready, failed — but "updated to X" is news for the window that shows it: it goes a corner card's time after it came,
// and the same one never comes back to this window, whatever the daemon still says on a later attach.
import { UI } from '../core/budgets.js';
import type { UpdateShown } from '../core/update-check.js';
import type { Extra } from '../ui/live.js';

/** The version whose "updated" this window has shown and taken away. */
let gone = '';

/** Where an update stands, into the window: `undefined` (a daemon that does not say) changes nothing. */
export const showUpdate = (s: { readonly setExtra: (f: (x: Extra) => Extra) => void }, shown: UpdateShown | null | undefined): void => {
  if (shown === undefined) return;
  const news = shown?.kind === 'updated';
  s.setExtra((x) => ({ ...x, update: news && shown.version === gone ? null : shown }));
  if (!news || shown.version === gone) return;
  setTimeout(() => {
    gone = shown.version;
    s.setExtra((x) => (x.update?.kind === 'updated' ? { ...x, update: null } : x));
  }, UI.toastMs).unref();
};
