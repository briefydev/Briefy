// A client's hello (scale step 6b): what it is, what it reads and what it wants to hear, said once on its connection
// — and what the daemon there can do back. A daemon older than the hello, or one that answers with none of it, can
// do nothing past wire 1: the client then listens and reads the board as every client did before.
import { helloResult, WIRE, type HelloResult } from '../core/hello.js';
import type { Client } from '../ui/client.js';

type Saying = { readonly client: string; readonly capabilities: readonly string[]; readonly topics?: readonly string[] };

/** The daemon's whole answer to this connection's hello — its build, and what it can do — or null where it gave none. */
export const hello = async (client: Pick<Client, 'call'>, o: Saying): Promise<HelloResult | null> => {
  const said = await client.call('hello', { wire: WIRE, client: o.client, capabilities: o.capabilities, ...(o.topics === undefined ? {} : { topics: o.topics }) });
  const answer = said.ok ? helloResult.safeParse(said.value) : null;
  return answer?.success === true ? answer.data : null;
};

export const greet = async (client: Pick<Client, 'call'>, o: Saying): Promise<readonly string[]> => (await hello(client, o))?.capabilities ?? [];
