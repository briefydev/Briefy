import type { Role } from '../core/roles.js';
import type { FrontListResult } from '../core/rpc.js';
import { spawns } from '../harness/roles.js';
import { runsNoWorker } from '../workers/adapter.js';
import { keyOffers, localOffered, type PickerList } from './derive.js';
import { cliRowOf, currentOf, rowName } from './screens/model-words.js';

/** A terminal may deliver the search opener and its first words in one read. */
export const searchAfterSlash = (c: { readonly input: string; readonly key: { readonly ctrl: boolean; readonly meta: boolean } }): string | null =>
  c.input.startsWith('/') && !c.key.ctrl && !c.key.meta && !/\p{Cc}/u.test(c.input) ? c.input.slice(1) : null;

/** **One installed CLI's models at a time** (the owner, 2026-11-23, on choosing one CLI and still being offered
 *  another's models: "why?"): the models listed under the CLIs are those of the CLI the role is on now, so choosing
 *  another CLI's row is what lists its models. A CLI whose own row cannot stand for this role (`chat only`) keeps its
 *  models listed: they are the only way to it. Null for a row that is not such a model. */
const closedModel = (list: FrontListResult, role: Role): ((f: FrontListResult['fronts'][number]) => boolean) => {
  const row = list.roles.find((r) => r.role === role);
  const open = cliRowOf(list.fronts.find((x) => currentOf(x, role, row).current)?.id ?? '');
  const clis = new Set(list.fronts.filter((x) => x.id === cliRowOf(x.id) && !(spawns(role) && runsNoWorker(x.id))).map((x) => x.id));
  return (f) => f.id !== cliRowOf(f.id) && clis.has(cliRowOf(f.id)) && cliRowOf(f.id) !== open;
};

/** **A row that cannot be chosen for this role is not listed** (the third walk: the worker's tab listed `Codex · chat
 *  only`, `Cursor · chat only`, `Copilot · chat only`, each refused if picked — `choices.ts`, "runs no worker"). A CLI that
 *  opens only as your own agent is the chat's, and its models, where it has any, stay listed. The row a role stands on
 *  now is kept whatever it is, so the tick still says where it is. The other way round, a row that only runs tasks is
 *  never the chat's. */
const unfit = (list: FrontListResult, role: Role): ((f: FrontListResult['fronts'][number]) => boolean) => {
  if (!spawns(role)) return (f) => f.taskOnly !== undefined;
  const row = list.roles.find((r) => r.role === role);
  return (f) => runsNoWorker(f.id) && !currentOf(f, role, row).current;
};

const NAMES = new Intl.ListFormat('en', { type: 'conjunction' });
/** The installed CLIs a role that runs tasks does not list, in one line, or ''. One with a task row of its own (Codex) is
 *  listed under that, so it is left out. */
export const chatOnlySaid = (list: FrontListResult, role: Role): string => {
  if (!spawns(role)) return '';
  const cannot = unfit(list, role), own = new Set(list.fronts.filter((f) => f.taskOnly !== undefined).map(rowName));
  const names = list.fronts.filter((f) => f.id === cliRowOf(f.id) && cannot(f) && !own.has(rowName(f))).map(rowName);
  return names.length === 0 ? '' : `${NAMES.format(names)} ${names.length === 1 ? 'answers' : 'answer'} the chat only`;
};

/** Visible rows retain their original indexes, so filtering never changes which model a click chooses. With `role`
 *  and no search, another CLI's models are not listed (`closedModel`); a search reads every row — but never one the
 *  role cannot run on (`unfit`). */
export const searchedPicker = (list: FrontListResult, query: string | null | undefined, role?: Role): { readonly list: PickerList; readonly indexes: readonly number[] } => {
  const words = (query ?? '').toLowerCase().split(/\s+/u).filter(Boolean);
  const shut = role === undefined || words.length > 0 ? (): boolean => false : closedModel(list, role);
  const cannot = role === undefined ? (): boolean => false : unfit(list, role);
  const closed = (f: FrontListResult['fronts'][number]): boolean => shut(f) || cannot(f);
  const matches = (text: string): boolean => words.every((word) => text.toLowerCase().includes(word));
  const fronts = list.fronts.flatMap((f, i) => !closed(f) && matches(`${f.id} ${f.model} ${f.short} ${f.paid ?? f.quota}`) ? [{ f, i }] : []);
  const keys = keyOffers(list).flatMap((k, i) => matches(`${k.name} ${k.vendor} api key`) ? [{ k, i: list.fronts.length + i }] : []);
  // Only for a role that chats: a model on this machine runs no worker.
  const local = localOffered(list) && (role === undefined || !spawns(role)) && matches('ollama local model on this machine');
  return { list: { ...list, fronts: fronts.map((x) => x.f), keys: keys.map((x) => x.k), local }, indexes: [...fronts.map((x) => x.i), ...keys.map((x) => x.i), ...(local ? [list.fronts.length + keyOffers(list).length] : [])] };
};
