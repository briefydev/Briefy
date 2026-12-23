// **An update that cuts no agent** (task row 128). A newer Briefy waited for every task to end, and a room is a task that
// never ends: an update waited for ever behind an open room, or `restart --force` cut its agents mid-turn. Now the old
// daemon stops only at a safe point. Each task a worker runs is asked to pause at its next checkpoint, for an update —
// the next daemon takes it up again by itself (`restart.ts pausedForUpdate`) — and the daemon waits until no task runs,
// no room is mid-turn and no chat turn is answering. Then it stops, and the client that asked starts the newer one
// (`revive.ts`); a room comes back on its own session (`rooms.ts revive`).
import { openSync } from 'node:fs';
import { paths } from '../core/paths.js';
import { spawnDaemon } from '../core/runtime.js';
import type { EventBus } from '../core/events.js';
import { FOR_AN_UPDATE, resumeLift } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import type { Asker } from './ask.js';
import { pausedOutcome } from './legs.js';
import { moveTask, rowSaved } from './task-row.js';
import { log } from '../core/log.js';
import { toError } from '../core/result.js';

/** A task a worker is on: what pauses at its checkpoint. A room's row says `running` for as long as it is open. */
const RUNNING: ReadonlySet<string> = new Set(['running', 'verifying']);
/** How often the daemon looks again whether every agent is between turns. */
const LOOK_EVERY_MS = 1000;
/** How long an update waits for its safe point before it goes anyway (scale step 4; the owner 2026-10-22, "2 minutes"):
 *  each worker was asked for its checkpoint at once, so what still works here is a checkpoint still being written or a
 *  task's checks, and those are left for the next daemon (`update-leave.ts`). Waits measured before it: 43 s, 55 s, 7 min
 *  and 8 min 16 s — the longest a task's checks queued and ran, every early-paused task idle meanwhile. */
const DEADLINE_MS = 120_000;

export const UPDATE_SAID = 'Briefy restarts once every agent is between turns, and paused tasks continue by themselves after';
/** What ends the wait: the deadline for workers, never for an answer (`mustFinish`, a chat turn); `rolling` off, no deadline. */
export const waitEnds = (o: Pick<UpdateRules, 'rolling'>): string => o.rolling?.() === false
  ? 'a card that comes up meanwhile holds it until you answer'
  : 'a worker holds it for 2 minutes at most and goes on after it; a chat turn, a plan or a review is let finish';
/** **An update nobody at the screen asked for waits for no card** (speed build 6; the owner 2026-10-27, "file both"):
 *  the merge queue asks one after it lands work on main (`scripts/gate.sh take_main`), and a restart closes every card
 *  still up (`cards-left.ts`), so while one waits on you it is not asked at all — the next landing asks again. */
export const HELD_FOR_CARD = 'not now — a card waits on you, and a restart would close it';

export type SafeUpdate = {
  /** `ifNoCard`: an update a script asks for, held while any card is up (`HELD_FOR_CARD`); one already asked goes on. */
  readonly request: (o?: { readonly ifNoCard?: boolean }) => Promise<string>;
  /** One look at every attachment: each task not yet asked is asked to pause, and what still works is named. */
  readonly survey: () => { readonly busy: boolean; readonly named: readonly string[] };
};

/** The daemon goes at the safe point, and starts its successor as its process ends: after its shutdown took the
 *  socket and the pid file away (`daemon.ts`), so the successor claims both with no wait, and through the install's
 *  link (`core/runtime.ts self`), so it is the version an update just put there (2026-10-13) — where no client was
 *  open to start one, no daemon came back. An open client starting one too is the race every start has, and the
 *  claim settles it. Spawned on `exit`, so all of it is synchronous (measured on bun 1.4.2: the child runs). */
/** Under a supervisor of our own unit (`launchd.ts`, `systemd.ts`, which say so in its environment) the supervisor starts
 *  the successor (scale step 4): this exit code asks it to, and one started by hand would run outside it. */
const SUPERVISED = 'BRIEFY_SUPERVISOR';
const AGAIN_EXIT = 75;
let leaving = false;
export const leaveForUpdate = (): void => {
  leaving = true;
  if (process.env[SUPERVISED] === undefined) process.once('exit', () => {
    spawnDaemon(openSync(paths.log, 'a'));
  });
  process.kill(process.pid, 'SIGTERM');
};

/** The daemon's exit code at its stop: one its supervisor starts again where it goes for an update, else 0. */
export const exitCodeAtStop = (o: { readonly leaving: boolean; readonly env: NodeJS.ProcessEnv } = { leaving, env: process.env }): number => (o.leaving && o.env[SUPERVISED] !== undefined ? AGAIN_EXIT : 0);

/** What an update reads of a repo's attachment: its rows, the cards its tasks wait on, its tasks' pause and its rooms'
 *  turns — and its store and bus, to hand a start it held to the next daemon. */
type Attached = {
  readonly folder: string;
  readonly store: Pick<Store, 'task' | 'tasks' | 'writeRowEvent'>;
  readonly bus: Pick<EventBus, 'emit' | 'inject'>;
  readonly asker: Pick<Asker, 'waitedOn' | 'pending'>;
  readonly tasks: Pick<TaskControls, 'pause' | 'roomsAtWork' | 'leaveForUpdate'>;
};

/** The daemon's one queue of starts (`core/semaphore.ts`), as an update holds it: the hold (`pressure.ts`), and
 *  whether a task is still waiting in it for a slot. */
export type Starts = { readonly hold: (why: () => string) => void; readonly waiting: (taskId: string) => boolean };

const workersOn = (b: Attached): readonly TaskRow[] => taskRows(b.store).filter((r) => r.room === '' && RUNNING.has(r.state));

/** Planners and reviewers return to a caller in this daemon. Pausing them loses that caller, and boot ends their
 *  short jobs rather than resuming them (`review-session.ts endLeftShortJobs`). Let their answer finish like a turn. */
const mustFinish = (r: TaskRow): boolean => r.mode === 'investigate' || r.mode === 'review';

/** A room mid-turn holds an update only where a stop closes rooms: released, its program runs on through the restart
 *  (scale step 3, `scale.releaseRooms`). */
const roomBusy = (b: Attached, o: { readonly roomsHold: boolean }): boolean => o.roomsHold && b.tasks.roomsAtWork?.() === true;

/** **What the restart waits on, named** (S143): `briefy restart` and a held row said only "once every agent is between
 *  turns", and nobody could tell which task — or which of its cards, unanswered — kept it waiting. */
const blockersIn = (b: Attached, o: { readonly roomsHold: boolean }): readonly string[] => [
  ...workersOn(b).map((r) => `task #${r.id}${b.asker.waitedOn(r.id).map((c) => ` on card "${c.text.split('\n')[0] ?? ''}"`).join('')}`),
  ...(roomBusy(b, o) ? [`a room in ${b.folder} mid-turn`] : []),
];

/** **A card a restart loses**: one nothing asks again after it — not `kept` by what raised it, nor a working task's, whose
 *  turn is cut for the update and asks afresh when it goes on (`cards-left.ts`). On 2026-10-28 main was not live from
 *  03:26 to past 10:00 behind cards every boot asks again; the owner: hold only for a card a restart loses. */
const lostIn = (b: Attached) => (q: ReturnType<Attached['asker']['pending']>[number]): boolean => q.kept !== true && !workersOn(b).some((r) => r.id === q.taskId);

/** A start the hold kept off a worker never ran here: paused for the update, so the next daemon starts it by itself
 *  (`restart.ts pausedForUpdate`) as it does the tasks paused at their checkpoints. */
const handOn = (b: Attached, starts: Starts): void => {
  for (const r of taskRows(b.store).filter((t) => starts.waiting(t.id))) {
    const saved = moveTask(b, r.id, { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused'], summary: pausedOutcome(FOR_AN_UPDATE) }, { type: 'task.paused', why: FOR_AN_UPDATE, lift: resumeLift(r.id) });
    if (!rowSaved(b.bus, r.id, saved)) return;
  }
};

/** `rolling` is `scale.rollingUpdate` (off: no deadline, as before step 4); `roomsHold`, whether a stop closes rooms. */
export type UpdateRules = { readonly rolling?: () => boolean; readonly roomsHold?: () => boolean; readonly deadlineMs?: number };

/** `taken`: the commands answered as taken and still running (`front-actions.ts laterRunning`) — a `/merge` cut mid-way
 *  runs again from its start in the next daemon, and one cut after it set your checkout aside leaves it set aside. */
export const safeUpdate = (o: { readonly all: () => readonly Attached[]; readonly chatting: () => boolean; readonly taken?: () => readonly string[]; readonly stop: () => void; readonly everyMs?: number; readonly starts?: Starts } & UpdateRules): SafeUpdate => {
  let asked = false;
  let gone = false;
  const told = new Set<string>();
  const roomsHold = (): boolean => o.roomsHold?.() ?? true;
  const named = (): readonly string[] => [...o.all().flatMap((b) => blockersIn(b, { roomsHold: roomsHold() })), ...(o.chatting() ? ['a chat turn'] : []), ...(o.taken?.() ?? [])];
  const waitsOn = (): string => {
    const all = named();
    return all.length === 0 ? '' : `waiting on ${all.join(', ')}`;
  };
  /** Each task not yet asked is asked to pause; true while any agent of this repo is mid-turn. */
  const busyIn = (b: Attached): boolean => {
    const working = workersOn(b);
    for (const r of working.filter((t) => !mustFinish(t) && !told.has(`${b.folder}#${t.id}`))) {
      told.add(`${b.folder}#${r.id}`);
      b.tasks.pause(r.id, FOR_AN_UPDATE);
    }
    return working.length > 0 || roomBusy(b, { roomsHold: roomsHold() });
  };
  const answering = (): boolean => o.chatting() || (o.taken?.().length ?? 0) > 0;
  const busyHere = (): boolean => o.all().map(busyIn).some(Boolean) || answering();
  const leave = (): void => {
    if (gone) return;
    gone = true;
    const starts = o.starts;
    if (starts !== undefined) for (const b of o.all()) handOn(b, starts);
    o.stop();
  };
  /** Hand resumable work on, but finish answers here: cutting a chat request loses its caller. */
  const cut = async (): Promise<void> => {
    if (gone) return;
    // A refused checkpoint must not reject the timer callback or skip the daemon's ordered shutdown.
    const settled = await Promise.allSettled(o.all().flatMap((b) => workersOn(b).filter((r) => !mustFinish(r)).map(async (r) => { await b.tasks.leaveForUpdate?.(r.id); })));
    for (const result of settled) if (result.status === 'rejected') log(`could not leave work for update: ${toError(result.reason).message}`);
    if (answering() || o.all().some((b) => workersOn(b).some(mustFinish))) return;
    leave();
  };
  const look = (): void => {
    if (gone) return;
    // Every repo is asked on every look, so a task that started since is asked too.
    if (busyHere()) {
      setTimeout(look, o.everyMs ?? LOOK_EVERY_MS);
      return;
    }
    leave();
  };
  /** What a script's update says instead of being asked: '' where no card a restart loses is up, or one was asked already. */
  const heldFor = (r?: { readonly ifNoCard?: boolean }): string => {
    const up = r?.ifNoCard === true && !asked ? o.all().flatMap((b) => b.asker.pending().filter(lostIn(b)).map((q) => q.text.split('\n')[0] ?? '')) : [];
    return up.length === 0 ? '' : `${HELD_FOR_CARD}: "${up[0] ?? ''}"${up.length > 1 ? ` and ${String(up.length - 1)} more` : ''}`;
  };
  return {
    request: (r) => {
      const held = heldFor(r);
      if (held !== '') return Promise.resolve(held);
      if (!asked) {
        asked = true;
        // **No new start while it waits** (S107): every task begun since was asked to pause in turn, so a steady
        // stream of them kept the safe point from ever coming. A start asked for now waits for the next daemon.
        o.starts?.hold(() => `a restart for an update is due — ${waitsOn().replace(/^$/u, 'every agent is between turns')}`);
        if (o.rolling?.() !== false) setTimeout(() => { void cut(); }, o.deadlineMs ?? DEADLINE_MS).unref();
        look();
      }
      const on = waitsOn();
      return Promise.resolve(on === '' ? UPDATE_SAID : `${UPDATE_SAID} — ${on} · ${waitEnds(o)}`);
    },
    survey: () => ({ busy: busyHere(), named: named() }),
  };
};
