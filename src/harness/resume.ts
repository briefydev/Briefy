// A client that was away picks up where it was (scale step 6b, design §4.6 "resume since N"): the conversation after
// the newest event it holds, by the store's own seq — never the relay's clock — and the rows written since its time.
// What a client cannot be caught up on it is told to read afresh, as every client did before: more events than it
// asked for, a seq this store never gave (another store, or one rebuilt), a conversation begun again since, or words
// packed into a row it already holds.
import { boardSinceParams, REPLAYED_EVENTS, transcriptSinceParams } from '../core/rpc.js';
import { err, mapErr, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { boardRowOf, hands } from './board-list.js';
import { sinceStart } from './chat-start.js';
import { taking, type Handler } from './taking.js';

/** How far back of a seq the row it stands in is looked for: the read stays this small however long the log. */
const PACKED_LOOK = 1_000;

/** **Whether words said after `after` may stand in a row at or before it** (2026-11-24): an answer's words are packed
 *  into its first row, which keeps its seq, so a client dropped mid-answer was told its end and never the rest of it.
 *  They may where a row past `after` is gone and what stands last up to it is words — its own row or, as packing joins
 *  across what is not replayed, an earlier one — or is not found that near. The store's own rows say it, so a daemon
 *  started since, or an older client, is answered the same. */
const packedBehind = (store: Pick<Store, 'recent' | 'goneSeq'>, after: number): Result<boolean, Error> => {
  if (store.goneSeq() <= after) return ok(false);
  const at = store.recent(REPLAYED_EVENTS, 1, undefined, { seq: after - PACKED_LOOK, before: after + 1 });
  return at.ok ? ok((at.value[0]?.type ?? 'turn.delta') === 'turn.delta') : at;
};

/** The conversation's events after `seq`, oldest first, from where it starts (`transcript.tail`'s): `more` where a
 *  resume cannot cover the gap. A live event's seq is a fraction past a kept one (scale step 1): after it is after its
 *  whole number. */
const transcriptSince = (store: Pick<Store, 'recent' | 'lastSeq' | 'goneSeq'>, folder: string): Handler =>
  taking(transcriptSinceParams, 'transcript.since needs {seq, limit?}', ({ seq, limit }) => {
    const after = Math.floor(seq);
    const start = sinceStart(store, folder).at(-1) ?? {};
    // Begun again since (a `/clear`, the folder left, another chat gone back to): what the client holds is from before it.
    if (after > store.lastSeq() || (start.seq ?? 0) > after + 1) return ok({ events: [], more: true });
    const behind = packedBehind(store, after);
    if (!behind.ok) return mapErr(behind, (e) => e.message);
    if (behind.value) return ok({ events: [], more: true });
    const read = store.recent(REPLAYED_EVENTS, limit + 1, undefined, { ...start, seq: after + 1, order: 'oldest' });
    return read.ok ? ok({ events: read.value.slice(0, limit), more: read.value.length > limit }) : err(read.error.message);
  });

/** This repo's rows written after `at`, as the board answers them, and every id it holds now: a row gone since is one
 *  the client holds and the ids do not name. */
const boardSince = (store: Pick<Store, 'tasksIn'>, repo: string): Handler =>
  taking(boardSinceParams, 'board.since needs {at}', ({ at }) => {
    const all = store.tasksIn(repo);
    if (!all.ok) return err(all.error.message);
    return ok({ rows: all.value.rows.filter((r) => r.updatedAt > at || hands.has(r.id)).map((r) => ({ ...boardRowOf(r, undefined), report: null })), ids: all.value.rows.map((r) => r.id) });
  });

/** The resumes, registered with the board's handlers (`handlers.ts`). */
export const resumeHandlers = (store: Pick<Store, 'recent' | 'lastSeq' | 'goneSeq' | 'tasksIn'>, o: { readonly folder: string; readonly repo: string }): readonly (readonly [string, Handler])[] => [
  ['transcript.since', transcriptSince(store, o.folder)],
  ['board.since', boardSince(store, o.repo)],
];
