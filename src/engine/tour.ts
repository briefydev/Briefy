// The dry run, from the client's side (task row 54). The launcher fetched the welcome card with everything else
// (`attach.ts fetchAll`); its ⏎ moves the session into the dry run's repo, Esc there brings it back and ends the
// run, and Esc on the card turns it down for good. Everything the run does is the daemon's; this only moves the session.
import { tourStarted } from '../core/rpc.js';
import type { Client } from '../ui/client.js';
import type { Session } from './session.js';
import { FAILED, type Tell } from '../ui/live.js';
import { welcomed } from './attach.js';
import { reduceEditor } from '../ui/editor.js';

type TourAction = 'start' | 'skip' | 'leave';

type Deps = { readonly client: Pick<Client, 'call'>; readonly session: Session; readonly switchRepo: (target: string, move?: { readonly quiet?: boolean }) => Promise<void>; readonly say: Tell };

/** The command that runs the dry run again, from anywhere (`menu.ts` lists it with the client's own). */
export const AGAIN = '/tour';

/** What a line typed during the dry run is told: it has no model to answer it, and its keys are the chips. */
const HELD = 'this is the dry run — no model answers here. Press d or m when it offers them, or Esc to go back';
/** And of a line, which waits for a model: never of `/model`, a command with nothing to send. */
const KEPT = ' to your project, where your line waits in the box';

export type Tour = {
  readonly act: (action: TourAction) => Promise<void>;
  /** The lines the dry run takes before anything else reads them: `/tour`, which starts it again; and, while the
   *  session is in it, a plain line or `/model`, held back with a sentence — any other slash command (what the chips
   *  run) goes through. The run has no model to pick, and "none is signed in here" would be false of the machine. */
  readonly takes: (text: string) => boolean;
  /** **The card's "ready" lines read again after a choice made on it** (walk 2, 2026-11-28: the CLI chosen on the card's
   *  picker, its line still said "chat: your first line asks which installed CLI answers it"): the daemon's words for what
   *  is ready now (`tour-routes.ts`). True where the card changed, so a frame is asked for; nothing while no card is up. */
  readonly ready: () => Promise<boolean>;
};

export const createTour = (d: Deps): Tour => {
  const s = d.session;
  const start = async (): Promise<void> => {
    // The way back is a switch target: a repo by its path, a folder git has never seen by `add` — it is in no list.
    // Started again from inside the run, it is the one the run already holds: the folder the session stands in is
    // the run's own, and `tour.start` puts that away first — Esc then took the owner to a folder that was gone, with
    // no model and no picker (task row 55).
    const at = s.state().attached;
    const back = s.state().ui.tour?.back ?? (at.repo === '' ? `add ${at.folder}` : at.folder);
    s.patch({ welcome: null });
    const r = await d.client.call('tour.start');
    const started = r.ok ? tourStarted.safeParse(r.value) : null;
    if (!r.ok || started?.success !== true) {
      d.say(r.ok ? 'the dry run did not start' : r.error, '', FAILED);
      return;
    }
    s.patch({ tour: { ...s.state().ui.tour, back } });
    await d.switchRepo(started.data.folder);
  };
  const leave = async (): Promise<void> => {
    const t = s.state().ui.tour;
    if (t === null) return;
    s.patch({ tour: null });
    // Ended first, then home: the switch reads the repo list, and the dry run's row must already be gone from it.
    await d.client.call('tour.end');
    // Quiet: coming home is no news, and its `repo:` line stayed in the project's chat (the sixth walk, 2026-11-29).
    await d.switchRepo(t.back, { quiet: true });
    // A hint for the moment, in the corner, never a line of your project's chat (the first-time walk, 2026-11-28: the
    // tour's last caption stayed in the conversation it came home to).
    const { kept } = t;
    if (kept !== undefined) s.updateEditor((e) => reduceEditor(e, { type: 'set', text: e.text === '' ? kept : `${e.text}\n${kept}` }));
    d.say(kept === undefined ? 'now yours — one line, and it runs the same way on a real model' : 'now yours — your line is in the box, Enter sends it', '', { note: 'hint' });
  };
  const skip = async (): Promise<void> => {
    s.patch({ welcome: null });
    await d.client.call('tour.skip');
  };
  const actions: Readonly<Record<TourAction, () => Promise<void>>> = { start, skip, leave };
  const ready = async (): Promise<boolean> => {
    if (s.state().ui.welcome === null) return false;
    const now = await welcomed(d.client);
    if (now === null || s.state().ui.welcome === null) return false;
    s.patch({ welcome: now });
    return true;
  };
  return {
    ready,
    act: (action) => actions[action](),
    takes: (text) => {
      const line = text.trim();
      if (line === AGAIN) {
        void start();
        return true;
      }
      const { tour } = s.state().ui;
      if (tour === null || line === '' || (line.startsWith('/') && line !== '/model')) return false;
      const keeps = !line.startsWith('/');
      if (keeps) s.patch({ tour: { ...tour, kept: tour.kept === undefined ? line : `${tour.kept}\n${line}` } });
      d.say(keeps ? `${HELD}${KEPT}` : HELD);
      return true;
    },
  };
};
