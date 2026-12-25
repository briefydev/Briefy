// "While you were away" (rooms P2, task row 6; the reference's re-entry card): come back to a room after a while and
// three lines say what you asked it last, what changed while you were gone, and what it waits on now — above the
// composer, never over the vendor's screen, and gone at your first key. Only one programmer in ten resumes editing
// within a minute of an interruption, and a record of what happened is what helps them back (the reference's A35).
import { err, ok, type Result } from '../core/result.js';
import type { RoomDoor } from '../workers/adapter.js';
import { lineOf } from './landing.js';
import { fromTheCli, type Room, type Turn, type TurnLedger } from './room-ledger.js';
import { sizeBetween } from './room-turns.js';

/** Away this long, a room says what happened when you come back to it. */
export const AWAY_MS = 60_000;
const LINE_CHARS = 80;
const MS_PER_MIN = 60_000;

const minutes = (ms: number): string => `${String(Math.max(1, Math.round(ms / MS_PER_MIN)))} min`;

/** Every snapshot the ledger holds, with when it was taken: each turn's `before`, and its `after` once it ended. */
const snapshots = (turns: readonly Turn[]): readonly { readonly at: number; readonly sha: string }[] =>
  turns.flatMap((t) => [{ at: t.at, sha: t.before }, ...(t.after === null || t.endedAt === null ? [] : [{ at: t.endedAt, sha: t.after }])]);

/** The turns that ended since you left, by number. */
const endedWords = (ended: readonly Turn[]): string => {
  const first = ended[0]?.n ?? 0;
  const last = ended.at(-1)?.n ?? 0;
  return first === last ? `turn ${String(last)}` : `turns ${String(first)}–${String(last)}`;
};

/** What changed while you were away: the turns that ended since you left, and the checkout from the last snapshot
 *  before you left to the newest — so a file a background task wrote between two turns counts too. */
const changedSince = async (room: Room, turns: readonly Turn[], since: number): Promise<string> => {
  const last = turns.at(-1);
  if (last === undefined) return 'no turn yet';
  if (last.after === null) return `turn ${String(last.n)} still at work`;
  const ended = turns.filter((t) => (t.endedAt ?? 0) >= since);
  if (ended.length === 0) return 'no new turn';
  const shots = snapshots(turns);
  const from = [...shots].reverse().find((s) => s.at < since) ?? shots[0];
  const to = shots.at(-1);
  const size = from === undefined || to === undefined ? 'changed nothing' : await sizeBetween(room.repo, from.sha, to.sha);
  return `${endedWords(ended)} ended — ${size}`;
};

/** The three lines: what you asked last — never a note the CLI wrote to itself — what changed since `since`, and the
 *  room's reading now. */
export const awayLines = async (o: { readonly ledger: TurnLedger; readonly room: Room; readonly since: number; readonly now: number; readonly reading: string }): Promise<readonly string[]> => {
  const turns = await o.ledger.turns();
  const yours = [...turns].reverse().find((t) => !fromTheCli(t.asked));
  return [
    `you asked: ${yours === undefined ? 'nothing yet' : lineOf(yours.asked, LINE_CHARS)}`,
    `away ${minutes(o.now - o.since)}: ${await changedSince(o.room, turns, o.since)}`,
    `now: ${o.reading === '' ? 'unknown' : o.reading}`,
  ];
};

/** The brief Briefy writes when you tell a room nothing (`/tell <room>`, the baton): carry on with what you asked it
 *  last, and make the repo's checks pass where they fail — '' where there is neither to say. */
export const briefOf = (turns: readonly Turn[], failing: string): string => {
  const yours = [...turns].reverse().find((t) => !fromTheCli(t.asked));
  const checks = failing === '' ? '' : `The repo's checks fail (${failing}) — make them pass.`;
  if (yours === undefined) return checks === '' ? '' : `${checks} Stop when they do.`;
  return [`Carry on with what I asked: ${yours.asked.trim()}`, checks, 'Stop when it is done.'].filter((part) => part !== '').join('\n\n');
};

/** You came back to a room (`^A a`): when you last came or left is kept on it, and after `AWAY_MS` away, what happened
 *  meanwhile is said to the client that came back (`room.away`). Moved from `rooms.ts`, held to three hundred lines. */
export const cameBack = (h: { seenAt: number; readonly ledger: TurnLedger | null; readonly lease: { readonly worktree: Room } | null }, o: { readonly reading: string; readonly said: (lines: readonly string[]) => void }): void => {
  const since = h.seenAt;
  h.seenAt = Date.now();
  if (since === 0 || h.seenAt - since < AWAY_MS || h.ledger === null || h.lease === null) return;
  void awayLines({ ledger: h.ledger, room: h.lease.worktree, since, now: h.seenAt, reading: o.reading }).then(o.said);
};

/** What `/tell` answers: the words — or, with none, Briefy's brief — as the room's next prompt, and where its CLI takes
 *  them, as its door says (`RoomDoor` `toldOnResume`): on its own session; on a new one where the room never learns
 *  which is its own; or refused where the CLI reads no prompt on a session taken up again — it would open again and
 *  drop them unread. */
export const toldSaid = (taskId: string, door: Pick<RoomDoor, 'toldOnResume'>, words: string): Result<string, string> => {
  if (door.toldOnResume === 'dropped') return err(`#${taskId}'s CLI reads no words when it opens again — ^A a takes you in: type them there`);
  const where = door.toldOnResume === 'new session' ? 'on a new conversation: the agent never learns which is its own' : 'on its session';
  return ok(words === '' ? `#${taskId} takes Briefy's brief — your last ask, carried on — as its next prompt` : `#${taskId} takes your words as its next prompt — its CLI opens again ${where}`);
};

/** `/tell <room> [words]`: refused while its agent works or asks you — one driver at a time — and not while it is to start again; then as `toldSaid` says,
 *  and on its word `told` takes them up. Here from `rooms.ts`, at its cap (task row 113). */
export const tellRoom = <H extends { readonly state: string; readonly moves?: boolean; readonly door: Pick<RoomDoor, 'toldOnResume'> }>(h: H | undefined, taskId: string, words: string, told: (h: H) => void): Result<string, string> => {
  if (h === undefined) return err(`#${taskId} is not an agent here`);
  if (h.moves !== true && (h.state === 'working' || h.state === 'needs you')) return err(`#${taskId} is ${h.state} — one driver at a time: /tell it once its turn has ended`);
  const said = toldSaid(taskId, h.door, words.trim());
  if (said.ok) told(h);
  return said;
};
