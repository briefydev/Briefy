// What quitting Briefy leaves running (2026-10-05): the rooms whose CLI is open go on in the daemon, and the next
// `briefy` comes back to them as they stand — tmux's `[detached]`, said in words. The owner closed a room by reaching
// for ^C ^C inside it, because nothing said that leaving Briefy was safe; the ask to quit and the line after it say so.
import { IDLE_MINUTES } from '../harness/idle.js';
import { closedRoom, openRoom } from './tree.js';

type Task = { readonly room?: boolean; readonly state: string; readonly lastAction: string };

/** Past this many, the rooms are counted rather than named: a line, not a list. */
const NAMED = 4;

/** The rooms that go on running once you quit, by their marks — `#N #M` — or counted, past four. */
const running = (ids: readonly string[]): string => (ids.length > NAMED ? `${String(ids.length)} agents` : ids.map((id) => `#${id}`).join(' '));

/** The rooms of a board whose CLI is open: what quitting leaves running. */
export const openRooms = (tasks: Readonly<Record<string, Task>>): readonly string[] =>
  Object.entries(tasks)
    .filter(([, t]) => openRoom(t) && !closedRoom(t))
    .map(([id]) => id);

/** The first `^C` (or `^D`) of two: the ask, and what quitting leaves running where anything does. */
export const quitAsk = (chord: string, rooms: readonly string[]): string => `Press ${chord} again to quit${rooms.length === 0 ? '' : ` · ${running(rooms)} keep${rooms.length === 1 ? 's' : ''} running`}`;

/** The line Briefy leaves on your terminal as it quits: the rooms that run on, else what the daemon does — it stops by
 *  itself once idle (`harness/idle.ts IDLE_MINUTES`), and `/quit` said nothing of it (developer drive, 2026-12-10). `stopped`:
 *  `✕ exit` ended the daemon too (2026-10-05), so nothing runs on — the rooms open again with the next `briefy`.
 *  `remote`: the daemon is another machine's (`briefy --host`), which a `briefy stop` here does not reach. */
export const partingLine = (rooms: readonly string[], o: { readonly stopped?: boolean; readonly remote?: boolean } = {}): string => {
  if (o.stopped === true) return `Briefy stopped${rooms.length === 0 ? '' : ` · ${running(rooms)} open${rooms.length === 1 ? 's' : ''} again on ${rooms.length === 1 ? 'its session' : 'their sessions'} when you run briefy`}`;
  if (rooms.length === 0 && o.remote === true) return '';
  return rooms.length === 0 ? `Left Briefy · the background service stops after ${String(IDLE_MINUTES)} idle minutes · briefy stop ends it now` : `Left Briefy · ${running(rooms)} keep${rooms.length === 1 ? 's' : ''} running · run briefy to come back`;
};
