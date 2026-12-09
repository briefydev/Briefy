// What quitting Briefy leaves running (2026-10-05): the rooms whose CLI is open go on in the daemon, and the next
// `briefy` comes back to them as they stand — tmux's `[detached]`, said in words. The owner closed a room by reaching
// for ^C ^C inside it, because nothing said that leaving Briefy was safe; the ask to quit and the line after it say so.
import { closedRoom, openRoom } from './tree.js';

type Task = { readonly room?: boolean; readonly state: string; readonly lastAction: string };

/** Past this many, the rooms are counted rather than named: a line, not a list. */
const NAMED = 4;

/** The rooms that go on running once you quit, by their marks — `#N #M` — or counted, past four. */
const running = (ids: readonly string[]): string => (ids.length > NAMED ? `${String(ids.length)} rooms` : ids.map((id) => `#${id}`).join(' '));

/** The rooms of a board whose CLI is open: what quitting leaves running. */
export const openRooms = (tasks: Readonly<Record<string, Task>>): readonly string[] =>
  Object.entries(tasks)
    .filter(([, t]) => openRoom(t) && !closedRoom(t))
    .map(([id]) => id);

/** The first `^C` (or `^D`) of two: the ask, and what quitting leaves running where anything does. */
export const quitAsk = (chord: string, rooms: readonly string[]): string => `press ${chord} again to quit${rooms.length === 0 ? '' : ` · ${running(rooms)} keep${rooms.length === 1 ? 's' : ''} running`}`;

/** The line Briefy leaves on your terminal as it quits, where a room runs on; empty where none does. `stopped`: `✕ exit`
 *  ended the daemon too (2026-10-05), so nothing runs on — the rooms open again on their sessions with the next `briefy`. */
export const partingLine = (rooms: readonly string[], o: { readonly stopped?: boolean } = {}): string => {
  if (o.stopped === true) return `briefy stopped${rooms.length === 0 ? '' : ` · ${running(rooms)} open${rooms.length === 1 ? 's' : ''} again on ${rooms.length === 1 ? 'its session' : 'their sessions'} when you run briefy`}`;
  return rooms.length === 0 ? '' : `left briefy · ${running(rooms)} keep${rooms.length === 1 ? 's' : ''} running · run briefy to come back`;
};
