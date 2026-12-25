// The agents' calls: an agent opened on a CLI, the CLIs one opens on, a sign-in it waited on, what a switch offers and the
// switch itself, which is gated as an opening is, so that no agent is moved onto a CLI with no login to run on; and the user's
// name for a task and the branch it lands on.
import { cliFace } from '../providers/index.js';
import { roomAdapterOf } from '../workers/adapter.js';
import { err, ok, type Result } from '../core/result.js';
import { bringParams, intoParams, renameParams, roomParams, sessionParams, switchAsk, taskParams, type RoomPick } from '../core/rpc.js';
import { taskIn } from '../memory/store.js';
import { sessionFile, sessionRead } from '../workers/room-session.js';
import type { Booted } from './booted.js';
import type { RoomWay } from './room-login.js';
import { renameSaid } from './rename.js';
import { landOn } from './lands-on.js';
import { asPersonFor, byPhone, type Heard } from '../memory/work-origin.js';
import { callCut } from '../core/cut-off.js'; import { taking, type Asked, type Handler } from './taking.js';

/** A CLI's login waited on, as a client that can run it is answered: the way, the CLI's id and its name. */
const waitsOf = (way: RoomWay, cli: string): RoomWay & { readonly id: string; readonly name: string } => ({ ...way, id: roomAdapterOf(cli) ?? cli, name: cliFace(roomAdapterOf(cli) ?? cli).name });

/** The mark of the user who is there; a phone's call has its own. */
const personAt = async (who: Asked | undefined, terminal: Parameters<Handler>[3]): Promise<ReturnType<typeof asPersonFor>> => (who === undefined ? undefined : asPersonFor(await who(), await terminal?.()));
/** A room opened as asked, or the login it waits on. */
const opens = (b: Pick<Booted, 'tasks'>) => async (p: RoomPick & { readonly cli: string }, who?: Asked, terminal?: Parameters<Handler>[3], signal?: AbortSignal): Promise<Result<unknown, string>> => {
  const asPerson = await personAt(who, terminal), gated = p.hands === true ? ((await b.tasks.roomGate?.(p.cli, p.key, asPerson)) ?? ok(null)) : ok(null);
  if (!gated.ok) return gated;
  if (gated.value !== null) return ok(waitsOf(gated.value, p.cli));
  // A call with nobody to ask who it is came by the relay.
  const opened = await b.tasks.room(p.cli, p, asPerson, { off: callCut(who, signal), byPhone: who === undefined ? byPhone : undefined });
  return opened.ok ? ok({ taskId: opened.value, signIn: await b.tasks.roomSignIn(p.cli, asPerson), mark: cliFace(roomAdapterOf(p.cli) ?? p.cli).mark }) : opened;
};

export const roomHandlers = (b: Pick<Booted, 'tasks' | 'store' | 'bus'> & Partial<Pick<Booted, 'repo'>>, /** Whose words a name, a branch or a switch is (`handlers.ts`). */ heardFrom: (who: Asked | undefined) => Promise<Heard>): readonly (readonly [string, Handler])[] => [
  // A room (rooms P1b, task row 4): your own CLI on its own terminal in a worktree of its own; answers its task id,
  // and what it says where its CLI will ask you to sign in (`roomOpened`) — or, nothing opened, the login it waits on.
  ['task.room', taking(roomParams, 'task.room needs {cli}', opens(b))],
  ['room.bring', taking(bringParams, 'room.bring needs {cli, chat}', opens(b))],
  // What the `+` form offers a room on here (2026-10-01), off the rooms' own checks: a CLI may be asked for its version.
  ['room.clis', async (_params, _signal, who, terminal) => ok((await b.tasks.roomClis?.(await personAt(who, terminal))) ?? [])],
  // You signed in for a room whose CLI showed its login screen (the bar's `ctrl+q l`): it opens again on that login.
  ['room.signed', taking(taskParams, 'room.signed needs {taskId}', (p) => b.tasks.roomSignedIn?.(p.taskId) ?? Promise.resolve(err('no agents here')))],
  // What `s` offers a task (row 50): a worker's adapters, or an agent's CLIs each with where it stands on a login (row 113).
  ['task.offers', taking(taskParams, 'task.offers needs {taskId}', async (p) => ok(await b.tasks.switchWays(p.taskId)))],
  // A switch (row 50), gated as an opening is (row 113): a key typed in the form is kept first; a client that can run a
  // sign-in is answered the login the CLI waits on, signs in, and asks again; any other is told why, and nothing moves.
  ['task.switch', taking(switchAsk, 'task.switch needs {taskId, adapter}', async ({ taskId, hands, key, ...to }, who, _terminal, signal) => {
    const gated = hands === true || key !== undefined ? await b.tasks.switchGate(taskId, to.adapter, key) : ok(null);
    if (!gated.ok) return gated;
    return hands === true && gated.value !== null ? ok(waitsOf(gated.value, to.adapter)) : (await heardFrom(who))(taskId, () => b.tasks.switch(taskId, to, callCut(who, signal)));
  })],
  // An agent's conversation as its CLI keeps it (2026-12-02, `room-session.ts`): what a phone draws live in place of its
  // terminal. Read only, after the entries the phone already has; none where its CLI keeps no session file here.
  ['task.session', taking(sessionParams, 'task.session needs {taskId, after?}', async (p) => {
    const row = taskIn(b.store, p.taskId);
    const found = row === undefined ? null : await sessionFile(p.taskId, row.room);
    return found === null ? err(`#${p.taskId} keeps no conversation a phone can read`) : ok(await sessionRead(found, p.after));
  })],
  // Your name for a task (task row 66), from its own box (row 113): written and said in one call, or why not.
  ['task.rename', taking(renameParams, 'task.rename needs {taskId, name}', async (p, who) => renameSaid({ store: b.store, bus: b.bus, heard: await heardFrom(who) }, [p.taskId, p.name === '' ? `#${p.taskId}` : p.name]))],
  // The branch a task lands on (task row 123), from its own box: kept, said where its CLI reads it, or why not.
  ['task.into', taking(intoParams, 'task.into needs {taskId, branch}', async (p, who) => landOn({ store: b.store, bus: b.bus, repo: b.repo ?? '', heard: await heardFrom(who) }, p.taskId, p.branch))],
];
