// The window a model server runs a model at, as the server itself says it. A server added with `/model add` is asked at
// every door that names one; it answers its own and refuses the rest, so the answer, not the server's name, says which.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import { askJson, endpointsNow, lacks, ollamaLoaded, ollamaPs, ollamaSaid, ollamaServing, ollamaShow, ollamaWindow, readAs, tagged, type Answer, type AskOptions, type Endpoint } from './auth.js';
import { LLAMA_WORDS, LMSTUDIO_WORDS, OLLAMA_WORDS, UNNAMED_WORDS, VLLM_WORDS, type ModelServer, type ServedWindow, type WindowWords } from './local-window.js';

/** A server of yours may be across a network, where Ollama's loopback ceiling is too short. */
const ASK_MS = 1500;

/** vLLM's `/v1/models`: each model card's `max_model_len` (vllm entrypoints/openai/models/serving.py `ModelCard`). */
const vllmModels = z.object({ data: z.array(z.object({ id: z.string(), max_model_len: z.number().nullish() })) });
/** llama-server's `/props`: `default_generation_settings.n_ctx`, one slot's window; `?model=` routes it in router mode. */
const llamaProps = z.object({ default_generation_settings: z.object({ n_ctx: z.number() }) });
/** LM Studio's `/api/v1/models`: each loaded instance's `config.context_length`. The model's `max_context_length` is what
 *  it was trained on, not what it was loaded at, so it is never read as the window. */
const lmstudioModels = z.object({ models: z.array(z.object({ key: z.string(), loaded_instances: z.array(z.object({ id: z.string(), config: z.object({ context_length: z.number() }) })) })) });

/** One server as its doors are asked: `ask` may answer a door once for every model on it. */
type Server = { readonly base: string; readonly root: string; readonly ask: (url: string, sent?: unknown) => Promise<Answer | null> };
/** What a door said for one model: `lacks` where the server has no such door; else the window it named, null where it
 *  named none, and whether a later turn asks it again. */
type Said = 'lacks' | { readonly window: number | null; readonly again: boolean };
type Door = (s: Server, model: string) => Promise<Said>;

const positive = (k: number | null | undefined): number | null => (k !== null && k !== undefined && k > 0 ? k : null);

/** What a door said in `shape`, and the window `pick` reads from it. A door that did not answer with a success is asked
 *  again; one that answered in another shape is not this door, and `fixed` is one whose answer cannot change while the
 *  server runs. */
const asked = async <T>(at: Promise<Answer | null>, shape: z.ZodType<T>, pick: (said: T) => number | null | undefined, fixed = false): Promise<Said> => {
  const answer = await at;
  if (lacks(answer)) return 'lacks';
  const read = readAs(answer, shape);
  if (read === null) return { window: null, again: true };
  return read.said === null ? { window: null, again: false } : { window: positive(pick(read.said)), again: !fixed };
};

/** Fixed: vLLM sets each card's window as it starts (`--max-model-len`), and no other server's list names one. */
const vllmDoor: Door = (s, model) => asked(s.ask(`${s.base}/models`), vllmModels, (said) => said.data.find((m) => m.id === model)?.max_model_len, true);

/** `autoload=false`: a router asked of a model it has not loaded answers 400 rather than loading it (llama.cpp
 *  tools/server/server-models.cpp `router_validate_model`), so asking the window does not load every model. */
const llamaDoor: Door = (s, model) => asked(s.ask(`${s.root}/props?model=${encodeURIComponent(model)}&autoload=false`), llamaProps, (said) => said.default_generation_settings.n_ctx);

/** The smallest window any loaded instance of the model runs at: a request may land on any of them. */
const lmstudioDoor: Door = (s, model) => asked(s.ask(`${s.root}/api/v1/models`), lmstudioModels, (said) => {
  const windows = said.models.flatMap((m) => m.loaded_instances.filter((i) => m.key === model || i.id === model).map((i) => i.config.context_length));
  return windows.length === 0 ? null : Math.min(...windows);
});

/** `/api/show`'s fixed window, else the running model's from `/api/ps`. Only `/api/ps`, asked of the server, says
 *  whether it is Ollama: `/api/show` answers 404 for a model Ollama does not have (server/routes.go `ShowHandler`). */
const ollamaDoor: Door = async (s, model) => {
  const name = tagged(model);
  const running = await asked(s.ask(`${s.root}/api/ps`), ollamaPs, (said) => said.models?.find((m) => m.name === name)?.context_length);
  if (running === 'lacks') return 'lacks';
  const shown = await asked(s.ask(`${s.root}/api/show`, { model: name }), ollamaShow, (said) => said.serving_context_length);
  return shown !== 'lacks' && shown.window !== null ? shown : running;
};

type Entry = readonly [Door, WindowWords];
/** Each door with its server's fix, in the order a server answering more than one is believed. */
const DOORS: readonly Entry[] = [[vllmDoor, VLLM_WORDS], [llamaDoor, LLAMA_WORDS], [lmstudioDoor, LMSTUDIO_WORDS], [ollamaDoor, OLLAMA_WORDS]];

/** The server's root: its OpenAI-compatible base one level up (`…/v1` → `…`), where the other doors are. */
const rootOf = (base: string): string => new URL('..', `${base}/`).href.replace(/\/$/u, '');

/** A server whose doors are asked once while it stands: every model on it reads the same list. */
const serverOf = (e: Pick<Endpoint, 'url' | 'key'>): Server | null => {
  const root = attempt(() => rootOf(e.url));
  if (!root.ok) return null;
  const once = new Map<string, Promise<Answer | null>>();
  const ask = (url: string, sent?: unknown): Promise<Answer | null> => {
    const at = sent === undefined ? url : `${url} ${JSON.stringify(sent)}`;
    const o: AskOptions = { key: e.key, ms: ASK_MS, sent };
    const had = once.get(at) ?? askJson(url, o);
    once.set(at, had);
    return had;
  };
  return { base: e.url, root: root.value, ask };
};

/** The last window each server said for each model: one slow or failed answer is not a smaller window. */
const last = new Map<string, ServedWindow>();
const UNNAMED: ServedWindow = { window: null, words: UNNAMED_WORDS };
const keyOf = (s: Pick<Server, 'base'>, model: string): string => `${s.base} ${model}`;

/** The doors each server did not say it lacks when last asked at every door. */
const doorsOf = new Map<string, readonly Entry[]>();
/** The doors a chat turn asks again for each model on each server (`turnWindow`): its server's doors but those whose
 *  answer cannot change. A door that names no window yet stays, as a model loads later, and so does one that did not
 *  answer. */
const againOf = new Map<string, readonly Entry[]>();

/** One model's asking at `doors`: what it said, and the doors the server did not say it lacks. What each door said
 *  sets the doors a turn asks again for the model. */
type Asked = { readonly served: ServedWindow; readonly has: readonly Entry[] };

const askDoors = async (s: Server, model: string, doors: readonly Entry[]): Promise<Asked> => {
  const said = await Promise.all(doors.map(async (entry) => ({ entry, said: await entry[0](s, model) })));
  const heard = said.flatMap(({ entry, said: d }) => (d === 'lacks' ? [] : [{ entry, window: d.window, again: d.again }]));
  const found = heard.flatMap((d) => (d.window === null ? [] : [{ window: d.window, words: d.entry[1] }]))[0];
  if (found !== undefined) last.set(keyOf(s, model), found);
  againOf.set(keyOf(s, model), heard.filter((d) => d.again).map((d) => d.entry));
  return { served: last.get(keyOf(s, model)) ?? UNNAMED, has: heard.map((d) => d.entry) };
};

type Ask = (s: Server, model: string) => Promise<ServedWindow>;

/** `ask` on the server at `e`, or a window unnamed where its URL has no root to ask at. */
const onServer = async (e: Pick<Endpoint, 'url' | 'key'>, model: string, ask: Ask): Promise<ServedWindow> => {
  const s = serverOf(e);
  return s === null ? UNNAMED : ask(s, model);
};

/** Every door at once, remembering which the server has for the turns after. */
const learn: Ask = async (s, model) => {
  const asked = await askDoors(s, model, DOORS);
  doorsOf.set(s.base, asked.has);
  return asked.served;
};

/** The doors left to ask for the model, else the server's, else every door where it was not asked yet. */
const askAgain: Ask = async (s, model) => {
  const doors = againOf.get(keyOf(s, model)) ?? doorsOf.get(s.base);
  return doors === undefined ? learn(s, model) : (await askDoors(s, model, doors)).served;
};

/** **The window a server of yours runs `model` at**, asked at every door at once; null in the words of a server that
 *  names none, where the chat goes by the price list or its fixed thread size. What it learns sets the doors a turn
 *  asks. */
export const endpointWindow = (e: Pick<Endpoint, 'url' | 'key'>, model: string): Promise<ServedWindow> => onServer(e, model, learn);

/** **A server of yours as the chat goes by it.** After each chat turn its window is asked at `askAgain`'s doors: a turn
 *  does not wait on doors the server lacks, nor on one whose answer cannot change. The picker, the doctor and a failed
 *  request ask every door again. */
export const endpointServer = (e: Pick<Endpoint, 'url' | 'key'>): ModelServer => ({
  windowOf: (model, every) => onServer(e, model, every === true ? learn : askAgain),
  said: (model) => last.get(keyOf({ base: e.url }, model)) ?? UNNAMED,
});

/** Every model's window on one server: the first asked at every door, the rest only at the doors the server has, so a
 *  server of many models is not asked at doors it lacks once a model. */
const serverWindows = async (e: Endpoint, models: readonly string[]): Promise<readonly (readonly [string, number | null])[]> => {
  const s = serverOf(e);
  const [first, ...rest] = models;
  if (s === null || first === undefined) return models.map((m) => [m, null]);
  const head = await askDoors(s, first, DOORS);
  const tail = await Promise.all(rest.map(async (m) => [m, await askDoors(s, m, head.has)] as const));
  doorsOf.set(s.base, head.has);
  return [[first, head.served.window], ...tail.map(([m, a]) => [m, a.served.window] as const)];
};

/** The Ollama on this machine, its window read after an answer (`ollamaWindow`). */
export const ollamaServer: ModelServer = {
  windowOf: async (model) => ({ window: await ollamaWindow(model), words: OLLAMA_WORDS }),
  said: (model) => ({ window: ollamaSaid(model), words: OLLAMA_WORDS }),
  // Called, not held: `auth.ts` may still be loading when this is made.
  local: { named: (model) => tagged(model), loaded: (model) => ollamaLoaded(model) },
};

/** The server of yours a row `openai-compat:<name>:<model>` is on, among `endpoints`, and the model it names there. A
 *  name may hold a colon (`host:port`), so the longest name the row starts with is the one. */
export const endpointRow = (endpoints: readonly Endpoint[], id: string): { readonly endpoint: Endpoint; readonly model: string } | null => {
  const on = endpoints.filter((e) => id.startsWith(`openai-compat:${e.name}:`)).sort((a, b) => b.name.length - a.name.length)[0];
  return on === undefined ? null : { endpoint: on, model: id.slice(`openai-compat:${on.name}:`.length) };
};

type Row = { readonly id: string; readonly model: string };

/** Each model server row's window, by the row's id — a local model's as Ollama will serve it, a server of yours as it
 *  says — null where the server names none: what the picker says beside it. */
export const servedWindows = async (rows: readonly Row[]): Promise<ReadonlyMap<string, number | null>> => {
  const endpoints = endpointsNow();
  const local = rows.filter((r) => r.id.startsWith('ollama:')).map(async (r) => [r.id, await ollamaServing(r.model)] as const);
  const yours = endpoints.map(async (e) => {
    const on = rows.flatMap((r) => { const at = endpointRow(endpoints, r.id); return at?.endpoint === e ? [{ id: r.id, model: at.model }] : []; });
    const said = await serverWindows(e, on.map((r) => r.model));
    return on.map((r, i) => [r.id, said[i]?.[1] ?? null] as const);
  });
  return new Map([...(await Promise.all(local)), ...(await Promise.all(yours)).flat()]);
};
