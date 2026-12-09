// Adding a repo (§C11), which is three entry points into one act: `+` with no repo focused, `+ new` on the
// repos header, and a bare `/repo add`. All three open the **machine's own folder picker**, which can browse
// anywhere, remembers where you were, and — the reason the brief names it — makes a new folder inside itself.
//
// Split out of `loop.ts` because it is the one action with a whole state machine behind it: a dialog outside the
// terminal, a fallback browser inside it, and a directory read per key.
import { homedir } from 'node:os';
import { ADD_FOLDER } from '../ui/keymap-cockpit.js';
import { openLine } from './line-box.js';
import { browseAt, parentOf } from './folders.js';
import { pickFolder, wantsTui, type Picked } from './picker.js';
import type { BrowseAsk } from '../ui/browse.js';
import type { Input } from './input.js';
import type { Painter } from './paint.js';
import type { Session } from './session.js';

export type AddRepo = {
  readonly addRepo: () => void;
  /** One key of the in-TUI browser: the pure reducer said what was asked, and this is the half of it that has to
   *  read a directory. */
  readonly browsed: (ask: BrowseAsk) => void;
  /** Whether the machine's picker, being out, holds this input back from the cockpit (Esc takes it down). */
  readonly holds: (i: Input) => boolean;
};


export const createAddRepo = (s: Session, painter: Painter, o: { readonly runLine: (text: string) => void }): AddRepo => {
  /** Where the browser opens: the repo you are in, or your home when you are not in one. */
  const from = (): string => (s.state().attached.folder === '' ? homedir() : s.state().attached.folder);
  const browse = (): void => {
    s.patch({ browse: browseAt(from()) });
  };
  /** The picker that is out, so Esc can take it down — and so a second `+ new` under it opens no second one. */
  let out: AbortController | null = null;

  /** The picker is **modal** (owner, 2026-09-24): `osPicker` puts the cockpit under it — a dialog says the
   *  picker is out, and `holds` lets no key, paste or press through but Esc. A cancel says nothing at all. The
   *  chosen folder goes through `/repo add <path>`, which is the one command that registers a folder as a repo: a
   *  second path into the daemon for the same act is a second place for it to go wrong. */
  const addRepo = (): void => {
    // With the daemon on another machine (`briefy --host`) the picker and the browser would both show *this* machine's
    // folders, and a folder chosen here is a path that machine may not have — or has as something else. A box asks for
    // a path on that machine instead (task row 127), where the line was left in the composer to finish.
    const { there } = s.props;
    if (there !== undefined) {
      openLine(s, { kind: 'folder', host: there.target });
      return;
    }
    if (wantsTui(process.argv, process.env)) {
      browse();
      return;
    }
    if (out !== null) return;
    const mine = new AbortController();
    out = mine;
    s.patch({ osPicker: true });
    painter.schedule();
    void pickFolder({ platform: process.platform, env: process.env, signal: mine.signal })
      // A flag that is never cleared is a cockpit that never takes a key again, so the clearing does not depend
      // on the dialog behaving: whatever the spawn does, the cockpit comes back (R20 review).
      .catch((): Picked => ({ kind: 'cancelled' }))
      .then((picked) => {
        out = null;
        s.patch({ osPicker: false });
        painter.schedule();
        if (picked.kind === 'unavailable') browse();
        if (picked.kind === 'chosen') o.runLine(`${ADD_FOLDER}${picked.path}`);
      });
  };

  /** The picker is out and modal (owner, 2026-09-24): the cockpit waits under it as a window waits under its
   *  sheet. No key, paste or press reaches it; Esc — a fast Esc Esc too — takes the picker down, which is a
   *  cancel. The terminal's own answers and its focus still land: they are not the person asking for anything. */
  const holds = (i: Input): boolean => {
    if (out === null || (i.kind !== 'key' && i.kind !== 'paste' && i.kind !== 'mouse')) return false;
    if (i.kind === 'key' && i.key.escape) out.abort();
    return true;
  };

  const browsed = (ask: BrowseAsk): void => {
    const b = s.state().ui.browse;
    if (ask === null || b === null) return;
    if (ask.kind === 'state') s.patch({ browse: ask.next });
    if (ask.kind === 'open') s.patch({ browse: browseAt(ask.path, b) });
    if (ask.kind === 'up') s.patch({ browse: browseAt(parentOf(b.path), b) });
    if (ask.kind === 'home') s.patch({ browse: browseAt(homedir(), b) });
    if (ask.kind === 'close') s.patch({ browse: null });
    if (ask.kind === 'choose') {
      s.patch({ browse: null });
      o.runLine(`${ADD_FOLDER}${ask.path}`);
    }
  };

  return { addRepo, browsed, holds };
};
