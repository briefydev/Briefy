// **A task line, written into its spec by Briefy's code alone.** The deterministic compiler in `core/intent.ts` gives
// the ack in a millisecond and is never wrong about mode; the floor (`spec.ts floorSpec`) holds the owner's own words,
// the repo's declared checks and the owner's corrections. No model is asked for clauses of its own: the worker reads the task in its own session, so a spec a model wrote would only redo what it already does.
//
// The spec writes acceptance *lines*, never the command that proves one (`spec.ts`, the owner's #74): a gate a model
// invents is judged by regex, and the repo's own checks are the gate.
import type { EventBus } from '../core/events.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { contentWords } from '../core/tokens.js';
import { taskIn, taskMemoryContext, type Store } from '../memory/store.js';
import { declaredChecks } from './checks.js';
import { workerCarried, workerFloor } from './spec-answered.js';
import type { Acceptance, Spec } from './spec.js';
import { carriedFor } from './learned.js';
import { dismissed } from '../memory/kinds.js'; import { keptHere, toldFor } from '../memory/store-repo.js';
import { createAhead } from './spec-ahead.js';
import { compiledSpec } from './spec-beside.js';
import { waiting } from './legs.js';
import { TERMINAL } from './landing.js';
import { SPEC_ROW, specPhased, type SpecPhase } from '../core/words.js';
import { saysAssumed } from './openings.js';

/** What the compile hands back: the brief a worker is started on, or in `refused` the one reason it must not be started,
 *  which the runner says on the row: the user's own answer cannot be squared with a line of the spec. `closed`: the compile ended the row itself, so the runner says nothing more of it. */
type Compiled = { readonly brief: string; readonly refused: string; readonly closed?: true };

/** The compiler as the runner holds it: one task line in, the same line with its spec appended out. The spec
 *  lives in the brief itself rather than in a column of its own — the brief is already a serialisation with a
 *  grammar every reader shares (`core/intent.ts`), it already travels to the worker, the reviewer and the
 *  verifier, and a task filed before this existed simply has no `Spec:` line. No schema moved (R28 is not owed). */
export type Compiler = (o: {
  readonly taskId: string;
  readonly line: string;
  readonly mode: Mode;
  readonly cwd: string;
  readonly base: string;
  /** Why the task was stopped while this compile was away on its awaits, or nothing: a stopped task gets no card and no
   *  spec. Absent where nothing can stop the task: an eval compiling a line on its own. */
  readonly stopped?: () => string | undefined;
}) => Promise<Compiled>;

export type CompilerDeps = {
  readonly store: Store;
  /** Where the compile says it is done: the row seeds the next client, the bus reaches the one that is open. */
  readonly bus: EventBus;
  readonly repo: string;
  readonly ownContext?: (id: string) => boolean;
};

/** What the owner already said, ranked against *this* line — never the whole of memory poured into every task. A
 *  worker's lessons were handed here too until 2026-12-13: the repo's AGENTS.md and the worker CLI's memory hold them. */
const recalled = (d: CompilerDeps, o: { readonly line: string; readonly mode: Mode; readonly taskId?: string; readonly goalId?: string }, carried: readonly Acceptance[] = []): { readonly feedback: readonly string[] } => {
  const words = contentWords(o.line);
  const context = taskMemoryContext(d.store, d.repo, o.taskId), id = o.taskId ?? o.goalId, told = id === undefined ? keptHere(d.store, d.repo) : toldFor(d, id);
  const hits = told.recall(words.join(' '), RECALL, d.repo, { goalId: context.goalId ?? null });
  if (!hits.ok) throw hits.error;
  const found = hits.value;
  // Standing corrections are found by the mode they were filed under (`carriedFor`), ahead of what the wording recalls.
  // Only the user's own words are acceptance: a worker's note is not, and neither is the reason of a dismissal.
  const theirs = (m: { readonly provenance: string; readonly source: string }): boolean => m.provenance === 'user' && !dismissed(m);
  const kept = told.byKind('feedback', d.repo, context.goalId ?? null);
  if (!kept.ok) throw kept.error;
  const corrections = kept.value.filter(theirs);
  // A carried correction is still theirs even when the new task's wording no longer recalls it.
  const inherited = carried.length === 0 ? [] : corrections.filter((m) => carried.some((a) => a.shall === m.text)).map((m) => m.text);
  return { feedback: [...new Set([...carriedFor(corrections, o), ...found.filter((m) => m.kind === 'feedback' && theirs(m)).map((m) => m.text), ...inherited])] };
};

const RECALL = 8;

/** A row a stop has already closed: a card a draft would raise for it stands for the whole of `WORKER.askTimeoutMs`. */
const closed = (store: Store, taskId: string): boolean => {
  const rows = store.tasks();
  return rows.ok && rows.value.some((r) => r.id === taskId && TERMINAL.has(r.state));
};

/** What a line compiles to before a task is started on it (row 59): the spec. Nothing is written to a row here but
 *  what the compile's own `phase` says (S205) — a draft made while the plan card is read has none and may go with the
 *  card; the compile that takes it writes the row. */
type Draft = { readonly spec: Spec };

type DraftInput = { readonly line: string; readonly mode: Mode; readonly cwd: string; readonly base: string; readonly phase?: (p: SpecPhase) => void; readonly taskId?: string; /** The goal a draft with no task yet is for. */ readonly goalId?: string };

const draftSpec = async (d: CompilerDeps, o: DraftInput): Promise<Draft> => {
  const declared = await declaredChecks(o.cwd, o.base);
  const { feedback } = recalled(d, o);
  const input = { line: o.line, mode: o.mode, doneWhen: parseBriefLine(o.line).doneWhen, checks: declared.checks, feedback };
  return { spec: await workerFloor(input, o.phase) };
};

/** The row's line while its spec is written: the step, and after it what the filing assumed, for the user to correct. */
const specLine = (said: string): string => (!saysAssumed(said) ? SPEC_ROW : said.startsWith(SPEC_ROW) ? said : `${SPEC_ROW} · ${said}`);

/** **Said on the row while the spec is written.** A draft already written is no wait, and says nothing. */
const writing = (d: CompilerDeps, taskId: string, early: { readonly done: () => boolean } | null): void => {
  if (early?.done() !== true) waiting(d, taskId, specLine(taskIn(d.store, taskId)?.lastAction ?? ''));
};

/** Each part of the spec, said on the row as it begins, and never on a row a stop has closed: a `/kill` of a queued task
 *  lands while one is awaited. */
const phased = (d: CompilerDeps, taskId: string, stopped: () => string | undefined): ((p: SpecPhase) => void) => (p) => {
  if (stopped() !== undefined || closed(d.store, taskId)) return;
  waiting(d, taskId, specPhased(specLine(taskIn(d.store, taskId)?.lastAction ?? ''), p));
};

export const createCompiler = (d: CompilerDeps): Compiler => {
  // Every task of a plan drafted while its card is read, all at once (`spec-ahead.ts`): a goal's own line, never
  // compiled again here, and the task that waited on another starts on a spec already written.
  const ahead = createAhead<Draft>({ bus: d.bus, store: d.store, draft: (line, mode, goalId) => draftSpec(d, { line, mode, goalId, cwd: d.repo, base: '' }) });
  return async (o) => {
    // A task's own validated spec is kept; one another task wrote is floored again for this one.
    const carried = workerCarried(d, o, (line, omissions) => ({ feedback: recalled(d, { ...o, line }, omissions).feedback }));
    if (carried !== null) return carried;
    const early = ahead.take(o.taskId); writing(d, o.taskId, early);
    const fresh = (): Promise<Draft> => draftSpec(d, { taskId: o.taskId, line: o.line, mode: o.mode, cwd: o.cwd, base: o.base, phase: phased(d, o.taskId, () => o.stopped?.()) });
    const draft = await (early === null ? fresh() : early.draft.catch(fresh));
    // The compile's awaits are where `/kill` on a queued task lands (the owner's run, 2026-09-16, #2): the kill had
    // closed the row, and the spec then written over it — `task.compiled` after `task.failed` — left the row's last
    // word to whichever event landed last. A stopped task keeps the line it was filed with, and nothing is said.
    if (o.stopped?.() !== undefined) return { brief: o.line, refused: '' };
    // A draft was written from the planned line; the line it is started on may carry its predecessors' reports since.
    // The row carries the compiled brief from here on: a resume, a review and the verifier all read it off the
    // row, and a spec that lived only in the runner's local would be gone the moment the daemon restarted.
    // …and the row alone reaches only the next client to attach (R16): the one open through the compile watched
    // the longest wait in the room and was told nothing when it ended (D3).
    return compiledSpec(d, { taskId: o.taskId, line: o.line, ...draft, ledger: { asked: 0, assumed: 0 } });
  };
};
