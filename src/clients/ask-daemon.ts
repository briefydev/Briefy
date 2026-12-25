// One question to the daemon on this home's socket, from a command that starts none: asked, answered and closed.
import { paths } from '../core/paths.js';
import type { Result } from '../core/result.js';
import { connect } from '../ui/client.js';

/** What the running daemon answers, or why there is no answer: none runs, or it is too old to know the method. */
export const askDaemon = async (method: string, params?: unknown, socket: string = paths.socket): Promise<Result<unknown, string>> => {
  const client = await connect(socket);
  if (!client.ok) return client;
  const said = await client.value.call(method, params);
  client.value.close();
  return said;
};
