// What a Codex process says it is signed in with, and who pays for the chat's turns on it.
import { z } from 'zod';
import { onAbort } from '../core/abort.js';
import { ok, type Result } from '../core/result.js';
import { inTime, type AppServer } from './codex-app.js';
import { costUsd } from './models.js';
import type { Billed } from './types.js';

const login = z.object({ account: z.object({ type: z.string() }) });
export const PLAN = 'chatgpt', KEY = 'apiKey';
/** The kind of login of a process, or undefined where Codex names none. */
export const loginOf = async (server: AppServer): Promise<string | undefined> => {
  const account = await server.call('account/read', { refreshToken: false });
  return account.ok ? login.safeParse(account.value).data?.account.type : undefined;
};

/** What a turn of the installed Codex is booked under where an API key pays for it: its row's own path is the plan's. */
export const CODEX_ON_KEY = 'codex-native-key';
/** How long a turn waits for the answer: Codex reads it from its own memory. */
const LOGIN_S = 2;
/** The row on the CLI's default model names none; the turn's end says which one ran. */
const NAMELESS = 'default';

/** **Who pays for a turn on `model`**, asked of the process that runs it, so a new sign-in counts from the next turn. A
 *  login Codex does not name in time is no key: its turns have no known price, and count toward no limit. */
export const billedOn = async (connect: () => Promise<Result<AppServer, string>>, model: string, signal?: AbortSignal): Promise<Billed | null> => {
  const stopped = Promise.withResolvers<undefined>(), off = onAbort(signal, () => { stopped.resolve(undefined); });
  const asked = async (): Promise<string | undefined> => {
    const server = await connect();
    if (!server.ok) return undefined;
    const said = await inTime(LOGIN_S, loginOf(server.value).then(ok));
    return said.ok ? said.value : undefined;
  };
  const type = await Promise.race([asked(), stopped.promise]);
  off();
  if (type === PLAN) return null;
  if (type !== KEY) return { cost: () => null };
  return { path: `${CODEX_ON_KEY}:cli`, cost: (usage, ran = model) => (ran === NAMELESS ? null : costUsd(ran, usage)) };
};
