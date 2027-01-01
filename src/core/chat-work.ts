// The work the chat's CLI runs in the background, past the answer of the turn that started it.
import { z } from 'zod';

/** One piece of it, as the CLI lists it: `kind` is the CLI's own task type, `line` its own description on one line,
 *  `since` when Briefy first heard of it. */
export const cliTaskSchema = z.object({ id: z.string(), kind: z.string(), line: z.string(), since: z.number() });
export type CliTask = z.infer<typeof cliTaskSchema>;
