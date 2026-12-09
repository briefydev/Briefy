// Replayed answers do not restore conversation history: the session owns it independently.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { Filing } from './front-lane.js';
import type { TurnResult } from './turn.js';

const filedAnswer = z.object({ text: z.string(), filed: z.array(z.string()), tasks: z.array(z.string()).optional() });
/** Absent, not undefined, where a line set one task going. */
const several = (tasks: readonly string[] | undefined): Pick<Filing, 'tasks'> => (tasks === undefined ? {} : { tasks });
const completed = filedAnswer.extend({
  finish: z.enum(['stop', 'length', 'tool', 'unknown']),
  usage: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), cacheKnown: z.literal(false).optional() }),
  ttftMs: z.number().nullable(), totalMs: z.number(), held: z.number().optional(),
});
export const frontRequestAnswer = (value: unknown, options: { readonly cut: boolean }): Result<TurnResult & Filing, string> => {
  if (options.cut) {
    // Cut-filed legacy records have no measured turn totals. These placeholders are not usage settlement.
    const parsed = filedAnswer.omit({ tasks: true }).safeParse(value);
    return parsed.success ? ok({ ...parsed.data, finish: 'unknown', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheKnown: false }, messages: [], ttftMs: null, totalMs: 0 }) : err('the saved cut request answer could not be read');
  }
  const parsed = completed.safeParse(value);
  if (!parsed.success) return err('the saved request answer could not be read; it will not be run again');
  const { held, usage, tasks, ...rest } = parsed.data;
  const { cacheKnown, ...tokens } = usage;
  return ok({ ...rest, ...several(tasks), usage: { ...tokens, ...(cacheKnown === undefined ? {} : { cacheKnown }) }, messages: [], ...(held === undefined ? {} : { held }) });
};

/** The established RPC/receipt projection: conversation and tool messages stay in the session. */
export const frontRequestValue = (value: TurnResult & Filing): Omit<TurnResult & Filing, 'messages' | 'held'> => ({
  text: value.text, finish: value.finish, usage: value.usage, ttftMs: value.ttftMs, totalMs: value.totalMs, filed: value.filed, ...several(value.tasks),
});
