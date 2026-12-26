import { z } from 'zod';
import { FRONT } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { ownAnswer, whyOf, WITHDRAWN } from '../harness/ask.js';
import { nobodyAskedFor } from '../harness/never.js';
import { askedElsewhere } from './own.js';
import { defineTool, toolOk, type ToolContext } from './types.js';

/** What the front hears where nobody is asked (the owner, 2026-09-24: "I'm in fully auto mode and it keeps asking
 *  me"): no card — it decides, as full-auto's supervisor does for a task (`never.ts nobodyAskedFor`). **Except what the
 *  user means** (task row 99): asked "which product?" and told to decide, the front guessed one and a worker wrote a
 *  generic document. A dial lets Briefy act without asking; it never says what the user wants. */
const ALONE = 'Briefy did not put this question to the user, so this is not their answer: Briefy is set to full-auto, where nobody is asked on a card. If this is about what the user means and your tools cannot settle it, ask it in your answer in one short line and start nothing. Otherwise decide yourself: look it up with your tools first (never guess a site or a place), take the option a careful engineer would, go on with it, and say in one line what you chose';

/** A card that closed with no answer, in words that never read as the user's. */
const unanswered = (said: string): string => `the user has not answered: ${said === WITHDRAWN ? 'the card closed before they did' : whyOf(said)}.`;

/** The words, and why they are asked where full-auto was not set at this machine. */
const withWhy = (text: string, ctx: ToolContext): string => [text, askedElsewhere(ctx, 'question')].filter((part) => part !== '').join('\n\n');

/** One question on its card: what the person answered, or why nobody did. A question, not a permission: the card carries
 *  the words under `briefy asks`, never a `run` label. `signal`: whoever asked stopped waiting, so its card comes down.
 *  A secret, and a change to a file of theirs, are answered at this machine alone: no registered phone gets that card whole. */
export const askPerson = async (text: string, options: readonly string[], { ctx, signal, several, secret, theirs }: { readonly ctx: ToolContext; /** About a file of their own that Briefy would change: put to them on full-auto too. */ readonly theirs?: true; readonly signal?: AbortSignal | undefined; readonly several?: boolean | undefined; /** Its answer is typed as dots and kept nowhere. */ readonly secret?: true }): Promise<Result<string, string>> => {
  if (theirs !== true && nobodyAskedFor(ctx.tasks.profile())) return err(ALONE);
  const past = options.slice(FRONT.askMaxOptions);
  const whole = past.length === 0 ? text : `${text}\n\n${String(past.length)} more with no key here, to type instead:\n${past.map((o) => `- ${o}`).join('\n')}`;
  const said = await ctx.ask(withWhy(whole, ctx), options.slice(0, FRONT.askMaxOptions), { kind: 'question', ...(secret === true || theirs === true ? {} : { whole: () => undefined }), ...(several === true ? { several } : {}), ...(secret === undefined ? {} : { secret }), ...(signal === undefined ? {} : { signal }) });
  return ownAnswer(said) ? ok(said) : err(unanswered(said));
};

const GO = 'go ahead';
const KEEP = 'keep planning';
/** **A plan the chat's own harness finished, on its card, whole**: null to go ahead. The dial at plan is the person's own
 *  word that nothing is changed, so no card offers past it; where nobody is asked it goes ahead. */
export const askPlan = async (plan: string, file: string, ctx: ToolContext): Promise<string | null> => {
  const dial = ctx.tasks.profile();
  if (dial === 'plan') return 'the dial is at plan, so nothing is changed: say your plan is ready, and the user moves the dial to have it done.';
  if (nobodyAskedFor(dial)) return null;
  const said = await ctx.ask(withWhy(`Go ahead with this plan?\n\n${plan}${file === '' ? '' : `\n\nKept in ${file}`}`, ctx), [GO, KEEP], { kind: 'question' });
  if (said === GO) return null;
  if (!ownAnswer(said)) return `${unanswered(said)} The plan has no yes, so nothing is changed yet.`;
  return said === KEEP ? 'the user wants you to keep planning: ask in one short line what to change.' : `the user has not said yes to the plan. They said: ${said}`;
};

export const askUser = defineTool({
  name: 'ask_user',
  description: 'Ask the user one decision that only they can make, with the choices named as options — two or three, the ones a careful engineer would offer; a fourth only when the choice really has four. Never for open questions you could answer, never with no options, never as a second card in one turn. Blocks only this turn, never other workers. NOT for: a clear task (delegate it) · a question (answer it) · what the state or the repo already says (read it).',
  schema: z.object({ text: z.string().min(1), options: z.array(z.string()).default([]) }),
  permission: 'ask',
  cost: 'free',
  handler: async (input, ctx) => {
    const said = await askPerson(input.text, input.options, { ctx });
    return toolOk(said.ok ? { answer: said.value } : { unanswered: said.error });
  },
});
