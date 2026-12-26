// A client of the daemon by script, for the panel's tests and its pictures: every call kept, answered from `answers`;
// events on a bus of the test's own.
import { createBus, type Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { Client } from '../ui/client.js';

type Call = { readonly method: string; readonly params: unknown };
export type ScriptedClient = { readonly client: Client; readonly calls: readonly Call[]; readonly emit: (e: Stamped) => void; readonly closed: () => boolean };

export const scriptedClient = (answers: Readonly<Record<string, unknown>>): ScriptedClient => {
  const calls: Call[] = [];
  const bus = createBus();
  let closed = false;
  const answer = (method: string): Result<unknown, string> => (method in answers ? ok(answers[method]) : err(`unknown method: ${method}`));
  const client: Client = {
    call: (method, params) => Promise.resolve((calls.push({ method, params }), answer(method))),
    attach: () => undefined,
    onEvent: (l) => bus.subscribe(l),
    close: () => void (closed = true),
  };
  return { client, calls, emit: (e) => bus.emit(e), closed: () => closed };
};
