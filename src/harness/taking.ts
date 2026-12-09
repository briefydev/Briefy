// How the daemon's handlers take their params (`handlers.ts`): split out with the agents' own (`room-handlers.ts`, task
// row 113), so every file of handlers takes them one way (R7).
import type { z } from 'zod';
import { err, type Result } from '../core/result.js';

/** `signal` is the caller's connection, over once it hangs up (`serve.ts`): a call still waiting then — a line in
 *  the front's lane — has nobody to answer. Absent where nothing can hang up: the relay's, a test's. */
export type Handler = (params: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;

/** A handler whose params must have a shape: it runs on what parsed, or answers what it needed. */
export const taking = <S extends z.ZodType>(schema: S, needs: string, run: (p: z.infer<S>) => Result<unknown, string> | Promise<Result<unknown, string>>): Handler => (params) => {
  const p = schema.safeParse(params);
  return Promise.resolve(p.success ? run(p.data) : err(needs));
};
