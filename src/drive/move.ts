// What the model answers each time it is spoken to: the next steps, and beside them, when it believes the goal is
// reached, the texts on the page that prove it. The steps run first and the proof is read after them, so a last batch
// and its ending are one answer.
import { z } from 'zod';
import type { PlanStep, RunStep } from './plan.js';
import { isPress } from './simulate.js';
import { askStep, navigateStep, pressDoes } from './steps.js';

/** `answer`: what the user is told. `shows`, `gone`: texts the page shows now, or no longer shows, that prove it.
 *  `picture`: the page is drawn and holds no such text, so a picture was the proof. `holds`: of a claim to check. */
const done = z.object({ answer: z.string(), shows: z.array(z.string()).default([]), gone: z.array(z.string()).default([]), picture: z.literal(true).optional().catch(undefined), holds: z.boolean().optional() });
export type Done = z.infer<typeof done>;

type Expecting = { readonly expect?: string | undefined; readonly gone?: string | undefined };
export type MoveStep = PlanStep & Expecting;
/** `stuck`: why the goal cannot be reached. `pays`: reaching it spends money. `learned`: a lasting fact of the site. */
export type Move = { readonly steps: readonly MoveStep[]; readonly done?: Done | undefined; readonly stuck?: string | undefined; readonly pays?: true | undefined; readonly learned?: string | undefined };

const expecting = { expect: z.string().min(1).optional(), gone: z.string().min(1).optional() };
/** The steps some hands take: `options` is every one of them as an object of its own. */
export type StepsOf = { readonly step: z.ZodType<RunStep>; readonly options: readonly z.ZodObject[] };

/** A press that does not say what it does is sent back before anything runs: the user is asked about a change, never about
 *  a field left out. A CLI may show its model no more of a large shape than its outline, so the model hears it here. */
const declared = (s: MoveStep, ctx: z.RefinementCtx): void => {
  if (isPress(s) && !('does' in s && s.does !== undefined)) ctx.addIssue({ code: 'custom', path: ['does'], message: `this ${s.step} does not say what it does: add "does", one of ${pressDoes.options.join(', ')}` });
};

/** The answer's shape for these hands. A field no step declares is dropped, so what the loop clears a step for
 *  (`ActStep.mayPay`) never comes from an answer. Each step is offered as one flat object: a vendor that closes every
 *  object would let no answer fit two of them joined. */
export const moveOf = ({ step, options }: StepsOf): z.ZodType<Move> => {
  const offered = z.union([...options, navigateStep, askStep].map((o) => o.extend(expecting)));
  return z.object({
    steps: z.array(offered.pipe(z.intersection(z.union([step, navigateStep, askStep]), z.object(expecting))).superRefine(declared)).default([]),
    done: done.optional(),
    stuck: z.string().optional(),
    pays: z.literal(true).optional().catch(undefined),
    learned: z.string().optional(),
  });
};
