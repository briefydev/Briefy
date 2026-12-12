// **A spec carried in, and the floor that is the whole spec** (T58). A task line is written into its spec by Briefy's
// code alone: the floor (`spec.ts floorSpec`) holds the owner's own words and its checks, and the worker reads the
// task — no model is asked for clauses of its own. A spec another task wrote is re-floored for this one.
import { floorSpec, parseSpec, workerLine, type Acceptance, type Spec, type SpecInput } from './spec.js';
import { parseBriefLine } from '../core/intent.js';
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
export const workerCarried = (d: Pick<CompilerDeps, 'store' | 'bus' | 'repo'>, o: Parameters<Compiler>[0], context: (line: string, carried: readonly Acceptance[]) => Pick<SpecInput, 'feedback'>): ReturnType<typeof compiledSpec> | null => {
  if (o.mode !== 'implement' || o.stopped?.() !== undefined) return { brief: o.line, refused: '' };
  const carried = parseSpec(o.line);
  if (carried === null) return null;
  const line = workerLine(o.line);
  // A brief kept as it was handed, its notes too; one written for another task is floored again, and the lessons an
  // older brief carried as notes are handed no more (2026-12-13).
  if (carried.writer === o.taskId) return { brief: o.line, refused: '' };
  const floor = floorSpec({ ...context(line, carried.omissions), line, mode: o.mode, size: carried.size, doneWhen: parseBriefLine(line).doneWhen, checks: [] }, carried.omissions);
  const spec: Spec = { ...floor, ...carriedContext(carried) };
  return compiledSpec(d, { taskId: o.taskId, line, spec, ledger: { asked: carried.answers.length, assumed: carried.assumptions.length } });
};

/** The code-made floor, which is the whole spec: no worker is asked for clauses of its own, and the size is `small`,
 *  said by nobody's guess — the worker reads the task, not a word count. */
export const workerFloor = (input: Omit<SpecInput, 'size'>, phase: ((p: SpecPhase) => void) | undefined): Promise<Spec> => {
  phase?.('sizing');
  return Promise.resolve(floorSpec({ ...input, size: 'small' }));
};
