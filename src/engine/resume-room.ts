// A room picked up where it was (scale step 6b, design §4.6 "a restart resumes clients without a full refetch"): a
// socket that comes back — the daemon restarted, or this connection let go for reading too slowly (design §4.3) — asks
// for what it missed instead of reading the room afresh. What it missed is the conversation after the newest kept
// event it heard, by the store's own seq, the rows written since that event's time on the daemon's clock, and the
// cards up now. The first two
// go in as the events they are; the board's rows as `task.row`, as a live client hears them. Anything a resume cannot
// cover — no event heard yet, a gap past the daemon's limit, a store that never gave that seq, a call that did not
// answer — is the full read it always was (`reconnect.ts refresh`).
import { LIVE_EVENTS, type Stamped } from '../core/events.js';
import { readStamped } from '../core/read-stamped.js';
import { boardSince, statusResult, transcriptSince, type BoardRow, type StatusResult } from '../core/rpc.js';
import { endings, questionOf } from './attach.js';
import type { Holder } from './reconnect.js';
import type { Session } from './session.js';
import { handsAsked } from '../ui/tree-board.js';
import { leftAfterAll } from '../ui/waiting.js';

/** How far before the newest event heard the rows are read from: a row written in the same moment as its event, or
 *  just before it, is read again rather than missed — a row read twice is drawn the same. */
const ROWS_BEFORE_MS = 5_000;

/** The newest kept event this client has heard: its seq and the daemon's time on it. Zero until one is heard. `owed`:
 *  the room is to be read whole, and is not yet: what is heard meanwhile moves the marks past the gap that read fills,
 *  so a socket lost under it is followed by that read, never by a resume from them. */
export type Marks = { seq: number; at: number; owed?: boolean };

/** Each kept event moves the marks on; a live one (never stored, its seq a fraction or the counter's next) does not. */
export const marked = (m: Marks, events: readonly Stamped[]): void => {
  for (const e of events) {
    if (LIVE_EVENTS.has(e.type) || !Number.isInteger(e.seq)) continue;
    m.seq = Math.max(m.seq, e.seq);
    m.at = Math.max(m.at, e.at);
  }
};

/** Not resumed: the room read whole is owed. */
export const owed = (m: Marks): false => {
  m.owed = true;
  return false;
};

/** The room read whole: nothing is owed, and its events move the marks on. */
export const readWhole = (m: Marks, events: readonly Stamped[]): void => {
  m.owed = false;
  marked(m, events);
};

/** What was missed, read: the conversation's events and the board's rows since — or null where a resume cannot cover
 *  it. */
type Missed = { readonly events: readonly Stamped[]; readonly rows: readonly BoardRow[]; readonly ids: ReadonlySet<string>; readonly status: StatusResult };
const readMissed = async (holder: Holder, folder: string, m: Marks): Promise<Missed | null> => {
  const attached = await holder.call('repo.attach', { cwd: folder });
  if (!attached.ok) return null;
  const [said, rowsSince, up] = await Promise.all([holder.call('transcript.since', { seq: m.seq }), holder.call('board.since', { at: Math.max(0, m.at - ROWS_BEFORE_MS) }), holder.call('status')]);
  const events = transcriptSince.safeParse(said.ok ? said.value : null);
  const board = boardSince.safeParse(rowsSince.ok ? rowsSince.value : null);
  const status = statusResult.safeParse(up.ok ? up.value : null);
  if (!events.success || !board.success || !status.success || events.data.more) return null;
  return { events: events.data.events.flatMap((e) => readStamped(e)), rows: board.data.rows, ids: new Set(board.data.ids), status: status.data };
};

/** Read what was missed and fold it in: true where the room is the daemon's again, false where it must be read whole. */
export const resumeRoom = async (holder: Holder, s: Session, m: Marks): Promise<boolean> => {
  if (m.seq === 0 || m.owed === true) return owed(m);
  const folder = s.state().attached.folder;
  const missed = await readMissed(holder, folder, m);
  if (missed === null) return owed(m);
  const drawn = missed.events.filter((e) => e.repo === undefined || e.repo === folder);
  for (const e of drawn) s.event(e, { replayed: true });
  marked(m, missed.events);
  // A turn whose daemon went under it: nothing read says its end, and nothing will.
  for (const e of endings(s.state().screen.open, missed.status, { seq: m.seq, at: m.at, repo: folder })) s.event(e, { replayed: true });
  // The rows read stand before what the socket said meanwhile, which is newer.
  const at = Date.now();
  s.set({ tree: handsAsked(s.state().tree) });
  for (const row of missed.rows) s.event({ type: 'task.row', taskId: row.id, row, seq: m.seq, at });
  for (const id of Object.keys(s.state().tree.tasks)) if (!missed.ids.has(id)) s.event({ type: 'task.row', taskId: id, row: null, seq: m.seq, at });
  // What the socket said while this was read goes on now, after it and in its order, less what the read drew: heard
  // ahead of the read it put an answer above its question, and drawn from both it was there twice (2026-10-24).
  // An answer that ended under the read is in it as one packed row, so its pieces up to what was read are drawn too.
  const seqs = new Set(drawn.map((e) => e.seq));
  holder.release((e) => seqs.has(e.seq) || (e.type === 'turn.delta' && e.seq <= m.seq));
  // The cards up are the daemon's to say, as on a whole read (`switch.ts landed`): a restarted daemon's own, never the
  // ones the last one held — those went with it.
  s.setExtra((x) => ({ ...x, day: missed.status.day ?? null, queue: leftAfterAll(x.queue, missed.events) }));
  s.dispatch({ type: 'local.restore', questions: missed.status.pending.map((p) => questionOf(p)) });
  return true;
};
