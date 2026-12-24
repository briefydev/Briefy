// The pool's half of a park (P15): which workers are waiting on a person, which of them gave their process back,
// and the one way each comes back. Kept beside the pool rather than in it because the pool is at its line cap (R6)
// and this is a responsibility of its own — the pool decides who holds a checkout, this decides when a worker
// holding one may stop costing a process.
//
// **The order a resume keeps.** The process that wrote the session exits first (`Worker.park` resolves only once
// it has), every wait the park was taken over settles next, and only then is the session reopened — on the same
// worker id, so the same private home and the same transcript. `resume` hands the park out once; a second call is
// refused rather than opening the session twice.
//
// **An answer lives for the leg that makes the call again, and no longer** (R20 pass 8, filed). A saved decision
// exists to answer the call the resumed session re-issues, so the one a second park finds unused is carried into the
// next resume — rebuilt from that park's own waits alone, a call already answered raised a second card — and the one
// a finished leg never used is dropped (`Resumed.over`): a refusal the worker was told about, kept for the rest of its
// session, refused the same call an hour later with no card and an old reason.
//
// **A card nobody answered is kept, not told** (S57). A park whose card ran out its clock was resumed into "nobody
// answered the card", and the question was gone with it. Such a park is put on the shelf instead (`shelve`) and its
// task pauses; the `/resume` that claims the same checkout takes it back off (`again`), raises the same cards again,
// and the session reopens on the answers they get — the same order a resume keeps, one park later.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { AdapterId, Decision, SpawnOptions } from './adapter.js';
import type { Leased } from './pool.js';
import { answered, callKey, createWaits, unanswered, type Wait, type Waits } from './waits.js';

/** A reopened session: its lease, the words it reads first, and `over` — the leg it was reopened for has ended, so
 *  any answer it did not use goes. */
type Resumed = { readonly lease: Leased; readonly said: string; readonly over: () => void };

/** A worker parked on a long wait: `answered` settles once its process is gone and every card it was waiting on
 *  has its answer; `resume` then opens that same session in the same checkout, once, with the words it reads first. */
export type Parked = {
  readonly answered: Promise<void>;
  readonly resume: () => Promise<Result<Resumed, string>>;
  /** Once answered: true where a card of it went unanswered, and the park is on the shelf for the task's `/resume`
   *  (`Holds.again`) rather than resumed now; false, and nothing changed, for any other park. */
  readonly shelve: () => Promise<boolean>;
};

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;

/** Runs one call of a tool Briefy answers itself, marked open from its start to its end: a park would end the call, and
 *  a card it waits on with it. */
type Calling = { readonly calling: <T>(work: () => Promise<T>) => Promise<T> };

/** `unused`: the answers a resume before this park saved and the worker had not spent when it parked again. */
type Hold = { readonly lease: Leased; readonly waits: readonly Wait[]; readonly unused: ReadonlyMap<string, Decision>; readonly session: Promise<Result<string, string>> };

/** A park on the shelf: its hold, the session it wrote, the channel its cards are raised through, and which of them
 *  nobody answered. */
type Shelved = { readonly hold: Hold; readonly session: string; readonly ask: Channels; readonly again: readonly Wait[] };

type Options = {
  readonly afterMs: number;
  readonly bus: EventBus;
  /** The leases on a task right now: only one of those can be parked. */
  readonly active: () => Iterable<Leased>;
  /** Anything else the pool keeps about a worker that has given its process back (its sub-agents' units). */
  readonly parkedOut: (workerId: string) => void;
  /** The repo may rest now: a parked worker keeps no spare warm. */
  readonly settle: () => void;
  /** Work of this worker's that a park would kill: sub-agents still running (R20 review). A park waits for them. */
  readonly busy: (workerId: string) => boolean;
  /** Reopen this lease's session on its own worker id, with the decisions its answered calls are spent from; null
   *  where the pool can no longer spawn (it closed, or the adapter is gone). */
  readonly reopen: (l: Leased, session: string, decided: ReadonlyMap<string, Decision>) => Leased | null;
};

export type Holds = {
  /** The two channels a new worker waits on a person through, every wait held; after a resume, a call it makes
   *  again is answered from the decision it was resumed with — spent the first time, never a second card. */
  readonly channels: (workerId: string, o: { readonly ask: Channels; readonly decided?: ReadonlyMap<string, Decision> | undefined }) => Channels & Calling;
  readonly parked: (l: Leased) => Parked | null;
  readonly held: (workerId: string) => boolean;
  readonly waitOn: <T>(l: Leased, answers: Promise<T>) => Promise<T>;
  /** The worker is gone for good; `why` is what a resume still waiting on its answer is told. */
  readonly forget: (workerId: string, why?: string) => void;
  /** A claim of the checkout a task kept: the park it left on the shelf there, on this adapter, taken off it once and
   *  held again on the lease `claim` makes of it, with the cards nobody answered raised anew — else `fresh`'s worker. */
  readonly again: (at: { readonly taskId: string; readonly path: string; readonly adapter: AdapterId }, make: { readonly claim: (l: Leased) => Leased; readonly fresh: () => Promise<Leased> }) => Promise<Leased>;
};

const RESUMED = 'this parked session has already been resumed';
const GONE = 'the pool closed before the answer came';
const LET_GO = 'this parked session was let go before its answer came';

export const createHolds = (o: Options): Holds => {
  const waitsOf = new Map<string, Waits>();
  /** The answers a resumed worker has still to spend, by worker id. */
  const unspent = new Map<string, Map<string, Decision>>();
  const onHold = new Map<string, Hold>();
  /** A park forgotten before its resume, and what that resume is told — "already resumed" was never true of it. */
  const letGo = new WeakMap<Hold, string>();
  /** A park put off because the worker was not free to go, asked again after another wait of the same length. */
  const later = new Map<string, NodeJS.Timeout>();
  /** Each worker's own channels, under the held ones: what a shelved card is raised through again. */
  const asks = new Map<string, Channels>();
  /** Parks kept for their task's `/resume`, by task id: a task has one checkout, so one park. */
  const shelf = new Map<string, Shelved>();
  /** How many calls of Briefy's own tools each worker has open. */
  const calls = new Map<string, number>();

  /** Not now, but not never: the wait is still open, so it is asked again once another `afterMs` has passed. */
  const again = (workerId: string): void => {
    const timer = setTimeout(() => {
      later.delete(workerId);
      if ((waitsOf.get(workerId)?.open().length ?? 0) > 0) long(workerId);
    }, o.afterMs);
    timer.unref();
    later.set(workerId, timer);
  };

  /** Never over work a park would kill, nor under a terminal someone opened on this session: the terminal would write
   *  the session file beside the resumed worker, and a sub-agent mid-run, or a call of Briefy's own tool, would be cut
   *  off (R20 review, B1, M2). A terminal whose program has exited writes nothing — its picture is kept to look at, not a
   *  reason to wait (filed by P15: it held the park until someone detached it). */
  const tied = (l: Leased): boolean => l.worker.screen?.live() === true || o.busy(l.worker.id) || (calls.get(l.worker.id) ?? 0) > 0;

  function long(workerId: string): void {
    const l = [...o.active()].find((held) => held.worker.id === workerId);
    if (l?.worker.park === undefined || l.taskId === null || onHold.has(workerId) || later.has(workerId)) return;
    if (tied(l)) {
      again(workerId);
      return;
    }
    const { taskId } = l;
    const waits = waitsOf.get(workerId)?.open() ?? [];
    // The adapter cuts the waiting calls before its first await, so from this line no answer reaches that process.
    const session = l.worker.park().then((s) => {
      // Announced only while this park is still the one held: a task killed or rotated during the exit has an
      // outcome of its own, and a parked row written over it is a row that lags its event (R20 review, M3).
      if (onHold.get(workerId) !== hold) return s;
      if (!s.ok) {
        onHold.delete(workerId);
        return s;
      }
      o.parkedOut(workerId);
      o.bus.emit({ type: 'worker.parked', taskId, workerId });
      o.settle();
      return s;
    });
    const hold: Hold = { lease: l, waits, unused: new Map(unspent.get(workerId)), session };
    onHold.set(workerId, hold);
  }

  const resume = async (hold: Hold): Promise<Result<Resumed, string>> => {
    const id = hold.lease.worker.id;
    if (onHold.get(id) !== hold) return err(letGo.get(hold) ?? RESUMED);
    onHold.delete(id);
    const session = await hold.session;
    if (!session.ok) return err(session.error);
    const { said, decided } = await answered(hold.waits);
    waitsOf.get(id)?.stop();
    const next = o.reopen(hold.lease, session.value, new Map([...hold.unused, ...decided]));
    const spend = unspent.get(id);
    return next === null ? err(GONE) : ok({ lease: next, said, over: () => spend?.clear() });
  };

  /** Read once the park's answers are in. Asked between each await whether this is still the park held: a kill or a
   *  pool closing let it go, and that stands over the shelf. */
  const shelve = async (hold: Hold): Promise<boolean> => {
    const id = hold.lease.worker.id;
    const ask = asks.get(id);
    const { taskId } = hold.lease;
    if (onHold.get(id) !== hold || ask === undefined || taskId === null) return false;
    const session = await hold.session;
    const left = session.ok ? await unanswered(hold.waits) : [];
    if (!session.ok || left.length === 0 || onHold.get(id) !== hold) return false;
    onHold.delete(id);
    waitsOf.get(id)?.stop();
    shelf.set(taskId, { hold, session: session.value, ask, again: left });
    return true;
  };

  /** The same cards, raised again through the worker's own channel: a new card each, a new clock each. */
  const raised = (kept: Shelved, l: Leased): Leased => {
    const anew = (w: Wait): Wait => {
      if (!kept.again.includes(w)) return w;
      if (w.kind === 'permission') return { ...w, at: Date.now(), answer: kept.ask.onPermission(w.req) };
      return w.kind === 'question' ? { ...w, at: Date.now(), answer: kept.ask.onAsk(w.question, w.options) } : w;
    };
    const waits = kept.hold.waits.map(anew);
    onHold.set(l.worker.id, { lease: l, waits, unused: kept.hold.unused, session: Promise.resolve(ok(kept.session)) });
    return l;
  };

  return {
    channels: (workerId, { ask, decided }) => {
      const waits = createWaits({
        afterMs: o.afterMs,
        long: () => {
          long(workerId);
        },
      });
      waitsOf.set(workerId, waits);
      asks.set(workerId, ask);
      const spend = new Map(decided);
      unspent.set(workerId, spend);
      return {
        onPermission: (req, signal) => {
          const key = callKey(req);
          const spent = spend.get(key);
          spend.delete(key);
          return spent === undefined ? waits.permission(req, ask.onPermission(req, signal)) : Promise.resolve(spent);
        },
        onAsk: (question, options, signal, whose) => waits.question(question, options, ask.onAsk(question, options, signal, whose)),
        calling: async (work) => {
          calls.set(workerId, (calls.get(workerId) ?? 0) + 1);
          try {
            return await work();
          } finally {
            calls.set(workerId, (calls.get(workerId) ?? 1) - 1);
          }
        },
      };
    },
    parked: (l) => {
      const hold = onHold.get(l.worker.id);
      if (hold?.lease !== l) return null;
      const settled = hold.session.then(() => Promise.all(hold.waits.map((w) => w.answer)));
      return { answered: settled.then(() => undefined), resume: () => resume(hold), shelve: () => shelve(hold) };
    },
    held: (workerId) => onHold.has(workerId),
    waitOn: (l, answers) => waitsOf.get(l.worker.id)?.between(answers) ?? answers,
    forget: (workerId, why = LET_GO) => {
      clearTimeout(later.get(workerId));
      later.delete(workerId);
      const hold = onHold.get(workerId);
      if (hold !== undefined) letGo.set(hold, why);
      onHold.delete(workerId);
      unspent.delete(workerId);
      asks.delete(workerId);
      calls.delete(workerId);
      waitsOf.get(workerId)?.stop();
      waitsOf.delete(workerId);
    },
    again: (at, make) => {
      const kept = shelf.get(at.taskId);
      shelf.delete(at.taskId);
      return kept?.hold.lease.worktree.path === at.path && kept.hold.lease.adapter === at.adapter
        ? Promise.resolve(raised(kept, make.claim(kept.hold.lease)))
        : make.fresh();
    },
  };
};
