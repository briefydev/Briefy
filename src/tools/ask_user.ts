import { z } from 'zod';
import { FRONT } from '../core/budgets.js';
import { nobodyAskedFor } from '../harness/never.js';
import { defineTool, toolOk, type ToolContext } from './types.js';

/** What the front hears where nobody is asked (the owner, 2026-09-24: "I'm in fully auto mode and it keeps asking
 *  me"): no card — it decides, as full-auto's supervisor does for a task (`never.ts nobodyAskedFor`). **Except what the
 *  user means** (task row 99): asked "which product?" and told to decide, the front guessed one and a worker wrote a
 *  generic document. A dial lets Briefy act without asking; it never says what the user wants. */
const ALONE = 'nobody is asked on a card here (full-auto). If this is about what the user means and your tools cannot settle it, ask it in your answer in one short line and start nothing. Otherwise decide yourself: look it up with your tools first (never guess a site or a place), take the option a careful engineer would, go on with it, and say in one line what you chose';

/** One question on its card, and its answer. A question, not a permission: the card carries the words under `briefy asks`,
 *  never a `run` label (2026-09-02). */
export const askPerson = async (text: string, options: readonly string[], ctx: ToolContext): Promise<string> =>
  nobodyAskedFor(ctx.tasks.profile()) ? ALONE : ctx.ask(text, options, { kind: 'question' });

export const askUser = defineTool({
  name: 'ask_user',
  description: 'Ask the user one decision that only they can make, with the choices named as options — two or three, the ones a careful engineer would offer; a fourth only when the choice really has four. Never for open questions you could answer, never with no options, never as a second card in one turn. Blocks only this turn, never other workers. NOT for: a clear task (delegate it) · a question (answer it) · what the state or the repo already says (read it).',
  schema: z.object({ text: z.string().min(1), options: z.array(z.string()).max(FRONT.askMaxOptions).default([]) }),
  permission: 'ask',
  cost: 'free',
  handler: async (input, ctx) => toolOk({ answer: await askPerson(input.text, input.options, ctx) }),
});
