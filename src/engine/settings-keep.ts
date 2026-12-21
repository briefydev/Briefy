// A line typed into a settings row, kept (task row 127; the owner, 2026-10-10: "it should show composer inside the modal
// and not take a user to briefy composer"): a ceiling, the branch work lands on, a server of yours — sent through the
// dialog's quiet door (`settings.set`), and the daemon's answer said on the row it was typed in. Its yes closes the
// typing; its no keeps what you typed, with why. A dialog closed meanwhile has no row to say it on: a no goes to the
// corner, and a yes is already the value the row shows.
import type { SettingsKeep } from '../core/rpc.js';
import type { Session } from './session.js';

/** What the row says of a yes that came with no words of its own. */
const KEPT = 'kept';

export const keepTyped = (s: Session, say: (text: string) => void, row: string, keep: SettingsKeep): void => {
  void s.props.client.call('settings.set', keep).then((r) => {
    const at = s.state().ui.settings;
    if (at === null) {
      if (!r.ok) say(`rejected: ${r.error}`);
      return;
    }
    const text = r.ok ? (typeof r.value === 'string' && r.value !== '' ? r.value : KEPT) : r.error;
    s.patch({ settings: { ...at, ...(r.ok ? { input: null } : {}), said: { row, text, bad: !r.ok } } });
  });
};
