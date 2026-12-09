// The settings dialog's values (2026-10-01): asked of the daemon on connect, again whenever the dialog opens, and again
// every time a setting moves anywhere — `settings.changed`, a rule kept or forgotten (`ui/state.ts SETTLES`) — so an
// open dialog shows a change made from another window, the phone or a typed line in the same breath (R29). No timer
// and no poll: the daemon says when to ask. The marks ride along: the daemon keeps them, and the client's copy
// (`ui.marks`) follows every answer, as the dial's follows `profile.changed`.
import { settingsView, type SettingsView } from '../core/rpc.js';
import { marksOf } from '../core/theme.js';
import type { EffectDeps } from './diff-files.js';
import { newestWins, routedRead } from './attached-reads.js';
import type { Extra } from '../ui/live.js';
import type { Ui } from '../ui/keymap.js';

type Holds = Pick<Extra, 'settings'>;
type Seen = { readonly attached_seq: number; readonly screen: { readonly settings: number }; readonly ui: Pick<Ui, 'settings' | 'marks' | 'rulesFresh'> };
type Deps<X extends Holds> = EffectDeps<Seen, X> & { readonly patch: (p: Partial<Ui>) => void };

/** What the values are keyed on: the attachment, and how many times a setting has moved under it. */
const keyOf = (s: Seen): string => `${String(s.attached_seq)}:${String(s.screen.settings)}`;

/** What the client's own state follows of the values: the marks the sidebar wears, and where your new rules go (task
 *  row 93) — what ⇥ on a rule line walks from. A folder with no git keeps them everywhere, whatever the rule says
 *  (task row 97): the hint says where they go. A project you come back to wears them from its cache (`move.ts`). */
export const settingsUi = (v: SettingsView): { readonly marks: Ui['marks']; readonly rulesFresh: SettingsView['rules']['fresh'] } => ({ marks: marksOf(v.marks), rulesFresh: v.rules.here ? v.rules.fresh : 'everywhere' });

export const settingsEffect = <X extends Holds>(d: Deps<X>): (() => void) => {
  let askedFor: string | null = null;
  let open = false;
  const order = newestWins();
  return () => {
    const st = d.state();
    const key = keyOf(st);
    // Opening is a reason to read again too: a value that moved by a path that says nothing — a hand edit of the
    // config — is right the next time anyone looks.
    const opening = st.ui.settings !== null && !open;
    open = st.ui.settings !== null;
    if (key === askedFor && !opening) return;
    askedFor = key;
    void routedRead(d, order, { method: 'settings.get', schema: settingsView, put: (x, settings) => ({ ...x, settings }) }).then((v) => {
      if (v === null) return;
      const { marks, rulesFresh } = settingsUi(v);
      if (d.state().ui.marks !== marks || d.state().ui.rulesFresh !== rulesFresh) d.patch({ marks, rulesFresh });
      d.changed();
    });
  };
};
