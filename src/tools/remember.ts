import { z } from 'zod';
import { keep } from '../memory/keep.js';
import { DECISION_SHAPE, filedKind, KIND_HELP, proposalSchema } from '../memory/kinds.js';
import { err } from '../core/result.js';
import { defineTool, toolOk } from './types.js';

const kinds = filedKind.options.map((kind) => `${kind} (${KIND_HELP[kind]})`).join(', ');

export const remember = defineTool({
  name: 'remember',
  description: `Keep a fact so no session has to be told it again. kind: ${kinds}. For an instruction or reference that belongs to one goal, use kind task or reference and onGoal: that goal's plan, implement, fix and review tasks receive it, regardless of topic; unrelated tasks do not. What you keep holds in this project, unless the person's settings keep new memory for every project. A rule is told, as written, to every worker and to the chat there; nothing enforces it. A decision is filed in one shape — "${DECISION_SHAPE}" — its numbers are what stop it being flipped later; one with no because is kept as a project fact. A defect the developer found in work that passed its checks is one to keep: once you know why the tests missed it, keep the case they must cover as a project fact ("coupon tests stack three types out of engine order") — every later tester reads it. NOT for: a question (answer it) · a task (delegate it) · what the state at this turn already says · a passing detail of one turn.`,
  // A model names the goal, as `delegate` does; its stored repo decides where the memory is kept.
  schema: proposalSchema.omit({ source: true, here: true, provenance: true }).extend({
    kind: filedKind.default('feedback'),
    onGoal: z.string().regex(/^g\d+$/u).optional().describe('the id of a goal the board lists that this instruction or reference belongs to; use kind task or reference'),
  }),
  permission: 'write',
  cost: 'io',
  // The curator's ack, as the composer's memory line gets it — one door (`memory/keep.ts`), and a tool row that
  // reads `kept m3 as a rule …` rather than the result's keys.
  handler: (input, ctx) => {
    let tags = input.tags;
    if (input.onGoal !== undefined) {
      if (input.kind !== 'task' && input.kind !== 'reference') return Promise.resolve(err('onGoal needs kind task or reference'));
      const goal = ctx.store.goal(input.onGoal);
      if (!goal.ok) return Promise.resolve(err(goal.error.message));
      if (goal.value === null || ctx.repo === '' || goal.value.repo !== ctx.repo) return Promise.resolve(err(`no goal ${input.onGoal} in this repo`));
      tags = [...tags.filter((t) => !t.startsWith('goal:')), `goal:${input.onGoal}`];
    }
    return Promise.resolve(toolOk(keep(ctx.curator, { ...input, tags, ...(input.onGoal === undefined ? {} : { here: true }), source: `turn:${ctx.turnId}`, provenance: 'chat' })));
  },
});
