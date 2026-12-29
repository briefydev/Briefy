// A client of the daemon by script, for the panel's tests and its pictures: every call kept, answered from `answers`, a
// promise there once it settles; events on a bus of the test's own.
import { createBus, type Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { FrontListResult } from '../core/rpc.js';
import type { Client } from '../ui/client.js';

type Call = { readonly method: string; readonly params: unknown };
export type ScriptedClient = { readonly client: Client; readonly calls: readonly Call[]; readonly emit: (e: Stamped) => void; readonly closed: () => boolean };

export const scriptedClient = (answers: Readonly<Record<string, unknown>>): ScriptedClient => {
  const calls: Call[] = [];
  const bus = createBus();
  let closed = false;
  const answer = async (method: string): Promise<Result<unknown, string>> => (method in answers ? ok(await answers[method]) : err(`unknown method: ${method}`));
  const client: Client = {
    call: (method, params) => (calls.push({ method, params }), answer(method)),
    attach: () => undefined,
    onEvent: (l) => bus.subscribe(l),
    close: () => void (closed = true),
  };
  return { client, calls, emit: (e) => bus.emit(e), closed: () => closed };
};

const row = (id: string, short: string) => ({ id, model: short, short, mark: '', quota: 'plan' as const, priced: true, selected: false });
/** What the chat can be on, with the row `on` answering: two installed CLIs with models of their own, one signed out, a key's
 *  model, and a row that only runs tasks. */
export const modelList = (on: string): FrontListResult => ({
  chosen: true, roles: [],
  fronts: [
    { ...row('acme:cli', 'Acme · installed CLI'), login: { signedIn: true, billing: 'plan' as const, plan: 'Max' } },
    { ...row('acp:cursor', 'Cursor · installed CLI'), login: { signedIn: null, billing: null, plan: null } },
    { ...row('acp:copilot', 'Copilot · installed CLI'), login: { signedIn: false, billing: null, plan: null } },
    row('acme:big-1', 'big-1'),
    row('acp:cursor:a-model-with-a-very-long-name', 'a-model-with-a-very-long-name-that-goes-on'),
    { ...row('openai:gpt-b', 'gpt-b'), quota: 'api' as const },
    { ...row('codex-thread:cli', 'Codex'), taskOnly: 'ready' as const },
  ].map((f) => ({ ...f, selected: f.id === on })),
});
