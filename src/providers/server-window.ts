// The window a model server runs a model at, as the server itself says it. A server added with `/model add` is asked at
// every door that names one; it answers its own and refuses the rest, so the answer, not the server's name, says which.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import { askJson, endpointsNow, ollamaServing, ollamaShown, ollamaWindow, readAs, type AskOptions, type Endpoint } from './auth.js';
import { LLAMA_WORDS, LMSTUDIO_WORDS, OLLAMA_WORDS, UNNAMED_WORDS, VLLM_WORDS, type ServedWindow, type WindowWords } from './local-window.js';

/** A server of yours may be across a network, where Ollama's loopback ceiling is too short. */
const ASK_MS = 1500;

/** vLLM's `/v1/models`: each model card's `max_model_len` (vllm entrypoints/openai/models/serving.py `ModelCard`). */
const vllmModels = z.object({ data: z.array(z.object({ id: z.string(), max_model_len: z.number().nullish() })) });
/** llama-server's `/props`: `default_generation_settings.n_ctx`, one slot's window; `?model=` routes it in router mode. */
const llamaProps = z.object({ default_generation_settings: z.object({ n_ctx: z.number() }) });
/** LM Studio's `/api/v1/models`: each loaded instance's `config.context_length`. The model's `max_context_length` is what
 *  it was trained on, not what it was loaded at, so it is never read as the window. */
const lmstudioModels = z.object({ models: z.array(z.object({ key: z.string(), loaded_instances: z.array(z.object({ id: z.string(), config: z.object({ context_length: z.number() }) })) })) });

/** One server as its doors are asked: `ask` may answer a door's GET once for every model on it. */
type Server = { readonly base: string; readonly root: string; readonly key: string; readonly ask: (url: string) => ReturnType<typeof askJson> };
/** A door's answer for one model: undefined where the server refused the door, null where it answered and named no
 *  window for the model. */
type Door = (s: Server, model: string) => Promise<number | null | undefined>;

const positive = (k: number | null | undefined): number | null => (k !== null && k !== undefined && k > 0 ? k : null);

/** What a door said in `shape`, and the window `pick` reads from it. */
const asked = async <T>(at: Promise<{ readonly json: unknown } | null>, shape: z.ZodType<T>, pick: (said: T) => number | null | undefined): Promise<number | null | undefined> => {
  const read = readAs(await at, shape);
  return read === null ? undefined : positive(read.said === null ? null : pick(read.said));
};

const vllmDoor: Door = (s, model) => asked(s.ask(`${s.base}/models`), vllmModels, (said) => said.data.find((m) => m.id === model)?.max_model_len);

const llamaDoor: Door = (s, model) => asked(s.ask(`${s.root}/props?model=${encodeURIComponent(model)}`), llamaProps, (said) => said.default_generation_settings.n_ctx);

/** The smallest window any loaded instance of the model runs at: a request may land on any of them. */
const lmstudioDoor: Door = (s, model) => asked(s.ask(`${s.root}/api/v1/models`), lmstudioModels, (said) => {
  const windows = said.models.flatMap((m) => m.loaded_instances.filter((i) => m.key === model || i.id === model).map((i) => i.config.context_length));
  return windows.length === 0 ? null : Math.min(...windows);
});

const ollamaDoor: Door = async (s, model) => {
  const shown = await ollamaShown(model, { origin: s.root, key: s.key, ms: ASK_MS });
  return shown === undefined ? undefined : positive(shown);
};

type Entry = readonly [Door, WindowWords];
/** Each door with its server's fix, in the order a server answering more than one is believed. */
const DOORS: readonly Entry[] = [[vllmDoor, VLLM_WORDS], [llamaDoor, LLAMA_WORDS], [lmstudioDoor, LMSTUDIO_WORDS], [ollamaDoor, OLLAMA_WORDS]];

/** The server's root: its OpenAI-compatible base one level up (`…/v1` → `…`), where the other doors are. */
const rootOf = (base: string): string => new URL('..', `${base}/`).href.replace(/\/$/u, '');

/** A server whose GETs are asked once while it stands: every model on it reads the same list. */
const serverOf = (e: Pick<Endpoint, 'url' | 'key'>): Server | null => {
  const root = attempt(() => rootOf(e.url));
  if (!root.ok) return null;
  const once = new Map<string, ReturnType<typeof askJson>>();
  const o: AskOptions = { key: e.key, ms: ASK_MS };
  const ask = (url: string): ReturnType<typeof askJson> => {
    const had = once.get(url) ?? askJson(url, o);
    once.set(url, had);
    return had;
  };
  return { base: e.url, root: root.value, key: e.key, ask };
};

/** The last window each server said for each model: one slow or failed answer is not a smaller window. */
const last = new Map<string, ServedWindow>();
const UNNAMED: ServedWindow = { window: null, words: UNNAMED_WORDS };
const lastOf = (s: Server, model: string): ServedWindow => last.get(`${s.base} ${model}`) ?? UNNAMED;

/** The door each server last named a window at, null where none did: a chat turn asks only that one (`turnWindow`). */
const naming = new Map<string, Entry | null>();

/** One model's asking at `doors`: what it said, the doors the server did not refuse, and the door that named a window. */
type Asked = { readonly served: ServedWindow; readonly open: readonly Entry[]; readonly named: Entry | null };

const askDoors = async (s: Server, model: string, doors: readonly Entry[]): Promise<Asked> => {
  const said = await Promise.all(doors.map(async (entry) => ({ entry, window: await entry[0](s, model) })));
  const found = said.find((d) => typeof d.window === 'number');
  if (typeof found?.window === 'number') last.set(`${s.base} ${model}`, { window: found.window, words: found.entry[1] });
  return { served: lastOf(s, model), open: said.filter((d) => d.window !== undefined).map((d) => d.entry), named: found?.entry ?? null };
};

type Ask = (s: Server, model: string) => Promise<ServedWindow>;

/** `ask` on the server at `e`, or a window unnamed where its URL has no root to ask at. */
const onServer = async (e: Pick<Endpoint, 'url' | 'key'>, model: string, ask: Ask): Promise<ServedWindow> => {
  const s = serverOf(e);
  return s === null ? UNNAMED : ask(s, model);
};

/** Every door at once, remembering which one named the window for the turns after. */
const learn: Ask = async (s, model) => {
  const asked = await askDoors(s, model, DOORS);
  naming.set(s.base, asked.named);
  return asked.served;
};

/** Only the door that last named a window, no door where none did, and every door where none was asked yet. */
const askNaming: Ask = async (s, model) => {
  const door = naming.get(s.base);
  if (door === undefined) return learn(s, model);
  return door === null ? lastOf(s, model) : (await askDoors(s, model, [door])).served;
};

/** **The window a server of yours runs `model` at**, asked at every door at once; null in the words of a server that
 *  names none, where the chat keeps its fixed thread size. What it learns sets the door a turn asks. */
export const endpointWindow = (e: Pick<Endpoint, 'url' | 'key'>, model: string): Promise<ServedWindow> => onServer(e, model, learn);

/** The same after each chat turn, at `askNaming`'s doors: a turn does not wait on doors the server lacks. The picker and
 *  doctor ask every door again. */
export const turnWindow = (e: Pick<Endpoint, 'url' | 'key'>, model: string): Promise<ServedWindow> => onServer(e, model, askNaming);

/** Every model's window on one server: the first asked at every door, the rest only at the doors it did not refuse, so a
 *  server of many models is not asked at doors it does not have once a model. */
const serverWindows = async (e: Endpoint, models: readonly string[]): Promise<readonly (readonly [string, number | null])[]> => {
  const s = serverOf(e);
  const [first, ...rest] = models;
  if (s === null || first === undefined) return models.map((m) => [m, null]);
  const head = await askDoors(s, first, DOORS);
  const tail = await Promise.all(rest.map(async (m) => [m, await askDoors(s, m, head.open)] as const));
  naming.set(s.base, [head, ...tail.map(([, a]) => a)].find((a) => a.named !== null)?.named ?? null);
  return [[first, head.served.window], ...tail.map(([m, a]) => [m, a.served.window] as const)];
};

/** The local Ollama's window for the model it ran, read after an answer (`ollamaWindow`), in its words. */
export const localWindow = async (model: string): Promise<ServedWindow> => ({ window: await ollamaWindow(model), words: OLLAMA_WORDS });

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
