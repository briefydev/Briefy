// **What the developer answered, made true** (T58; the developer drive, 2026-09-21). The spec's own questions were
// put on one card before the task started, the developer answered them, and the answer landed as a line at the end
// of the brief that nothing read: task #2 asked *"should truncate append an ellipsis?"*, was answered *"yes, a
// single … counted inside max"*, and was built with no ellipsis — because Accept line 11 still said *"return a
// string of length max"*, the tester wrote its failing test from that line, and the builder passed it. Task #3 was
// answered a person’s name and shipped a LICENSE naming an account's email address.
//
// So an answer is not an appendix. It re-derives the lines it settles — Accept, Omission and Interface — in one
// more bounded call on the supervisor's own ladder, before `task.compiled` and before the tester writes a thing.
// This file is the *judgement*: the prompt, the schema, and what is done with what comes back. The call itself is
// `spec-expand.ts`'s, which owns the ladder, so nothing here reaches a model and every rule below is testable
// without one.
//
// **A model's word is checked, never taken** (the shape of every other answer this codebase accepts):
// - a contradiction is honoured only when it copies back a line that was really handed to it, and names an answer
//   the developer really gave — otherwise it is an invention, and inventions do not stop a task.
// - an empty list means *nothing to say*, never *delete them all*: a spec with no acceptance is worse than one
//   that ignored an answer.
// - the owner's own corrections are not the reviser's to drop. They are their words (`spec.ts omissionsFor`),
//   carried back in at the head of the list they were written at the head of.
// - a re-derivation settles; it does not widen. Each list may grow by at most `SPEC.answeredLines`, which is the
//   guard this call owes its neighbour — a task's ask growing under it is the next row of this same drive.
import { z } from 'zod';
import { SPEC } from '../core/budgets.js';
import { contentWords } from '../core/tokens.js';
import { acceptanceOf, acceptedSchema, clauseSchema, earsLine, type Acceptance, type Spec } from './spec.js';
import { floorSpec, parseSpec, workerLine, refreshSpecNotes, type SpecInput } from './spec.js';
import { parseBriefLine } from '../core/intent.js';
import { ownCallsOr } from '../core/config.js';
import { taskMemoryContext } from '../memory/store.js';
import { carriedCandidates } from '../memory/lesson.js';
import { compiledSpec } from './spec-beside.js';
import type { Sized } from './arbiter.js';
import type { Compiler, CompilerDeps, ExpandInput } from './spec-expand.js';
import type { Pin } from './spec-pins.js';

/** A legacy compile or another task's spec supplies sizing and code-made context for this task's own floor.
 *  No sizing/check/model call is repeated; the same keeper owns the replacement. */
const carriedContext = (carried: Spec): Pick<Spec, 'legs' | 'sizeReason' | 'answers' | 'assumptions' | 'testsFirst' | 'testsNote'> => ({
  ...(carried.legs === undefined ? {} : { legs: carried.legs }), ...(carried.sizeReason === undefined ? {} : { sizeReason: carried.sizeReason }),
  answers: carried.answers, assumptions: carried.assumptions, testsFirst: carried.testsFirst,
  ...(carried.testsNote === undefined ? {} : { testsNote: carried.testsNote }),
});
export const workerCarried = (d: Pick<CompilerDeps, 'store' | 'bus' | 'repo' | 'config'>, o: Parameters<Compiler>[0], context: (line: string, carried: readonly Acceptance[]) => Pick<SpecInput, 'feedback' | 'inGoal'>): ReturnType<typeof compiledSpec> | null => {
  if (o.mode !== 'implement' || o.stopped?.() !== undefined) return { brief: o.line, refused: '' };
  const carried = parseSpec(o.line);
  if (carried === null) return null;
  const line = workerLine(o.line);
  const memoryContext = taskMemoryContext(d.store, d.repo, o.taskId);
  if (!ownCallsOr(d.config, d.repo) || carried.writer === o.taskId) {
    return { brief: refreshSpecNotes(o.line, (note) => carriedCandidates(d.store, [note], memoryContext)), refused: '' };
  }
  const notes = carriedCandidates(d.store, carried.notes, memoryContext);
  const floor = floorSpec({ ...context(line, carried.omissions), line, mode: o.mode, size: carried.size, doneWhen: parseBriefLine(line).doneWhen, checks: [], lessons: notes }, carried.omissions);
  const spec: Spec = { ...floor, ...carriedContext(carried) };
  // The inverse of memory/compile.ts cited: these are the lessons this carried brief actually hands the worker.
  const handed = notes.flatMap((note) => { const id = /^#(\d+)\s/u.exec(note)?.[1]; return id === undefined ? [] : [Number(id)]; });
  return compiledSpec(d, { taskId: o.taskId, line, spec, handed, ledger: { asked: carried.answers.length, assumed: carried.assumptions.length } });
};

/** Today's sizing supplies the code-made floor, which is the whole spec: no worker is asked for clauses of its own. */
export const workerFloor = async (input: Omit<SpecInput, 'size'>, size: Promise<Sized>, legs: () => string, phase: ExpandInput['phase']): Promise<{ readonly spec: Spec; readonly nothing?: string }> => {
  phase?.('sizing');
  const sized = await size;
  const floor = { ...floorSpec({ ...input, size: sized.size }), ...(sized.sizeReason === undefined ? {} : { sizeReason: sized.sizeReason }), legs: legs() };
  return { spec: floor, ...(sized.nothing === '' ? {} : { nothing: sized.nothing }) };
};

/** One question the developer actually answered, in their words. A blank is not one of these — it is assumed, and
 *  stays an `Assumed:` line (T58 row 3). `pin`: the existing test line the question was about (`spec-pins.ts`). */
export type Answered = { readonly ask: string; readonly answer: string; readonly pin?: Pin };

export const revisedSchema = z.object({
  accept: z.array(acceptedSchema).default([]),
  omissions: z.array(acceptedSchema).default([]),
  interfaces: z.array(clauseSchema).default([]),
  /** A line the answer forbids and no rewrite can save. Its `shall` is copied from the lines above, so this is
   *  checkable rather than believable. */
  contradicts: z.array(z.object({ shall: clauseSchema, answer: clauseSchema })).default([]),
});

export type Revised = z.infer<typeof revisedSchema>;

const SHAPE =
  '{"accept":[{"when":"…","shall":"…"}],"omissions":[{"when":"…","shall":"…"}],"interfaces":["fn(a: T): U"],"contradicts":[{"shall":"the shall of one line above, copied exactly","answer":"the answer it contradicts"}]}';

const HOW: readonly string[] = [
  'The developer has answered this spec’s open questions. Re-derive its lines so every one of them carries the answers.',
  'Return all three lists in full, in the order above. A line no answer touches comes back exactly as it is — same words. A line an answer settles comes back settled.',
  `Add a line only where an answer asks for something none of the lines says, and never more than ${String(SPEC.answeredLines)} new ones per list.`,
  'An answer about an existing test line settles that case: write its Accept line with the line’s file:line in `when` and the value the answer gives in `shall`.',
  'contradicts: a line you cannot rewrite because the answer forbids what the line demands. Copy its `shall` exactly as printed above and give the answer it contradicts. Empty is the right answer whenever every line can be made to agree — a task is stopped by what you put here.',
  'Identifiers, not prose. Nothing about style, nothing about how to write code.',
  `Answer with this JSON object and nothing else: ${SHAPE}`,
];

const listed = (items: readonly Acceptance[]): string => (items.length === 0 ? '(none)' : items.map((a) => `- ${earsLine(a)}`).join('\n'));

/** What the reviser is shown: the expansion's own prompt — the project card, the mode and the task line it was
 *  written from — then the answers, then the lines as they stand. The same base as the coverage pass, because it
 *  is the same question asked of the same spec one step later. */
export const revisePrompt = (o: { readonly base: string; readonly spec: Spec; readonly answered: readonly Answered[] }): string =>
  [
    o.base,
    '',
    'Answers:',
    ...o.answered.map((a, n) => `${String(n + 1)}. ${a.ask} → ${a.answer}${a.pin === undefined ? '' : ` (it settles what ${a.pin.at} expects: ${a.pin.text})`}`),
    '',
    'Accept:',
    listed(o.spec.acceptance),
    '',
    'Omission:',
    listed(o.spec.omissions),
    '',
    'Interface:',
    o.spec.interfaces.length === 0 ? '(none)' : o.spec.interfaces.map((i) => `- ${i}`).join('\n'),
    '',
    ...HOW,
  ].join('\n');

/** One sentence, one key: what a model copied back is compared by words, never by bytes. */
const key = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim();

/** Half an answer's own words, the rule `verify.ts` already reads a restatement by. */
const HALF = 2;

/** The answer a contradiction is about, in the developer's words rather than the model's paraphrase of them —
 *  and `null` where it is about no answer they gave, which is an invention and stops nothing. */
const nearest = (answered: readonly Answered[], said: string): Answered | null => {
  const same = answered.find((a) => key(a.answer) === key(said));
  if (same !== undefined) return same;
  const wanted = contentWords(said);
  if (wanted.length === 0) return null;
  const scored = answered.map((a) => ({ a, hit: contentWords(a.answer).filter((w) => wanted.includes(w)).length }));
  const best = scored.reduce<{ readonly a: Answered; readonly hit: number } | null>((x, y) => (x === null || y.hit > x.hit ? y : x), null);
  return best !== null && best.hit * HALF >= wanted.length ? best.a : null;
};

/** Why the task does not start, in the two things a developer has to see: which line, and which of their answers
 *  it cannot be squared with. The first one by name — the rest by count, because a row is one line. The way out is
 *  not named here: the runner pauses on this, and a pause already carries `/resume` as its lift (`legs.ts`). */
const whyRefused = (found: readonly { readonly shall: string; readonly answer: string }[]): string => {
  const [first, ...rest] = found;
  if (first === undefined) return '';
  const more = rest.length === 0 ? '' : ` (and ${String(rest.length)} more)`;
  return `on your answer: the line “${first.shall}” contradicts “${first.answer}”${more} — answer again to settle it`;
};

/** Every contradiction the reviser named that is really one: its line was handed to it, and its answer is one the
 *  developer gave. A model that names a line nobody wrote has invented the conflict, and an invented conflict must
 *  never be able to stop a task (that is the same fail-open the judgement gate takes with an unnamed rule). */
const contradictions = (spec: Spec, answered: readonly Answered[], said: Revised): readonly { readonly shall: string; readonly answer: string }[] => {
  const lines = new Map(acceptanceOf(spec).map((a) => [key(a.shall), a.shall]));
  return said.contradicts.flatMap((c) => {
    const line = lines.get(key(c.shall));
    const answer = nearest(answered, c.answer);
    return line === undefined || answer === null ? [] : [{ shall: line, answer: answer.answer }];
  });
};

/** A list a model re-derived, against the list it was given: empty is "nothing to say", and growth is capped at
 *  `SPEC.answeredLines` however long the answer is. */
const settledList = <T>(was: readonly T[], now: readonly T[]): readonly T[] => (now.length === 0 ? was : now.slice(0, was.length + SPEC.answeredLines));

/** The omission list, re-derived — with the owner's own corrections put back at its head. `omissionsFor` writes
 *  them first and the template after; a reviser that drops one has dropped the strongest source in the system,
 *  and the whole point of a correction is that the owner says it once. */
const settledOmissions = (spec: Spec, said: Revised, feedback: readonly string[]): readonly Acceptance[] => {
  const theirs = new Set(feedback.map((f) => key(f)));
  const corrections = spec.omissions.filter((a) => theirs.has(key(a.shall)));
  const rest = settledList(spec.omissions.filter((a) => !theirs.has(key(a.shall))), said.omissions).filter((a) => !theirs.has(key(a.shall)));
  return [...corrections, ...rest].slice(0, SPEC.omissions);
};

/** The spec as the answers leave it, or the one reason the task must not start. */
export type Revision = { readonly spec: Spec; readonly refused: string };

/** **An answer about an existing test line is an Accept line that names it** (the thin-line research, 2026-11-16):
 *  the builder rewrites that expectation to what the developer said rather than keeping it, and every reader of the
 *  spec sees which existing line moves. Code writes it, so it is there whether or not the re-derivation could be asked
 *  — unless that call already wrote one naming the line — and it counts inside the growth `SPEC.answeredLines` allows:
 *  a line the model added gives way to it, never the reverse. */
const pinnedLines = (spec: Spec, o: { readonly was: number; readonly answered: readonly Answered[] }): Spec => {
  const named = (at: string): boolean => spec.acceptance.some((a) => a.when.includes(at) || a.shall.includes(at));
  const lines = o.answered.flatMap(({ ask, answer, pin }) => (pin === undefined || named(pin.at) ? [] : [{ when: `${pin.at} runs`, shall: `meet the answer to “${ask}”: ${answer} — that line is rewritten to expect it` }]));
  return lines.length === 0 ? spec : { ...spec, acceptance: [...spec.acceptance.slice(0, Math.max(0, o.was + SPEC.answeredLines - lines.length)), ...lines] };
};

/** The lines, re-derived with what the developer said — and the answers kept in the brief as their own words, so
 *  a worker reads what settled its Accept lines and not only the settled lines.
 *
 *  `said` is `null` where no rung answered with the schema. The lines then stand as the expansion wrote them: a
 *  climb that fell through is not a contradiction, and refusing every answered task because a model was unreachable
 *  would trade one broken promise for a worse one. The answer is in the brief either way. */
export const revisedWith = (o: {
  readonly spec: Spec;
  readonly answered: readonly Answered[];
  readonly said: Revised | null;
  /** The owner's own corrections, as `spec.ts` ranked them into the omission list. */
  readonly feedback: readonly string[];
}): Revision => {
  const answers = o.answered.map((a) => `${a.ask} — ${a.answer}`);
  const carried: Spec = { ...o.spec, answers };
  const pins = { was: o.spec.acceptance.length, answered: o.answered };
  if (o.answered.length === 0 || o.said === null) return { spec: pinnedLines(carried, pins), refused: '' };
  const found = contradictions(o.spec, o.answered, o.said);
  if (found.length > 0) return { spec: carried, refused: whyRefused(found) };
  return {
    spec: pinnedLines({
      ...carried,
      acceptance: settledList(o.spec.acceptance, o.said.accept),
      omissions: settledOmissions(o.spec, o.said, o.feedback),
      interfaces: settledList(o.spec.interfaces, o.said.interfaces),
    }, pins),
    refused: '',
  };
};
