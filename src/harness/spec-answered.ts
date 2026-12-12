// **A spec carried in, and the floor that is the whole spec** (T58). A task line is written into its spec by Briefy's
// code alone: the floor (`spec.ts floorSpec`) holds the owner's own words, its checks and its lessons, and the worker
// reads the task — no model is asked for clauses of its own. A spec another task wrote is re-floored for this one.
import { floorSpec, parseSpec, workerLine, refreshSpecNotes, type Acceptance, type Spec, type SpecInput } from './spec.js';
import { parseBriefLine } from '../core/intent.js';
import { taskMemoryContext } from '../memory/store.js';
import { carriedCandidates } from '../memory/lesson.js';
import { compiledSpec } from './spec-beside.js';
import type { Compiler, CompilerDeps } from './spec-expand.js';
import type { SpecPhase } from '../core/words.js';

/** A legacy compile or another task's spec supplies sizing and code-made context for this task's own floor.
 *  No sizing/check/model call is repeated; the same keeper owns the replacement. */
const carriedContext = (carried: Spec): Pick<Spec, 'legs' | 'sizeReason' | 'answers' | 'assumptions' | 'testsFirst' | 'testsNote'> => ({
  ...(carried.legs === undefined ? {} : { legs: carried.legs }), ...(carried.sizeReason === undefined ? {} : { sizeReason: carried.sizeReason }),
  answers: carried.answers, assumptions: carried.assumptions, testsFirst: carried.testsFirst,
  ...(carried.testsNote === undefined ? {} : { testsNote: carried.testsNote }),
});
export const workerCarried = (d: Pick<CompilerDeps, 'store' | 'bus' | 'repo'>, o: Parameters<Compiler>[0], context: (line: string, carried: readonly Acceptance[]) => Pick<SpecInput, 'feedback' | 'inGoal'>): ReturnType<typeof compiledSpec> | null => {
  if (o.mode !== 'implement' || o.stopped?.() !== undefined) return { brief: o.line, refused: '' };
  const carried = parseSpec(o.line);
  if (carried === null) return null;
  const line = workerLine(o.line);
  const memoryContext = taskMemoryContext(d.store, d.repo, o.taskId);
  if (carried.writer === o.taskId) {
    return { brief: refreshSpecNotes(o.line, (note) => carriedCandidates(d.store, [note], memoryContext)), refused: '' };
  }
  const notes = carriedCandidates(d.store, carried.notes, memoryContext);
  const floor = floorSpec({ ...context(line, carried.omissions), line, mode: o.mode, size: carried.size, doneWhen: parseBriefLine(line).doneWhen, checks: [], lessons: notes }, carried.omissions);
  const spec: Spec = { ...floor, ...carriedContext(carried) };
  // The inverse of memory/compile.ts cited: these are the lessons this carried brief actually hands the worker.
  const handed = notes.flatMap((note) => { const id = /^#(\d+)\s/u.exec(note)?.[1]; return id === undefined ? [] : [Number(id)]; });
  return compiledSpec(d, { taskId: o.taskId, line, spec, handed, ledger: { asked: carried.answers.length, assumed: carried.assumptions.length } });
};

/** The code-made floor, which is the whole spec: no worker is asked for clauses of its own, and the size is `small`,
 *  said by nobody's guess — the worker reads the task, not a word count. */
export const workerFloor = (input: Omit<SpecInput, 'size'>, phase: ((p: SpecPhase) => void) | undefined): Promise<Spec> => {
  phase?.('sizing');
  return Promise.resolve(floorSpec({ ...input, size: 'small' }));
};
