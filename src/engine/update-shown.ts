// The update pill, the window's side (the owner, 2026-12-11: "updated pill should be removed after few seconds, but its
// staying on screen all the time"). What the daemon says about an update stands while it stands — out, downloading,
// ready, failed — but "updated to X" is news for the window that shows it: it goes a corner card's time after it came,
// and the same one never comes back to this window, whatever the daemon still says on a later attach. Its time runs only
// while the window has the keys, as an editor's own notices wait for their window (VS Code: info toasts go after 10 s,
// and never while the window is out of focus); a self-hiding notice is fine where `/update` still says it (WCAG 2.2.1).
import { UI } from '../core/budgets.js';
import type { UpdateShown } from '../core/update-check.js';
import type { Extra } from '../ui/live.js';

/** The window as the pill needs it: where to put what it shows, and whether the window has the keys. */
type Window = { readonly setExtra: (f: (x: Extra) => Extra) => void; readonly focused: () => boolean };

/** The version whose "updated" this window has shown and taken away. */
let gone = '';
/** A countdown kept for the window's return, when "updated" came while it was away. */
let waiting: (() => void) | null = null;

/** Where an update stands, into the window: `undefined` (a daemon that does not say) changes nothing. */
export const showUpdate = (s: Window, shown: UpdateShown | null | undefined): void => {
  if (shown === undefined) return;
  const news = shown?.kind === 'updated';
  s.setExtra((x) => ({ ...x, update: news && shown.version === gone ? null : shown }));
  waiting = null;
  if (!news || shown.version === gone) return;
  const count = (): void => {
    setTimeout(() => {
      gone = shown.version;
      s.setExtra((x) => (x.update?.kind === 'updated' ? { ...x, update: null } : x));
    }, UI.toastMs).unref();
  };
  if (s.focused()) count();
  else waiting = count;
};

/** The window has the keys again: an "updated" that came while it was away starts its time now. */
export const updateSeen = (): void => {
  const count = waiting;
  waiting = null;
  count?.();
};
