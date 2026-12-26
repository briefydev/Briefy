// **A session with no sandbox has its CLI's hook heard before anything the user gave it reaches the CLI.** Its screen is shown
// meanwhile. What the user types waits for the answer to the open, and goes once to the program that runs then.
import { randomUUID } from 'node:crypto';
import { realpath, rm } from 'node:fs/promises';
import { onAbort } from '../core/abort.js';
import { tryCatch } from '../core/result.js';
import type { RoomDoor, RoomSpawn, SpawnOptions, Worker } from './adapter.js';
import { NeedsSandbox, type SlowStart } from './own-start.js';
import { ownTemp } from './own-temp.js';

/** Why a CLI that told no event in time has its session in the sandbox. */
export const UNHEARD = 'Briefy’s hook was not heard from this CLI as it started';
export const CLOSED = 'this session was closed as it started';
/** `ran`: a program that was not heard ran on the session's own id. `gave`: with the words it was to start on. `where`: it was
 *  not heard in the session's checkout, or not in an empty folder either. `why`: as the row says it. */
export class Unheard extends NeedsSandbox { constructor(readonly ran: boolean, readonly gave: boolean, readonly where: 'checkout' | 'elsewhere' = 'checkout', why = UNHEARD) { super(why); } }

/** An open under way: what a close of it ends, and who shows the screen of each program it starts. */
export type Underway = { readonly closes: AbortSignal; readonly shows: (worker: Worker) => void };
type Came = 'heard' | 'ended' | 'nothing' | 'closed';
type Opens = { readonly door: Pick<RoomDoor, 'open'>; readonly waitMs: number; /** What a start now takes longer for, asked before each program. */ readonly slow?: () => Promise<SlowStart | null>; readonly options: SpawnOptions; readonly at: Underway };
/** A program started, and what came first of its hook's first event, its end, a close and its time. */
const opened = async ({ door, waitMs, slow, options, at }: Opens, room: RoomSpawn): Promise<{ readonly worker: Worker; readonly came: Came }> => {
  const longer = slow === undefined ? null : await slow();
  if (at.closes.aborted) throw new Error(CLOSED);
  const first = Promise.withResolvers<Came>();
  let given = false;
  const giveUp = (came: Came) => (): void => { given = true; first.resolve(came); };
  const late = setTimeout(giveUp('nothing'), longer?.waitMs ?? waitMs), detach = onAbort(at.closes, giveUp('closed'));
  try {
    const worker = door.open({ ...options, hooked: () => { first.resolve('heard'); } }, {
      ...room,
      // The end of a program given up is no news of the session's.
      told: (news) => {
        if (given) return undefined;
        if (news.kind === 'exit') first.resolve('ended');
        return room.told(news);
      },
    });
    at.shows(worker);
    return { worker, came: await first.promise };
  } finally { clearTimeout(late); detach(); }
};
/** Closes a program that was not heard, and says what follows: that it was cut off where what it took longer for is still to do. */
const givenUp = async ({ slow }: Opens, { worker, came }: Awaited<ReturnType<typeof opened>>, { ran, gave, where }: Pick<Unheard, 'ran' | 'gave' | 'where'>): Promise<never> => {
  await worker.close();
  if (came === 'closed') throw new Error(CLOSED);
  const left = came === 'nothing' ? await slow?.() : null;
  throw new Unheard(ran, gave, where, left?.cut);
};

/** A program of its own, on none of the session's words or conversation, heard and closed. */
const proven = async (o: Opens, room: RoomSpawn, where: Unheard['where']): Promise<void> => {
  const bare: { -readonly [K in keyof RoomSpawn]: RoomSpawn[K] } = { ...room };
  delete bare.first;
  delete bare.chat;
  const tried = await opened(o, { ...bare, session: randomUUID(), resume: false, proof: true, told: () => undefined });
  if (tried.came !== 'heard') return givenUp(o, tried, { ran: false, gave: false, where });
  await tried.worker.close();
};
/** The session's program where its CLI runs no hook before the user has answered a question of its own. Its hook is heard in an
 *  empty folder, trusted in the session's home alone. The program then takes the user's keys, for that question. */
export const heardElsewhere = async (o: Opens, room: RoomSpawn): Promise<Worker> => {
  const folder = await realpath(await ownTemp('start'));
  try { await proven({ ...o, options: { ...o.options, cwd: folder } }, { ...room, ...(room.own === undefined ? {} : { own: { ...room.own, trusts: folder } }) }, 'elsewhere'); }
  finally { await tryCatch(() => rm(folder, { recursive: true, force: true })); }
  if (o.at.closes.aborted) throw new Error(CLOSED);
  const worker = o.door.open(o.options, room);
  o.at.shows(worker);
  return worker;
};
/** The session's program, once its hook was heard. Words on the command line cannot wait for that, so a program of its own is
 *  heard first, without them. Throws `Unheard` where none is heard. */
export const heardFirst = async (o: Opens, room: RoomSpawn): Promise<Worker> => {
  if (room.first !== undefined) await proven(o, room, 'checkout');
  const it = await opened(o, room);
  return it.came === 'heard' || it.came === 'ended' ? it.worker : givenUp(o, it, { ran: true, gave: room.first !== undefined, where: 'checkout' });
};
