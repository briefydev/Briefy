// What a line's turn answers off the wire (R25: a client parses, it never invents): its words, and the task the line
// set going. One reading for every client that sends a line and acts on what it filed — `briefy say` and `briefy mcp`
// wait on it, and `+`'s dialog binds the tab it opened to it (row 41) — because with lines waiting their turn in the
// daemon, the `task.created` a client hears while its line waits can be the line ahead's.
import { randomUUID } from 'node:crypto';
import { WAIT } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { LINE_UNKNOWN, turnResult } from '../core/rpc.js';
import { DISCONNECTED, LOST, type Client } from './client.js';
import type { SentImage, TabContext } from '../browser/protocol.js';

/** The line sent once under its own ref, and its answer asked for again on every socket `back` opens while the one
 *  before died under it with its daemon alive. */
const rejoined = async (client: Pick<Client, 'call'>, params: { readonly ref?: string }, back: () => Promise<string | null>): Promise<Result<unknown, string>> => {
  const ref = params.ref ?? randomUUID();
  let r = await client.call('turn.run', { ...params, ref });
  for (let tries = 0; !r.ok && r.error.startsWith(DISCONNECTED) && r.error !== LOST && tries < WAIT.tries; tries += 1) {
    const why = await back();
    if (why !== null) r = err(`${DISCONNECTED}: ${why}`);
    else {
      r = await client.call('turn.join', { ref });
      if (!r.ok && r.error === LINE_UNKNOWN) return err(`${DISCONNECTED}: ${LINE_UNKNOWN}`);
    }
  }
  return r;
};

/** What a line set going: the last of its tasks, as the one to wait on always was — and, where the
 *  daemon says a wait is on several (`harness/turn-filed.ts`), those. An older daemon says none. */
export type Going = { readonly task: string | null; readonly tasks?: readonly string[] };
export const goingOf = (filed: readonly string[], goal: string | null | undefined, tasks: readonly string[] | undefined): Going => ({ task: filed.at(-1) ?? goal ?? null, ...(tasks === undefined ? {} : { tasks }) });

type TurnReply = { readonly text: string } & Going;

const turnReply = (raw: unknown, heard: readonly string[], via: 'say' | 'mcp' | undefined): TurnReply => {
  const answer = turnResult.safeParse(raw).data;
  const filed = answer?.filed ?? heard;
  const goal = via === undefined ? null : answer?.goal;
  return { text: answer?.text ?? '', ...goingOf(filed, goal, answer?.tasks) };
};

/** The line's turn, and the task it set going — as the daemon names it in its answer. Only an older daemon names
 *  none; then it is read off the events that came while the line ran, listened for from before it goes out, because
 *  the daemon says `task.created` before it answers the turn. `kind: 'task'` is `+`'s: the line is work, whatever
 *  the router would have read it as (`core/rpc.ts turnParams`).
 *
 *  `back` opens the socket again (null) or says why it could not: given, the line goes out under a name of its own,
 *  and a socket that dies under it while its daemon lives is opened again and asks for that line's answer
 *  (`turn.join`) — never sends the line twice, so the daemon runs it once (`harness/turn-join.ts`). A daemon gone
 *  (`LOST`), one that came back not knowing the line (a daemon started since), or still out of reach after
 *  `WAIT.tries`, is the disconnect it always was. */
export const runTurn = async (client: Pick<Client, 'call' | 'onEvent'>, params: { readonly input: string; readonly kind?: 'task'; readonly via?: 'say' | 'mcp'; readonly context?: TabContext; /** The caller's own name for the line (`briefy say --request-id`): sent again under it, it is answered, never run twice. */ readonly ref?: string; readonly images?: readonly SentImage[] }, back?: () => Promise<string | null>): Promise<Result<TurnReply, string>> => {
  const owned = { ...params, toolOwner: randomUUID() };
  const heard: string[] = [];
  const off = client.onEvent((e) => {
    if (e.type === 'task.created') heard.push(e.taskId);
  });
  const r = back === undefined ? await client.call('turn.run', owned) : await rejoined(client, owned, back);
  off();
  return r.ok ? ok(turnReply(r.value, heard, params.via)) : r;
};
