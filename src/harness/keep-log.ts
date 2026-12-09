// The daemon's transcript, recorded and kept small while it grows (2026-09-25). Every fact on the bus is written as
// it happens — what a client replays and what an eval reads are the same rows (R16) — and then two small steps keep
// the live table the size of the work in progress, not of history (`memory/store-events.ts`):
//
// - a task whose worker stopped has its stream sealed into its tape, the moment it stops;
// - an answer that ended has its words packed on the replayed stream, the moment it ends.
//
// Each step runs on its own turn of the loop, so nothing waits on it; a store an older Briefy left behind catches up at
// boot the same way, a page or a task at a time. A tape is made on the jobs thread (scale step 1: about 50 ms of the
// loop for #543's 26,468 events): the loop reads the rows and writes the tape. Nothing here decides what anything
// *means*: a task read is its tape and whatever came after, and a packed answer draws as its pieces did.
import { LIVE_EVENTS, type EventBus, type Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { toError } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { tapeOff } from './jobs.js';

/** A task whose worker stopped. A resume writes on, and the next stop seals again into the same tape. */
const ENDS: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.merged', 'task.dismissed']);
/** The four, as a type: reading the event, never saying it (`grading.test.ts` holds who may). */
type Ending = 'task.done' | 'task.failed' | 'task.merged' | 'task.dismissed';
const ended = (e: Stamped): e is Extract<Stamped, { type: Ending }> => ENDS.has(e.type);
/** Tasks in these states that still have live stream rows are an older Briefy's (or a crash's), sealed at boot. */
const FINISHED: readonly string[] = ['done', 'failed', 'merged'];

type Log = Pick<Store, 'appendEvent' | 'sealRead' | 'sealWrite' | 'sealable' | 'packWords' | 'close'>;

/** Records the bus into the store and keeps it. `drain` stops intake and finishes upkeep before `close` closes the
 *  store; immediate `close` still drops pending upkeep safely. With `persisted`, emitters already stored each event. */
export const recordLog = (store: Log, bus: Pick<EventBus, 'subscribe'>, o: { readonly persisted?: boolean } = {}): { readonly drain: () => Promise<void>; readonly close: () => void } => {
  let closed = false;
  let accepting = true;
  const queue: string[] = [];
  let sealing = false;
  let packing = false;
  let again = false;
  let draining: Promise<void> | undefined;
  let drained: (() => void) | undefined;
  const idle = (): void => {
    if (!sealing && !packing) drained?.();
  };
  const said = (what: string, r: { readonly ok: boolean; readonly error?: Error }): void => {
    if (!r.ok && !closed) log(`transcript upkeep: ${what} — ${r.error?.message ?? 'failed'}; the rows stay as they were`);
  };
  /** The task's rows read, its tape made on the jobs thread, and kept with the rows moved — unless the tape was sealed
   *  again meanwhile, when the rows stay for the next seal (`store-events.ts sealWrite`). */
  const sealOne = async (id: string): Promise<void> => {
    const read = store.sealRead(id);
    if (!read.ok || read.value === null) {
      said(`sealing #${id}`, read);
      return;
    }
    const made = await tapeOff({ taskId: id, had: read.value.had, moving: read.value.moving });
    if (closed) return;
    said(`sealing #${id}`, made.ok ? store.sealWrite(read.value, made.value) : { ok: false, error: new Error(made.error) });
  };
  const sealNext = (): void => {
    const id = queue.shift();
    if (id === undefined || closed) {
      sealing = false;
      idle();
      return;
    }
    void sealOne(id).catch((cause: unknown) => { said(`sealing #${id}`, { ok: false, error: toError(cause) }); }).finally(() => setImmediate(sealNext));
  };
  const seal = (id: string): void => {
    if (!queue.includes(id)) queue.push(id);
    if (sealing) return;
    sealing = true;
    setImmediate(sealNext);
  };
  const packNext = (): void => {
    if (closed) {
      packing = false;
      idle();
      return;
    }
    const r = store.packWords();
    said('packing finished answers', r);
    if ((r.ok && r.value.more) || again) {
      again = false;
      setImmediate(packNext);
      return;
    }
    packing = false;
    idle();
  };
  const pack = (): void => {
    if (packing) {
      again = true;
      return;
    }
    packing = true;
    setImmediate(packNext);
  };
  const unsubscribe = bus.subscribe((e) => {
    // A worker's screen bytes are a picture, not a fact: the hooks say what happened, the grid is asked for live. The
    // front's status words are gone with the turn they described.
    if (!accepting || closed || !Number.isInteger(e.seq) || LIVE_EVENTS.has(e.type)) return;
    if (o.persisted !== true) void store.appendEvent(e);
    if (e.type === 'turn.done' || e.type === 'turn.error') pack();
    else if (ended(e)) seal(e.taskId);
  });
  const stop = (): void => { if (!accepting) return; accepting = false; unsubscribe(); };
  pack();
  const old = store.sealable(FINISHED);
  said('finding finished work to seal', old);
  for (const id of old.ok ? old.value : []) seal(id);
  return {
    drain: () => {
      stop();
      return draining ??= new Promise<void>((resolve) => { drained = resolve; idle(); });
    },
    close: () => {
      if (closed) return;
      stop();
      closed = true;
      store.close();
    },
  };
};
