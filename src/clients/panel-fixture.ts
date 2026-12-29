// A client of the daemon by script, for the panel's tests and its pictures: every call kept, answered from `answers`, a
// promise there once it settles; events on a bus of the test's own.
import { namedModels } from '../providers/acp-names.js';
import { createBus, type Stamped } from '../core/events.js';
import { err, tryCatch, type Result } from '../core/result.js';
import type { FrontListResult } from '../core/rpc.js';
import type { Client } from '../ui/client.js';

type Call = { readonly method: string; readonly params: unknown };
export type ScriptedClient = { readonly client: Client; readonly calls: readonly Call[]; readonly emit: (e: Stamped) => void; readonly closed: () => boolean };

export const scriptedClient = (answers: Readonly<Record<string, unknown>>): ScriptedClient => {
  const calls: Call[] = [];
  const bus = createBus();
  let closed = false;
  const answer = async (method: string): Promise<Result<unknown, string>> => {
    if (!(method in answers)) return err(`unknown method: ${method}`);
    const said = await tryCatch(() => Promise.resolve(answers[method]));
    return said.ok ? said : err(said.error.message);
  };
  const client: Client = {
    call: (method, params) => (calls.push({ method, params }), answer(method)),
    attach: () => undefined,
    onEvent: (l) => bus.subscribe(l),
    close: () => void (closed = true),
  };
  return { client, calls, emit: (e) => bus.emit(e), closed: () => closed };
};

/** One row of the list, on a plan unless said otherwise. */
const PLAN = { mark: '', quota: 'plan' as const, priced: true, selected: false };
const row = (id: string, short: string) => ({ ...PLAN, id, model: short, short });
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

const NAMES = ['opus-5-6', 'fable-5-2', 'sonnet-5-6', 'haiku-5-5', 'opus-5-5', 'fable-5-1', 'sonnet-5-5', 'opus-5', 'fable-5', 'sonnet-5', 'haiku-5', 'opus-4-8', 'sonnet-4-8', 'opus-4-6'];
const LONG = 'a-model-with-a-very-long-name-that-goes-on';
/** Models by the ids a CLI gives them, with their settings in them. */
export const BY_ID = ['grok-4.7[context=256k,reasoning_effort=medium,fast=false]', 'grok-4.6[effort=medium,fast=false]', 'composer-2.5[fast=false]', 'grok-4.5[effort=medium,fast=false]'];
/** The same with rows of one name among them. */
export const TWINS = ['grok-4.7[context=256k,reasoning_effort=medium,fast=false]', 'grok-4.7[context=1m,reasoning_effort=high,fast=true]', 'composer-2.5[fast=false]', 'composer-2.5[fast=true]', `${LONG}[fast=false]`, `${LONG}[fast=true]`];
/** Models beyond those: one with a long name. */
export const LONG_NAMED = [...BY_ID, LONG];
/** An agent that is signed out, and models a key pays for. */
const OTHERS: FrontListResult['fronts'] = [
  { ...row('acp:copilot', 'Copilot · installed CLI'), model: 'default', login: { signedIn: false, billing: null, plan: null } },
  { ...row('openai:gpt-6-luna', 'gpt-6-luna'), quota: 'api' }, { ...row('openai:gpt-5.6-luna', 'gpt-5.6-luna'), quota: 'api', priced: false },
];
/** The list of a machine in use: an agent with many models, one that has told none where it is `on`, one with a few, a
 *  model of the machine's own, and with `others` an agent signed out and a key. */
export const fullList = (on: string, { ids = BY_ID, others = false }: { readonly ids?: readonly string[]; readonly others?: boolean } = {}): FrontListResult => {
  const ready = (plan: string) => ({ login: { signedIn: true, billing: 'plan' as const, plan } }), own = { login: { signedIn: null, billing: null, plan: null } };
  const held = (agent: string, names: readonly string[]) => names.map((name) => row(`${agent}:${name}`, name));
  return {
    chosen: true, roles: [],
    fronts: [
      { ...row('acme:cli', 'Acme Code · installed CLI'), model: 'default', ...ready('Max') },
      { ...row('codex-native-thread:cli', 'Codex · installed CLI'), model: 'default', ...ready('ChatGPT') },
      { ...row('acp:cursor', 'Cursor · installed CLI'), model: 'default', ...own },
      ...held('acme', NAMES),
      // Known only once it has answered.
      ...(on === 'codex-native-thread:cli' ? [] : held('codex-native-thread', ['gpt-6-luna', 'gpt-5.6-luna'])),
      ...[...namedModels(ids, {})].map(([id, { name, apart }]) => ({ ...row(`acp:cursor:${id}`, name), model: id, ...(apart === '' ? {} : { apart }) })),
      { ...row('ollama:qwen3:8b', 'qwen3:8b'), quota: 'local' as const },
      ...(others ? OTHERS : []),
    ].map((f) => ({ ...f, selected: f.id === on })),
  };
};
