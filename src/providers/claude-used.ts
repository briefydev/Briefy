// What one turn of the chat's CLI used: in all, and what of it ran on models beside the chat's own.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Answered } from './claude-compacted.js';
import { modelUsageDelta, vendorUsage, type ModelShare, type ModelTotals, type StreamEvent, type Usage } from './types.js';

type Result = Extract<SDKMessage, { type: 'result' }>;

/** Its sub-agents' models, and any the CLI asks small things of. None where it lists no `main`, whose part could then
 *  not be told from theirs. */
const othersIn = (now: ModelTotals, main: string, before: ModelTotals): readonly ModelShare[] => {
  // The CLI lists a model by its long window too: `name[1m]`.
  const own = (name: string): boolean => name === main || name.startsWith(`${main}[`), all = Object.entries(now);
  if (!all.some(([name]) => own(name))) return [];
  return all.filter(([name]) => !own(name)).map(([model, sum]) => ({ model, usage: vendorUsage(modelUsageDelta({ [model]: sum }, before)).usage }))
    .filter(({ usage: u }) => u.input + u.output + u.cacheRead + u.cacheWrite > 0);
};

/** `before`: the CLI's running totals already booked; without them only the result's own usage is known, which covers the
 *  main loop alone. */
export const usedIn = (m: Result, main: string | undefined, before?: ModelTotals): { readonly usage: Usage; readonly others?: readonly ModelShare[] } => {
  if (before === undefined) return { usage: vendorUsage(m.usage).usage };
  const usage = vendorUsage(modelUsageDelta(m.modelUsage, before)).usage, others = main === undefined ? [] : othersIn(m.modelUsage, main, before);
  return others.length === 0 ? { usage } : { usage, others };
};

/** What a turn used, and `alone`: said of one the CLI answered by itself, with no request (`named` is null, and it `wrote`).
 *  Such a turn can still bring tokens: what the CLI asked its model between two turns, as for the next line it suggests.
 *  They are that `model`'s, the one that answered last. */
export const turnUse = (m: Result, named: string | undefined, t: Answered, before?: ModelTotals): { readonly used: ReturnType<typeof usedIn>; readonly alone: { readonly requests?: 0 } & Pick<StreamEvent, 'usageObservation'> } => {
  if (named !== undefined || t.wrote !== true) return { used: usedIn(m, named, before), alone: {} };
  const used = usedIn(m, t.model, before);
  return { used, alone: { requests: 0, ...(t.model === undefined ? {} : { usageObservation: { ...used, completeness: 'complete', terminal: true, model: t.model } }) } };
};
