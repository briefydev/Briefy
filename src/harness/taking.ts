// How every file of the daemon's handlers takes its params (`handlers.ts`, `room-handlers.ts`).
import type { z } from 'zod';
import type { Who } from '../core/hello.js';
import { err, type Result } from '../core/result.js';
import type { TerminalEnvironment } from '../workers/terminal-env.js';

/** `signal` is the caller's connection, over once it hangs up (`serve.ts`): a call still waiting then — a line in
 *  the front's lane — has nobody to answer. Absent where nothing can hang up: the relay's, a test's. `who` asks who is on
 *  that connection (`core/hello.ts whoOf`); absent where there is none, and nobody is taken for the person then.
 *  `terminal` gives the environment of the terminal there, and only of one checked to be at this machine (`here`). */
export type Asked = () => Promise<Who>;
export type Handler = (params: unknown, signal?: AbortSignal, who?: Asked, terminal?: () => Promise<TerminalEnvironment | undefined>) => Promise<Result<unknown, string>>;

/** A handler whose params must have a shape: it runs on what parsed, or answers what it needed. */
export const taking = <S extends z.ZodType>(schema: S, needs: string, run: (p: z.infer<S>, who?: Asked, terminal?: Parameters<Handler>[3], signal?: AbortSignal) => Result<unknown, string> | Promise<Result<unknown, string>>): Handler => (params, signal, who, terminal) => {
  const p = schema.safeParse(params);
  return Promise.resolve(p.success ? run(p.data, who, terminal, signal) : err(needs));
};
