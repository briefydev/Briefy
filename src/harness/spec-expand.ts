// **A task line, written into its spec by Briefy's code alone.** The deterministic compiler in `core/intent.ts` gives
// the ack in a millisecond and is never wrong about mode; the floor (`spec.ts floorSpec`) holds the owner's own words,
// the repo's declared checks, the owner's corrections and the lessons this repo kept. No model is asked for clauses of
// its own: the worker reads the task in its own session, so a spec a model wrote would only redo what it already does.
//
// The spec writes acceptance *lines*, never the command that proves one (`spec.ts`, the owner's #74): a gate a model
// invents is judged by regex, and the repo's own checks are the gate.
import type { EventBus } from '../core/events.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { contentWords } from '../core/tokens.js';
import { lessonsFor, citedCandidate } from '../memory/lesson.js';
import { taskIn, taskMemoryContext, type Store, type TaskRow } from '../memory/store.js';
import { isDocsTask } from './goal-docs.js';
import { declaredChecks } from './checks.js';
import { workerCarried, workerFloor } from './spec-answered.js';
import type { Acceptance, Spec } from './spec.js';
import type { TestsMode } from './tests-mode.js';
import { carriedFor } from './learned.js';
import { dismissed } from '../memory/kinds.js';
import { createAhead } from './spec-ahead.js';
import { compiledSpec } from './spec-beside.js';
import { waiting } from './legs.js';
import { TERMINAL } from './landing.js';
import { SPEC_ROW, specPhased, type SpecPhase } from '../core/words.js';
import { saysAssumed } from './openings.js';

/** What the compile hands back: the brief a worker is started on, or — where the developer's own answer cannot be
 *  squared with a line of the spec — the one reason it must not be started at all (T58 row 2). `refused` is empty
 *  for every brief that may run, and the runner says the other kind on the row rather than building to a contract
 *  it already knows is wrong. */
/** `closed`: the compile ended the row itself, so the runner says nothing more of it. */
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
  /** Why the task was stopped while this compile was away on its awaits — the supervisor's two calls and the card
   *  — or nothing. Read before a card goes up and before the spec is written: a kill that landed in between has
   *  closed the row already, so neither happens for it (the owner's task #2, 2026-09-16). Absent where nothing can
   *  stop the task: an eval compiling a line on its own. */
  readonly stopped?: () => string | undefined;
  /** Called with the line and its floor spec once the line is sized and is work, before the spec is written: the
   *  worker may start on it, and the compile still ends as it always has (S205, `spec-beside.ts`). */
  readonly sized?: (brief: string) => void;
}) => Promise<Compiled>;

export type CompilerDeps = {
  readonly store: Store;
  /** Where the compile says it is done: the row seeds the next client, the bus reaches the one that is open. */
  readonly bus: EventBus;
  readonly repo: string;
  /** The owner's `/tests` word, read as each task compiles (task row 60). Absent — a test, an eval — reads as `on`. */
  readonly tests?: () => TestsMode;
};

/** What the owner already said, and what this repo already learnt, both ranked against *this* line — never the
 *  whole of memory poured into every task. `feedback` is theirs; a `project` fact a worker proposed is one of
 *  this repo's own lessons (`memory/curator.ts` files a report's `lessons` as exactly that). */
const recalled = (d: CompilerDeps, o: { readonly line: string; readonly mode: Mode; readonly taskId?: string }, carried: readonly Acceptance[] = []): { readonly feedback: readonly string[]; readonly lessons: readonly string[]; readonly handed: readonly number[] } => {
  const words = contentWords(o.line);
  const context = taskMemoryContext(d.store, d.repo, o.taskId);
  const hits = d.store.recall(words.join(' '), RECALL, d.repo, { goalId: context.goalId ?? null });
  if (!hits.ok) throw hits.error;
  const found = hits.value;
  // **The owner's corrections come first, by tag, not by wording** (part E item 2). `carriedFor` reads the mode
  // and the paths a correction was filed under; the recall hits follow it, so a `feedback` row written before
  // this item — untagged — still reaches a brief exactly as it did. Without the first list a correction reached
  // the next task only if that task's line happened to share a word with it, and a standing correction for every
  // task of a mode could not be reached at all.
  // **Only the owner's own words are acceptance** (row 5): a `feedback` row a worker wrote — a report's lesson
  // curated under the wrong kind, a failure line — is a note like any lesson, never a SHALL the next task is
  // judged by. `carriedFor` reads the kept rows, which the loop writes with `user` provenance on the owner's `y`.
  // **Nor is a dismissal** (the owner's store, 2026-10-24): its reason is theirs, kept so the next review drops the
  // finding (`dismiss.ts`), and #1499 and #1500 were judged by other tasks' dismissals as Omissions.
  const theirs = (m: { readonly provenance: string; readonly source: string }): boolean => m.provenance === 'user' && !dismissed(m);
  const kept = d.store.byKind('feedback', d.repo, context.goalId ?? null);
  if (!kept.ok) throw kept.error;
  const corrections = kept.value.filter(theirs);
  // A carried correction is still theirs even when the new task's wording no longer recalls it.
  const inherited = carried.length === 0 ? [] : corrections.filter((m) => carried.some((a) => a.shall === m.text)).map((m) => m.text);
  const lessons = lessonsFor(d.store, { line: o.line, ...context });
  return {
    feedback: [...new Set([...carriedFor(corrections, o), ...found.filter((m) => m.kind === 'feedback' && theirs(m)).map((m) => m.text), ...inherited])],
    // At most three, each with the id a report names it by (row 52): never every lesson the repo ever kept.
    lessons: lessons.map(citedCandidate),
    // …and which they were, kept on `task.compiled` so each lesson's usefulness can be weighed (`lesson-prune.ts`).
    handed: lessons.map((m) => m.id),
  };
};

const RECALL = 8;

/** The task's row where it is one of a goal's parts, its docs task too; undefined for any other task. */
const goalPartOf = (store: Store, taskId: string): TaskRow | undefined => { const rows = store.tasks(); return rows.ok ? rows.value.find((r) => r.id === taskId && (r.goalId ?? '') !== '') : undefined; };
/** A task one of a goal's: its siblings run beside it on the same files, so it leaves the shared docs to the goal. */
const inGoal = (part: TaskRow | undefined): boolean => part !== undefined && !isDocsTask(part.brief);

/** A row a stop has already closed: a card a draft would raise for it stands for the whole of `WORKER.askTimeoutMs`. */
const closed = (store: Store, taskId: string): boolean => {
  const rows = store.tasks();
  return rows.ok && rows.value.some((r) => r.id === taskId && TERMINAL.has(r.state));
};

/** What a line compiles to before a task is started on it (row 59): the spec and the lessons it hands over. Nothing is
 *  written to a row here but what the compile's own `phase` says (S205) — a draft made while the plan card is read has
 *  none and may go with the card; the compile that takes it writes the row. */
type Draft = { readonly spec: Spec; readonly handed?: readonly number[] };

type DraftInput = { readonly line: string; readonly mode: Mode; readonly cwd: string; readonly base: string; readonly inGoal: boolean; readonly phase?: (p: SpecPhase) => void; readonly taskId?: string };

const draftSpec = async (d: CompilerDeps, o: DraftInput): Promise<Draft> => {
  const declared = await declaredChecks(o.cwd, o.base);
  const { feedback, lessons, handed } = recalled(d, o);
  const input = { line: o.line, mode: o.mode, doneWhen: parseBriefLine(o.line).doneWhen, checks: declared.checks, feedback, lessons, inGoal: o.inGoal, tests: d.tests?.() };
  return { spec: await workerFloor(input, o.phase), handed };
};

/** The row's line while its spec is written: the step — and what the filing assumed, kept after it (16.3, row 59).
 *  The assumption was the row's whole line, there so the developer reads it and corrects it; the step must not
 *  write over it. */
const specLine = (said: string): string => (!saysAssumed(said) ? SPEC_ROW : said.startsWith(SPEC_ROW) ? said : `${SPEC_ROW} · ${said}`);

/** **Said on the row while the spec is written** (row 59): the 15 s the row said nothing for, with no worker in the
 *  crew. A draft already written is no wait, and says nothing. */
const writing = (d: CompilerDeps, taskId: string, early: { readonly done: () => boolean } | null): void => {
  if (early?.done() !== true) waiting(d, taskId, specLine(taskIn(d.store, taskId)?.lastAction ?? ''));
};

/** Each part of the spec, said on the row as it begins (S205) — never on a row a stop has closed. `sizing` follows
 *  the judge's await and `coverage` the expansion's, which are where `/kill` on a queued task lands (2026-09-16,
 *  #2): the part said after it wrote over the failed row's line and raised an alert after `task.failed`. */
const phased = (d: CompilerDeps, taskId: string, stopped: () => string | undefined): ((p: SpecPhase) => void) => (p) => {
  if (stopped() !== undefined || closed(d.store, taskId)) return;
  waiting(d, taskId, specPhased(specLine(taskIn(d.store, taskId)?.lastAction ?? ''), p));
};

export const createCompiler = (d: CompilerDeps): Compiler => {
  // Every task of a plan drafted while its card is read, all at once (`spec-ahead.ts`): a goal's own line, never
  // compiled again here, and the task that waited on another starts on a spec already written.
  const ahead = createAhead<Draft>({ bus: d.bus, store: d.store, draft: (line, mode) => draftSpec(d, { line, mode, cwd: d.repo, base: '', inGoal: !isDocsTask(line) }) });
  return async (o) => {
    // A task's own validated spec is kept; one another task wrote is floored again for this one.
    const carried = workerCarried(d, o, (line, omissions) => ({ feedback: recalled(d, { ...o, line }, omissions).feedback, inGoal: inGoal(goalPartOf(d.store, o.taskId)) }));
    if (carried !== null) return carried;
    const early = ahead.take(o.taskId); writing(d, o.taskId, early);
    const fresh = (): Promise<Draft> => draftSpec(d, { taskId: o.taskId, line: o.line, mode: o.mode, cwd: o.cwd, base: o.base, inGoal: inGoal(goalPartOf(d.store, o.taskId)), phase: phased(d, o.taskId, () => o.stopped?.()) });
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
