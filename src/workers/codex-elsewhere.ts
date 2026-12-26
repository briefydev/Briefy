// A sandboxed Codex that ran on another model provider than the one Briefy started it on: the settings of an administrator or of
// an account decide it over Briefy's. Its failed turn then says whose sign-in it had none of.
import { join } from 'node:path';
import { z } from 'zod';
import { tryCatch } from '../core/result.js';
import { recordOf } from '../core/schema.js';
import { ownSignIn } from './codex-copy.js';
import { firstLine, rollout } from './codex-usage.js';
import { CONFIG } from './codex-own.js';
import { wholeWritten } from './jail-written.js';

/** A session's first record names the provider it began on. */
const began = z.object({ type: z.literal('session_meta'), payload: z.object({ model_provider: z.string().min(1) }) });

/** What a failed turn is told, for a session that began in this home: null where it ran on `startedOn`, or where the settings
 *  Codex reads there hold the sign-in. */
export const elsewhereSaid = async ({ home, session, startedOn, system }: { readonly home: string | null; readonly session: string | null; readonly startedOn: string | null; /** Where an administrator's files are. */ readonly system?: string }): Promise<string | null> => {
  const file = home === null || startedOn === null ? null : await rollout(home, session);
  if (home === null || file === null) return null;
  const on = began.safeParse(recordOf(await firstLine(file))).data?.payload.model_provider;
  if (on === undefined || on === startedOn) return null;
  const copy = await tryCatch(() => wholeWritten(join(home, CONFIG)));
  if (await ownSignIn(copy.ok ? copy.value.toString('utf8') : '', on, system)) return null;
  return `This computer’s Codex settings put it on the model provider \`${on}\`, and your sign-in to that provider is not carried into Briefy’s sandbox.`;
};
