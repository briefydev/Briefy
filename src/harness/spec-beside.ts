/**
 * **The worker starts on its line while the spec is written** (S205, the owner's choice, 2026-10-17): a task that took
 * a free slot waited 24 s on average — 57 s at worst — for three calls in a row before any worker started. The compile
 * now says when the line is sized and is work (`spec-expand.ts sized`); from there the worker starts on the line and
 * its floor, and the spec is handed to it when it is written, through the tell path every message takes
 * (`tell-card.ts tellRunning`). The compile still writes the row and emits `task.compiled`, so the reviewer, a resume
 * and the verifier read the spec as before; here the runner's own copy of the line follows it.
 *
 * Every outcome the compile has stays: a spec the developer's answer refuses pauses the worker it started, saying
 * which line and which answer; a `/kill` while the spec is written wins, and nothing is told; a line with nothing to do
 * runs as filed, with a note (`spec-expand.ts`). A report that comes before the spec reached its worker goes on to its
 * checks as it is (`owed`).
 */
import { err, tryCatch, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { Report } from '../workers/report.js';
import { pausedOutcome, type Leg } from './legs.js';
import { acceptanceOf, splitSpec, withSpec, type Spec } from './spec.js';
import type { Compiler } from './spec-expand.js';

type Compiled = Awaited<ReturnType<Compiler>>;
type Line = { readonly taskId: string; readonly line: string };

/** The one kept representation for every spec: row first, then the event its open readers receive.
 *  Resume, review and verification read the brief; lesson-prune and race read the same event metadata. */
type Kept = Line & { readonly spec: Spec; readonly ledger: { readonly asked: number; readonly assumed: number }; readonly handed?: readonly number[] };
type Keeper = { readonly store: Store; readonly bus: EventBus };

/** Every spec is kept at once: the row first, then the event its open readers receive. No worker is asked for one of
 *  its own (2026-12-08), so nothing is pending on a reply. A write that failed still hands the worker its brief, as
 *  the compile always has. */
export const compiledSpec = (d: Keeper, o: Kept): Compiled => {
  const brief = withSpec(o.line, o.spec);
  const counts = { size: o.spec.size, acceptance: acceptanceOf(o.spec).length, asked: o.ledger.asked, assumed: o.ledger.assumed };
  const lastAction = `spec compiled · ${counts.size} · ${String(counts.acceptance)} acceptance line${counts.acceptance === 1 ? '' : 's'}${counts.assumed === 0 ? '' : ` · ${String(counts.assumed)} assumed`}${counts.asked === 0 ? '' : ` · ${String(counts.asked)} answered`}`;
  d.store.updateTask(o.taskId, { brief, lastAction });
  d.bus.emit({ type: 'task.compiled', taskId: o.taskId, ...counts, lessons: [...(o.handed ?? [])], brief });
  return { brief, refused: '' };
};

export type BesideDeps = {
  /** The runner's queue of words for a task's next leg, which the spec joins once told. */
  readonly told: Map<string, string[]>;
  /** The tell path, as Briefy: the spec reaches a running worker as any message does. */
  readonly tell: (taskId: string, text: string) => void;
  /** Pauses the task's worker, saying why — where a spec the developer's answer refused lands mid-run. */
  readonly stop: (taskId: string, why: string) => void;
  readonly killed: (taskId: string) => boolean;
};

/** One task whose worker started before its spec: `full` is the brief once written, `read` that a worker was given
 *  its first input — from then on the spec is told rather than swapped in. `over` that its run has ended.
 *  `kept`: the spec was written into the row after the report now going on to its checks (`Beside.kept`). */
type Entry = { full: string | null; refused: string; read: boolean; text: string; landed: Promise<void>; over: boolean; kept?: true };

/** What a task's worker is told when its spec is written. */
export const SPEC_HANDOVER = "This task's spec is written: work to it and report against it.\n";
const handed = (brief: string): string => `${SPEC_HANDOVER}${splitSpec(brief).spec}`;
type ReplyLeg = Pick<Leg, 'output' | 'error'>;
const reported = (leg: ReplyLeg): boolean => leg.error === null && leg.output?.kind === 'report';

type Owed<P> = { readonly outcome: Result<Report, string> } | { readonly next: { readonly p: P; readonly input: string } };

export type Beside = {
  /** `whole`: the worker waits for its spec. A route that binds its worker to the request as captured (native Codex)
   *  refuses a spec written into the row mid-run as a changed request, so nothing starts beside it there. */
  readonly compile: (compile: Compiler, o: Omit<Parameters<Compiler>[0], 'sized'> & { readonly whole?: boolean }) => Promise<Compiled>;
  readonly on: <P extends Line>(p: P) => P;
  readonly stopped: (taskId: string) => string | null;
  readonly owed: <P extends Line>(p: P, leg: ReplyLeg) => Promise<Owed<P> | null>;
  /** Once: the report just read had this task's spec written into its row under it, and goes on to its checks. The
   *  brief moved under that report by the compile, which is no changed request (`tasks.ts onward`). */
  readonly kept: (taskId: string) => boolean;
  /** Whether this leg's report goes on past a spec that landed under it (`owed`), and no stop asked of it: the spec landed while the
   *  leg ran and its hand-over is the only word told. Read by the runner, which then asks that leg for no checkpoint. */
  readonly reasks: (taskId: string, leg: ReplyLeg) => boolean;
  readonly end: (taskId: string) => void;
};

export const createBeside = (d: BesideDeps): Beside => {
  const entries = new Map<string, Entry>();
  const ended = (id: string, e: Entry): boolean => e.over || d.killed(id);
  /** **A finished report is never sent back for when its spec came** (the owner, 2026-12-05): a report before the spec
   *  reached its worker goes on to its checks, and the spec, kept in the row, is
   *  what they and the review read. Its hand-over, never read, leaves the queue. Only a spec the developer's answer
   *  refused still pauses the task. */
  const owed = async <P extends Line>(p: P, leg: ReplyLeg): Promise<Owed<P> | null> => {
    const e = entries.get(p.taskId);
    if (e === undefined || ended(p.taskId, e) || !reported(leg)) return null;
    await e.landed;
    if (e.refused !== '') return { outcome: err(pausedOutcome(e.refused)) };
    const words = d.told.get(p.taskId);
    if (e.full === null || words?.includes(e.text) !== true) return null;
    d.told.set(p.taskId, words.filter((w) => w !== e.text));
    e.kept = true;
    return null;
  };

  const land = (taskId: string, e: Entry, c: Compiled): void => {
    // A kill while the spec was written wins: the compile hands back the raw line, which is never swapped in.
    if (entries.get(taskId) !== e || d.killed(taskId)) return;
    if (c.refused !== '') {
      e.refused = c.refused;
      d.stop(taskId, c.refused);
      return;
    }
    e.full = c.brief;
    e.text = handed(c.brief);
    if (e.read) d.tell(taskId, e.text);
  };

  return {
    /** The compile, raced against its sizing: one that ends first is returned as it is; one sized first hands back the
     *  line and its floor to start on, and goes on beside the worker. */
    compile: async (compile, { whole, ...o }) => {
      const { taskId } = o;
      let early: (brief: string) => void = () => undefined;
      const sized = new Promise<string>((resolve) => (early = resolve));
      const e: Entry = { full: null, refused: '', read: false, text: '', landed: Promise.resolve(), over: false };
      // The compile outlives the run's first leg: a run that ended for any reason — a worker that failed fast, the
      // watch, the cap — stops it as a kill does, so no spec, `task.compiled` or card follows a task already over.
      const pending = tryCatch(() => compile({ ...o, stopped: () => o.stopped?.() ?? (e.over ? 'its run ended' : undefined), sized: (brief) => { early(brief); } }))
        .then((r): Compiled => r.ok ? r.value : { brief: o.line, refused: `the spec could not be written: ${r.error.message}` });
      const first = whole === true ? { c: await pending } : await Promise.race([pending.then((c) => ({ c })), sized.then((brief) => ({ brief }))]);
      if ('c' in first) return first.c;
      e.landed = pending.then((c) => { land(taskId, e, c); });
      entries.set(taskId, e);
      return { brief: first.brief, refused: '' };
    },
    /** The task's progress on the spec, once written; read at a worker's first input and after every leg. */
    on: <P extends Line>(p: P): P => {
      const e = entries.get(p.taskId);
      if (e === undefined) return p;
      e.read = true;
      return e.full === null ? p : { ...p, line: e.full };
    },
    /** Why a task whose spec was refused before its worker's first input stops there; null for any other. */
    stopped: (taskId: string): string | null => {
      const refused = entries.get(taskId)?.refused ?? '';
      return refused === '' ? null : pausedOutcome(refused);
    },
    /** A report that came before the spec reached its worker: it goes on to its checks, or the task
     *  pauses on a refused spec. Never a send-back for timing. */
    owed,
    // **The spec's hand-over is no stop** (2026-11-16, `no-change.test.ts`). Told while the leg ran, it sat in the
    // runner's queue, which reads any told word as a stop, so a leg that had already reported was asked for a checkpoint
    // instead of going on with its report — whenever the report was read a little later than the spec landed (the
    // commits read at the reporting boundary, `workers/committed.ts`, made that the usual order). Either order now takes
    // the report (`owed`).
    reasks: (taskId, leg) => {
      const e = entries.get(taskId);
      const words = d.told.get(taskId) ?? [];
      return e !== undefined && e.full !== null && reported(leg) && words.length === 1 && words[0] === e.text;
    },
    kept: (taskId: string): boolean => {
      const e = entries.get(taskId);
      if (e?.kept !== true) return false;
      delete e.kept;
      return true;
    },
    end: (taskId: string): void => {
      const e = entries.get(taskId);
      if (e !== undefined) e.over = true;
      entries.delete(taskId);
    },
  };
};
