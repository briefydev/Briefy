import { z } from 'zod';
import { keep } from '../memory/keep.js';
import { filedKind, KIND_HELP, proposalSchema } from '../memory/kinds.js';
import { memoryIdOf } from '../memory/rules.js';
import { err, ok, type Result } from '../core/result.js';
import { defineTool, toolOk, type ToolContext } from './types.js';

const kinds = filedKind.options.map((kind) => `${kind} (${KIND_HELP[kind]})`).join(', ');

/** A decision whose reason was not given in its own field: never looked for in the words of the choice. */
const unreasoned = (input: { readonly kind: string; readonly why: string }): boolean => input.kind === 'decision' && input.why.trim() === '';
const NO_REASON = 'nothing was kept: put the decision’s reason in `why`, or keep a choice with no reason as kind project';

/** The line's tags, its goal among them where it belongs to one of this repo's — or why it cannot. */
const tagsOf = (input: { readonly kind: string; readonly tags: readonly string[]; readonly onGoal?: string | undefined }, ctx: ToolContext): Result<readonly string[], string> => {
  if (input.onGoal === undefined) return ok(input.tags);
  if (input.kind !== 'task' && input.kind !== 'reference') return err('onGoal needs kind task or reference');
  const goal = ctx.store.goal(input.onGoal);
  if (!goal.ok) return err(goal.error.message);
  if (goal.value === null || ctx.repo === '' || goal.value.repo !== ctx.repo) return err(`no goal ${input.onGoal} in this repo`);
  return ok([...input.tags.filter((t) => !t.startsWith('goal:')), `goal:${input.onGoal}`]);
};

export const remember = defineTool({
  name: 'remember',
  description: `Keep a fact so no session has to be told it again. kind: ${kinds}. For an instruction or reference that belongs to one goal, use kind task or reference and onGoal: that goal's plan, implement, fix and review tasks receive it, regardless of topic; unrelated tasks do not. It holds in this project unless settings say every project. A rule is told, as written, to every worker and chat there; nothing enforces it. A decision is the choice in text ("<X> over <Y>") and its reason in why ("<Z> on <metric>, <N> runs (<E-n or source>, <date>)"): its numbers are what stop it being flipped later. A choice with no reason is a project fact. Keep a defect the developer found in work that passed its checks: once you know why the tests missed it, file the case they must cover as a project fact ("coupon tests stack three types out of engine order") — every later tester reads it. NOT for: a question (answer it) · a task (delegate it) · what this turn's state already says · a passing detail of one turn.`,
  // A model names the goal, as `delegate` does; its stored repo decides where the memory is kept.
  schema: proposalSchema.omit({ source: true, here: true, provenance: true, owner: true, before: true, declared: true }).extend({
    kind: filedKind.default('feedback'),
    replaces: z.string().refine((ref) => memoryIdOf(ref) !== null, 'the number of a kept line, as m17').optional().describe('the kept line this one corrects, as m17: that line goes and this one takes its place. Without it both stand, however alike. A rule’s number stands beside it in your rules; recall finds any other’s id'),
    why: z.string().default('').describe('a decision’s reason, with its numbers; left out for any other kind'),
    onGoal: z.string().regex(/^g\d+$/u).optional().describe('the id of a goal the board lists that this instruction or reference belongs to; use kind task or reference'),
  }),
  permission: 'write',
  cost: 'io',
  // The curator's ack, as the composer's memory line gets it — one door (`memory/keep.ts`), and a tool row that
  // reads `kept m3 as a rule …` rather than the result's keys.
  handler: ({ replaces, ...input }, ctx) => {
    if (unreasoned(input)) return Promise.resolve(err(NO_REASON));
    const tags = tagsOf(input, ctx), corrects = replaces === undefined ? null : memoryIdOf(replaces);
    if (!tags.ok) return Promise.resolve(tags);
    return Promise.resolve(toolOk(keep(ctx.curator, { ...input, tags: tags.value, ...(input.onGoal === undefined ? {} : { here: true }), source: `turn:${ctx.turnId}`, provenance: 'chat', theirs: true, ...(corrects === null ? {} : { replaces: corrects }) })));
  },
});
