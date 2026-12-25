// The door every switch comes through (task row 50): `s` on a row, `/switch`, the phone. It finds the adapter among
// what this task can move to — a worker's adapters, or the CLIs a room opens on — and checks the model and the effort
// against what their provider said (`catalog.ts factsOf`), so a typo is answered with the choices, never a dead worker.
import { err, ok, orError, type Result } from '../core/result.js'; import { unlessCut } from '../core/cut-off.js';
import type { SwitchTo } from '../core/rpc.js';
import { factsOf } from '../providers/catalog.js';
import { choosing } from '../providers/choosing.js';
import { cliFace, keyNote, paysFor } from '../providers/index.js';
import { planElsewhere } from '../providers/logins.js';
import { bareModel, shortOf } from '../providers/models.js';
import { asAdapterId, type AdapterId, type WorkerAdapter } from '../workers/adapter.js';
import type { TaskControls } from '../tools/types.js';
import type { Workers } from './booted.js';
import type { RoomWay } from './room-login.js';
import type { RoomCliOffer, Rooms } from './rooms-api.js';

/** What the door reads of the workers: an agent's rooms — whether a task is one, its CLIs, where each stands on a login,
 *  the gate — the runner's switch, and a worker's offers. */
type Moving = { readonly rooms: Pick<Rooms, 'has' | 'clis' | 'ways' | 'gate'>; readonly runner: Pick<NonNullable<Workers>['runner'], 'switch'>; readonly offers: () => readonly RoomCliOffer[] } | null;

/** Each adapter with its models, each with the efforts its provider said it takes — the `+` form's shape. */
export const offersOf = (adapters: readonly WorkerAdapter[]): readonly RoomCliOffer[] =>
  adapters.map((a) => ({ id: a.capability.id, paid: paysFor(a.capability.id), models: a.capability.models.map((model) => ({ model, efforts: [...(factsOf(model)?.efforts ?? [])] })) }));

const listed = (names: readonly string[]): string => names.join(' · ');

/** The offered model `to` names, by its full or bare name; undefined where it names none or one not offered. */
const offered = (offer: RoomCliOffer, model: string | undefined): string | undefined =>
  model === undefined ? undefined : offer.models.find((m) => m.model === model || bareModel(m.model) === bareModel(model))?.model;

/** Why `effort` is not a level `model` takes, or null where it is — or where its provider has not said. Read off the
 *  provider's facts and not the offer: an offer's empty list is also a model nobody has described yet. */
const effortRefused = (model: string | undefined, effort: string | undefined): string | null => {
  if (model === undefined || effort === undefined || effort === '') return null;
  const efforts = factsOf(model)?.efforts;
  if (efforts === undefined || efforts.includes(effort)) return null;
  return efforts.length === 0 ? `${shortOf(model)} takes no effort level` : `${shortOf(model)} takes ${listed(efforts)} — not ${effort}`;
};

/** Why `to` cannot be what `offer` takes, or null where it can. A model off the list is still taken where the list is
 *  empty — a CLI that names none starts on its own. */
const refusedBy = (offer: RoomCliOffer, to: SwitchTo): string | null => {
  const model = offered(offer, to.model);
  if (to.model !== undefined && offer.models.length > 0 && model === undefined) return `${offer.id} has no model ${to.model} — ${listed(offer.models.map((m) => shortOf(m.model)))}`;
  return effortRefused(model ?? to.model, to.effort);
};

/** Why an agent's switch waits on its CLI's login, in words — where no client ran its sign-in for you (`/switch`, the
 *  phone): the OK on your plan it runs on, its own login, or the key its agents run on (task row 113). */
const waitWords = (cli: AdapterId, way: RoomWay): string => {
  const { name } = cliFace(cli);
  if (way.login === 'key') return `${name} runs on a key here — /drive login ${cli} gives its agents one, or the switch form on the agent's row takes it`;
  const plan = way.signIn?.plan;
  return plan === undefined ? `${name} isn't signed in on this machine — the switch form on the agent's row signs it in first` : planElsewhere(name, plan);
};

export const switchDoor = (workers: Moving, noPool: string): Pick<TaskControls, 'switch' | 'switchOffers' | 'switchWays' | 'switchGate'> => {
  const offers = (taskId: string): readonly RoomCliOffer[] => (workers === null ? [] : workers.rooms.has(taskId) ? workers.rooms.clis() : workers.offers());
  /** Where `cli` stands on a login for this task's switch (task row 113): an agent's CLI as a room's opening asks it — a
   *  key typed in the form kept first (`rooms.gate`); any other task's, offered only once it can run (`booted.ts`). */
  const gate = (taskId: string, cli: string, key?: string): Promise<Result<RoomWay | null, string>> => {
    const adapter = asAdapterId(cli);
    return workers === null || adapter === null || !workers.rooms.has(taskId) ? Promise.resolve(ok(null)) : workers.rooms.gate(adapter, key, taskId);
  };
  return {
    switchOffers: offers,
    // An agent's CLIs as `+` offers them, each with where it stands on a login, so the form asks before the switch.
    switchWays: (taskId) => (workers?.rooms.has(taskId) === true ? workers.rooms.ways(taskId) : Promise.resolve(offers(taskId))),
    switchGate: gate,
    switch: async (taskId, to, off): Promise<Result<string, string>> => {
      if (workers === null) return err(noPool);
      const all = offers(taskId);
      const offer = all.find((o) => o.id === to.adapter);
      if (offer === undefined) return err(`no ${to.adapter} here — ${listed(all.map((o) => o.id))}`);
      const refused = refusedBy(offer, to);
      if (refused !== null) return err(refused);
      // Never onto a CLI with no login to run on: its calls would all be refused (the owner's 403, task row 113).
      const waits = await gate(taskId, offer.id);
      if (!waits.ok) return waits;
      if (waits.value !== null) return err(waitWords(offer.id, waits.value));
      const moved = await unlessCut(off, () => workers.runner.switch(taskId, { ...to, adapter: offer.id }, off));
      return moved.ok ? ok(`${moved.value}${keyNote(offer.paid)}`) : moved;
    },
  };
};

/** Words that are an effort level, as some provider says them; `default` is the dial's again. */
const EFFORT_WORDS: ReadonlySet<string> = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'default']);

/** `<adapter>`, `<adapter>:<model>`, or a model alone by its full, bare or short name: the CLI the task is `on` where
 *  that offers it, else every CLI that does. */
const targetsOf = (offers: readonly RoomCliOffer[], word: string, on: string): readonly { readonly adapter: string; readonly model?: string }[] => {
  const [head = '', ...tail] = word.split(':');
  if (tail.length > 0 && offers.some((o) => o.id === head)) return [{ adapter: head, model: tail.join(':') }];
  if (offers.some((o) => o.id === word)) return [{ adapter: word }];
  const hits = offers.flatMap((o) => o.models.filter((m) => m.model === word || bareModel(m.model) === bareModel(word) || shortOf(m.model) === word).slice(0, 1).map((m) => ({ adapter: o.id, model: m.model })));
  return hits.some((h) => h.adapter === on) ? hits.filter((h) => h.adapter === on) : hits;
};

/** What `/switch #N` alone says: where the task can go. */
const choices = (taskId: string, offers: readonly RoomCliOffer[]): string =>
  [`/switch #${taskId} <model|cli> [effort] [a line for it] — moves it, live on its session where it can:`, ...offers.map((o) => `  ${o.id}: ${o.models.length === 0 ? 'its own model' : listed(o.models.map((m) => shortOf(m.model)))}`)].join('\n');

/** Where `/switch`'s words sit: the task, the target, then an effort or the line. */
const WORD = { task: 0, target: 1, effort: 2 } as const;

/** The effort word, if the words after the target start with one — `default` is the dial's again — and the line after. */
const effortAndLine = (rest: readonly string[]): { readonly effort?: string; readonly note?: string } => {
  const first = rest[0] ?? '';
  const level = EFFORT_WORDS.has(first) ? (first === 'default' ? '' : first) : undefined;
  const note = rest.slice(level === undefined ? 0 : 1).join(' ');
  return { ...(level === undefined ? {} : { effort: level }), ...(note === '' ? {} : { note }) };
};

/** `/switch <task> <model|cli|cli:model> [effort] [words…]` (row 50). `on`: the CLI a task runs on. */
export const switchSaid = async (tasks: Pick<TaskControls, 'switch' | 'switchOffers'>, words: readonly string[], on: (taskId: string) => string): Promise<string> => {
  const taskId = (words[WORD.task] ?? '').replace(/^#/u, ''), said = words[WORD.target], rest = words.slice(WORD.effort);
  if (taskId === '') return '/switch <task> <model|cli> [effort] [a line for it]';
  const offers = tasks.switchOffers(taskId);
  if (said === undefined) return choices(taskId, offers);
  const targets = targetsOf(offers, said, on(taskId)), [target] = targets;
  if (target === undefined) return `no model or CLI called ${said} — ${choices(taskId, offers)}`;
  const routes = targets.map((t) => ({ id: `${t.adapter}:${t.model ?? ''}`, pays: offers.find((o) => o.id === t.adapter)?.paid }));
  const list = choosing(said, routes, ['/switch', taskId, '<id>', ...rest].join(' '));
  return list ?? orError(await tasks.switch(taskId, { ...target, ...effortAndLine(rest) }));
};
