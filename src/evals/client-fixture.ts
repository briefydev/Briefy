// The real client on a real wire, booted the way `cli.ts open()` boots it: `repo.attach`, the five fetches, then
// `runClient` on the terminal the caller hands in. E90 (the first-run journey) and E91 (smoothness under load)
// both stand the real client up against a real daemon, and the boot is the one thing about it neither eval is
// about — so it is written once here (R7), and every claim they make is read off a client booted as shipped.
import { attachHere, fetchAll, statusOr } from '../engine/attach.js';
import { runClient } from '../engine/loop.js';
import type { Term } from '../engine/terminal.js';
import type { ClientProps } from '../engine/session.js';
import { connect, type Client } from '../ui/client.js';
import type { Caps } from '../ui/caps.js';

/** What the launcher's client has and this one does too: a true-colour terminal with a mouse, nothing announced. */
const LAUNCHED_CAPS: Caps = { depth: 'truecolor', mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' };
/** `cli.ts DEFAULT_WINDOW`: the window the strip's meter is drawn against. */
const WINDOW_TOKENS = 200_000;

/** The wire to a listening daemon's socket; a socket that refuses is thrown, for the stand to say. */
export const wireTo = async (socket: string): Promise<Client> => {
  const connected = await connect(socket);
  if (!connected.ok) throw new Error(connected.error);
  return connected.value;
};

export type Opened = {
  readonly app: ReturnType<typeof runClient>;
  /** The folder the client stands in, as the daemon spells it. */
  readonly folder: string;
};

/** The client booted on `wire`, standing in `folder`. `repo` is the folder where git has never seen one — the
 *  launcher's `cwdOf` — so the sidebar row and the pane title name the place the client stands in. `again` is
 *  how the client opens the socket once more when the daemon is gone (T36) — the launcher's own `connect`;
 *  a stand that never loses its daemon leaves it out, and the client keeps the wire it was given. */
export const openClient = async (wire: Client, folder: string, term: Term, again?: ClientProps['again']): Promise<Opened> => {
  const { repo, folder: here, note } = await attachHere(wire, folder);
  // Opened as the launcher opens (`cli.ts open`): a plan sign-in's default is kept without the picker.
  const { s, list, rows, replay, dial, kept, welcome } = await fetchAll(wire, { forced: false });
  const notice = [note, kept ?? ''].filter((n) => n !== '').join('\n');
  const app = runClient(
    {
      client: wire,
      ...statusOr(s, { repo, candidate: '?', adapters: [], terminals: [] }),
      repo: repo === '' ? here : repo,
      folder: here,
      fronts: list,
      welcome,
      board: rows,
      profile: dial,
      tail: replay,
      windowTokens: WINDOW_TOKENS,
      caps: LAUNCHED_CAPS,
      ...(notice === '' ? {} : { notice }),
      ...(again === undefined ? {} : { again }),
    },
    term,
  );
  return { app, folder: here };
};
