// What the model answers each time it is spoken to: the next steps, and beside them, when it believes the goal is
// reached, the texts on the page that prove it. The steps run first and the proof is read after them, so a last batch
// and its ending are one answer.
import { z } from 'zod';
import type { Image } from '../providers/types.js';
import type { Result } from '../core/result.js';
import type { PlanStep, RunStep } from './plan.js';
import { askStep, navigateStep } from './steps.js';

/** `answer`: what the user is told. `shows`, `gone`: texts the page shows now, or no longer shows, that prove it.
 *  `picture`: the page is drawn and holds no such text, so a picture was the proof. */
const done = z.object({ answer: z.string(), shows: z.array(z.string()).default([]), gone: z.array(z.string()).default([]), picture: z.literal(true).optional().catch(undefined) });
export type Done = z.infer<typeof done>;

type Expecting = { readonly expect?: string | undefined; readonly gone?: string | undefined };
export type MoveStep = PlanStep & Expecting;
/** `stuck`: why the goal cannot be reached. `pays`: reaching it spends money. `learned`: a lasting fact of the site. */
export type Move = { readonly steps: readonly MoveStep[]; readonly done?: Done | undefined; readonly stuck?: string | undefined; readonly pays?: true | undefined; readonly learned?: string | undefined };

/** The answer's shape for hands whose own steps are `steps`. A field no step declares is dropped, so what the loop
 *  clears a step for (`ActStep.mayPay`) never comes from an answer. */
export const moveOf = (steps: z.ZodType<RunStep>): z.ZodType<Move> => {
  const expecting = z.object({ expect: z.string().min(1).optional(), gone: z.string().min(1).optional() });
  return z.object({
    steps: z.array(z.intersection(z.union([steps, navigateStep, askStep]), expecting)).default([]),
    done: done.optional(),
    stuck: z.string().optional(),
    pays: z.literal(true).optional().catch(undefined),
    learned: z.string().optional(),
  });
};

/** One conversation about one goal: what is said to the model, and its next move. */
export type GoalSaid = { readonly text: string; readonly pictures?: readonly Image[] };
/** `history`: whether the model still has all that was said; left out where nobody can tell. */
export type GoalReply = { readonly move: Move; readonly history?: 'whole' | 'shortened' };
/** `over`: the conversation has ended, and nothing more can be said. */
export type Unsaid = { readonly why: string; readonly over: boolean };
/** An answer belongs to the message last said: one that comes after its own `say` ended is dropped, never given as the
 *  answer to the next. */
export type GoalTalk = { readonly say: (said: GoalSaid, ms?: number) => Promise<Result<GoalReply, Unsaid>>; /** The user's stop. */ readonly signal: () => AbortSignal };
