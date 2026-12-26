// A room's controls beside the runner's (rooms P1b and P2, task rows 4 and 6): what `/room`, `/done`, `/room login` and a
// room's turn commands reach, the runner with a room's own answers in front of its own, and the boot that brings the
// rooms a restart cut short back. Split from `rooms.ts`, which holds the rooms themselves, at the 300-line rule (R6).
import { err, ok, type Result } from '../core/result.js';
import type { TaskControls } from '../tools/types.js';
import { roomAdapterOf, type AdapterId, type WorkerAdapter } from '../workers/adapter.js';
import { turnControls } from './room-turns.js';
import { handOver } from './room-handover.js';
import { createRooms, type Rooms, type RoomsOptions } from './rooms.js';
import { offerOf, STILL_OPENING, type RoomCliOffer, type RoomOpen } from './rooms-api.js';
import type { RoomPick } from '../core/rpc.js';
import type { TaskRunner } from './tasks.js';

/** The rooms of a repo that has workers, and its runner with them in front (`roomsFirst`). */
export const withRooms = (o: RoomsOptions, runner: TaskRunner): { readonly rooms: Rooms; readonly runner: TaskRunner } => {
  const rooms = createRooms(o);
  return { rooms, runner: roomsFirst(rooms, runner) };
};

/** Why a CLI cannot be driven in a folder that is not a repo yet, in the owner's words (task row 64). */
export const NEEDS_GIT = "needs git — Briefy's first task sets it up";

/** What the `+` form offers where no room can open because the folder is not a repo: each installed CLI that could
 *  drive one — signed in, or on your PATH — greyed, saying why, never silently nothing (task row 64). */
export const greyedClis = (installed: readonly WorkerAdapter[]): readonly RoomCliOffer[] => installed.filter((a) => a.room !== undefined).map((a) => ({ ...offerOf(a), models: [], unavailable: NEEDS_GIT }));

/** The two controls a room adds (`TaskControls`): `/drive <cli>` — the CLI as you type its name at your own shell,
 *  opened for you to drive — and `/done`, or why neither can be. `bare`: what the form offers with no rooms here. */
export const roomControls = (rooms: Rooms | null, noPool: string, bare: () => readonly RoomCliOffer[]): Pick<TaskControls, 'room' | 'roomClis' | 'roomGate' | 'roomSignedIn' | 'roomClose' | 'roomMeter' | 'roomTab' | 'roomsAtWork' | 'done' | 'roomLogin' | 'roomSignIn' | 'roomRace' | 'turns' | 'undo' | 'again'> => {
  /** A CLI by the name you type it by at your own shell, and what its rooms do — or why they cannot. */
  const byName = (cli: string, unknown: string, act: (r: Rooms, adapter: AdapterId) => Promise<Result<string, string>>): Promise<Result<string, string>> => {
    const adapter = roomAdapterOf(cli);
    if (rooms === null) return Promise.resolve(err(noPool));
    return adapter === null ? Promise.resolve(err(unknown)) : act(rooms, adapter);
  };
  return {
    // The `+` form's pick: what its CLI starts on, and the model and effort it runs at, each absent for the CLI's own.
    room: (cli, pick, asPerson, call) => byName(cli, `no CLI called ${cli} — /drive with its name as you type it`, (r, adapter) => opening(r, adapter, pick, { asPerson, ...call })),
    roomClis: (asPerson) => rooms?.ways(asPerson) ?? Promise.resolve(bare()),
    // A name no room opens on goes on to `room`, which says so.
    roomGate: (cli, key, asPerson) => {
      const adapter = roomAdapterOf(cli);
      return rooms === null || adapter === null ? Promise.resolve(ok(null)) : rooms.gate(adapter, key, asPerson);
    },
    roomSignedIn: (taskId) => rooms?.signedIn(taskId) ?? Promise.resolve(err(noPool)),
    roomClose: (taskId, why) => (rooms?.has(taskId) === true ? rooms.close(taskId, why) : null),
    roomMeter: (taskId) => rooms?.meter(taskId), roomTab: (taskId) => rooms?.tab(taskId) ?? {},
    roomsAtWork: () => rooms?.atWork() ?? false,
    done: (taskId, off) => rooms?.done(taskId, off) ?? Promise.resolve(err(noPool)),
    roomLogin: (cli) => byName(cli, `no CLI called ${cli}`, (r, adapter) => r.login(adapter)),
    roomSignIn: (cli, asPerson) => {
      const adapter = roomAdapterOf(cli);
      return rooms === null || adapter === null ? Promise.resolve('') : rooms.signIn(adapter, asPerson);
    },
    roomRace: (clis, prompt, asPerson) => {
      const adapters = clis.map((cli) => roomAdapterOf(cli));
      const unknown = clis.find((_cli, i) => adapters[i] === null);
      if (rooms === null) return Promise.resolve(err(noPool));
      return unknown === undefined ? rooms.race(adapters.filter((a) => a !== null), prompt, asPerson) : Promise.resolve(err(`no CLI called ${unknown} — /drive race <cli> <cli> <prompt>`));
    },
    ...turnControls(rooms, noPool),
  };
};

/** A room's opening. A client that hands a terminal over (`hands`) was answered the login it waits on before this
 *  (`handlers.ts`); any other — the phone, `briefy say` — is gated here, and a CLI that is not signed in signs in from a
 *  card (`room-device-login.ts`). That room opens once the sign-in ends, as whoever asked for it: what it runs and is
 *  told was fixed when they asked. */
const opening = async (r: Rooms, adapter: AdapterId, pick: RoomPick | undefined, by: Pick<RoomOpen, 'asPerson' | 'byPhone' | 'off'>): Promise<Result<string, string>> => {
  const how: RoomOpen = { ...openOf(pick), ...by }, gated = pick?.hands === true ? ok(null) : await r.gate(adapter, pick?.key, by.asPerson);
  if (!gated.ok || gated.value === null) return gated.ok ? r.open(adapter, how) : gated;
  return r.device(adapter, gated.value, () => r.open(adapter, how));
};

/** The boot: a room a restart cut short comes back on its session, whatever the dial — it is your own terminal. */
export const reviveRooms = (w: { readonly rooms: Rooms } | null): void => {
  if (w !== null) void w.rooms.revive();
};

/** The task controls a room answers before the runner does: its screen, `^A a` — which reopens a room whose program
 *  ended — `^Q`, which leaves a room running (only a worker's own terminal closes on it, P1), `/tell` — the baton —
 *  `/pause`, which closes its CLI to resume later, `/kill`, and a switch. */
const roomsFirst = (rooms: Rooms, runner: TaskRunner): TaskRunner => ({
  ...runner,
  screen: (taskId) => (rooms.has(taskId) ? rooms.screen(taskId) : runner.screen(taskId)),
  attach: (taskId) => (rooms.has(taskId) ? rooms.attach(taskId) : runner.attach(taskId)),
  detach: (taskId) => (rooms.has(taskId) ? rooms.left(taskId) : runner.detach(taskId)),
  tell: (taskId, text, by) => (rooms.has(taskId) ? rooms.tell(taskId, text) : runner.tell(taskId, text, by)),
  // Row 50: a room changes provider only by a hand-over to a new room (`room-handover.ts`).
  switch: (taskId, to, off) => (rooms.has(taskId) ? handOver(rooms, taskId, to, off) : runner.switch(taskId, to)),
  // A room has no turn to stop at: a pause closes its CLI, its session kept for the room's next opening.
  pause: (taskId, why) => {
    if (!rooms.has(taskId)) return runner.pause(taskId, why);
    const opening = rooms.opening(taskId);
    void rooms.rest(taskId);
    return ok(opening ? `#${taskId} is ${STILL_OPENING}` : `#${taskId}'s CLI is closing — opening the room again takes it up where it was`);
  },
  kill: (taskId, door) => {
    if (!rooms.has(taskId)) return runner.kill(taskId, door);
    void rooms.close(taskId, door === undefined ? 'stopped from the board' : `stopped with ${door}`);
    return ok(`agent #${taskId} is closing — its checkout and branch stay`);
  },
});

/** The form's pick as a room's first launch: its prompt is the CLI's first, and a blank one opens it idle. */
const openOf = (pick: RoomPick | undefined): RoomOpen | undefined =>
  pick === undefined ? undefined : { ...(pick.prompt === undefined || pick.prompt.trim() === '' ? {} : { first: pick.prompt }), ...(pick.model === undefined ? {} : { model: pick.model }), ...(pick.effort === undefined ? {} : { effort: pick.effort }), ...(pick.chat === undefined ? {} : { chat: pick.chat }) };
