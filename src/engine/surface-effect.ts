// The fetch behind the three surfaces a command opens (pass 4 §2). Its own file because `effects.ts` is at the
// 300-line rule and because this one thing is testable on its own: a fake client in, a view out.
//
// The shape is the one every other fetch here uses — key on what is being asked for, drop a late answer for an
// ask that has since changed. What is particular to these three is that the modal is **already open** when the
// fetch starts (`derive.ts opening` puts an empty view up with the ask), so a slow socket shows an empty box
// rather than nothing at all, and the box does not move when the rows land.
import { openedView } from '../ui/opened-wire.js';
import type { Client } from '../ui/client.js';
import type { Ui } from '../ui/keymap.js';

type Deps = {
  readonly client: Pick<Client, 'call'>;
  readonly state: () => { readonly ui: Ui; readonly now: number; readonly screen: { readonly nextSeq: number } };
  readonly patch: (p: Partial<Ui>) => void;
  readonly changed: () => void;
};

/** **The ask, while its modal is up** — '' once anything else holds the screen. The ask alone outlived its modal:
 *  `^L` and a screen an event raises (the gate, the plan) take the view down and leave `ui.surface` set, so the
 *  same `/report 6` typed again was the same key, nothing was fetched, and the box sat on `reading…` until an Esc
 *  cleared both and a second try worked (the 2026-09-22 drive, row 20: the daemon answered every call in time). */
/** …and **read again on every line the conversation gains** while it is up. A key on an open list acts through the
 *  daemon — `d` forgets, `w` writes `.briefy.json` — and its answer lands as a line, so the list re-reads only once
 *  the act is done. Keyed on the ask alone, `d` forgot a memory and the list went on showing it, and `/checks` still
 *  said "1 not declared" over the commit that declared it (owner, 2026-10-07). `nextSeq`, not the count of lines:
 *  the count stops at its cap. */
const keyOf = (st: { readonly ui: Pick<Ui, 'surface' | 'screen'>; readonly screen: { readonly nextSeq: number } }): string =>
  st.ui.surface === null || st.ui.screen?.kind !== st.ui.surface.kind ? '' : `${st.ui.surface.kind}:${st.ui.surface.arg}:${String(st.screen.nextSeq)}`;

export const surfaceEffect = (d: Deps): (() => void) => {
  let asked = '';
  return () => {
    const key = keyOf(d.state());
    if (key === asked) return;
    asked = key;
    const ask = d.state().ui.surface;
    if (key === '' || ask === null) return;
    void openedView(d.client, ask, () => ({ now: d.state().now })).then((view) => {
      // A late answer for a modal that has been closed, asked something else, or covered by a screen an event
      // raised is dropped — the diff's and the worker screen's own rule, and the reason a fast Esc cannot be
      // overwritten by the socket a beat later.
      if (view === null || keyOf(d.state()) !== key) return;
      d.patch({ screen: view });
      d.changed();
    });
  };
};
