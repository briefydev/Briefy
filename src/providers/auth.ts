// R22: never require a key. Every probe is a Result; absence is data, not an error.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { attempt, tryCatch } from '../core/result.js';
import { sessionStatus } from './session-status-cache.js';
import { claudeExecutable } from './cli-bins.js';
import { codexHome } from './login-homes.js';
import { nativeSignIn } from './native-chat.js';
import { keptKeyNow, keyNow, planNow, useSessionPlan, type KeyVendor } from './keys.js';

export type AuthStatus = {
  /** Unlocks the raw Responses API: your OPENAI_API_KEY (never a key read out of Codex's own login, task row 106). */
  readonly responsesKey: string | null;
  /** Unlocks the raw Messages API (ANTHROPIC_API_KEY). */
  readonly messagesKey: string | null;
  /** Codex can run on a token Briefy holds (task row 106): Briefy's own Sign in with ChatGPT plan, or your OPENAI_API_KEY —
   *  never Codex's own `auth.json`, which Briefy no longer reads. */
  readonly codexLogin: boolean;
  /** Default model from ~/.codex/config.toml, if set; the plan decides what that name resolves to. */
  readonly codexModel: string | null;
  /** Claude Code is signed in, as the CLI itself says (`claude-status.ts`, task row 106) — the Agent SDK session path. */
  readonly sessionLogin: boolean;
  /** How, in the CLI's own words — `claude.ai · max`, `console` — or null where it said nothing more. */
  readonly sessionHow: string | null;
  readonly ollama: boolean;
  /** Which models this machine actually has pulled. The probe already fetched them — `/api/tags` *is* the model
   *  list — and threw them away for a boolean, so a machine with any model but the hard-coded default got an
   *  adapter that could not run a thing (A7). */
  readonly ollamaModels: readonly string[];
  /** Every OpenAI-compatible server this machine can call besides the vendors' own (D18): `OPENAI_BASE_URL`,
   *  and the config's `endpoints` whose key is set. Their models come through the catalog (`discover.ts`). */
  readonly endpoints: readonly Endpoint[];
  /** A scripted run's pretend login (`evals/scripted.ts`): nothing is put to its codex outside the conversation,
   *  so no judge, answerer or planner of an offline run reaches a vendor. Never set by detection. */
  readonly scripted?: true;
  /** **The keys and the ChatGPT plan are read where they are used** (task row 109, `keys.ts`): the daemon's own logins, so a
   *  key kept, switched or forgotten reaches the chat and the workers at once — and Codex's own model list, asked wherever
   *  Codex is installed (task row 111, `discover.ts wantsCodex`). A boot that names its logins — an eval, a test, the dry
   *  run — reads only the ones it names. */
  readonly live?: true;
  /** Explicit native choice, resolved asynchronously at detection so candidate reads never resolve its home. */
  readonly nativeCodex?: Awaited<ReturnType<typeof nativeSignIn>>;
};

/** One OpenAI-compatible server of the developer's own, detected: the key is a placeholder where the server wants
 *  none, because the SDK refuses an empty one. */
export type Endpoint = { readonly name: string; readonly url: string; readonly key: string };

/** As `config.json` names one: the variable holding its key, or '' for a server that takes none. */
export type ConfiguredEndpoint = { readonly name: string; readonly url: string; readonly keyEnv: string };

const envKey = (name: string): string | null => {
  const value = process.env[name];
  return value !== undefined && value !== '' ? value : null;
};

const PROBE_TIMEOUT_MS = 300;
/** Where Ollama listens, in its own words: `OLLAMA_HOST` is the variable its server and CLI read, as `host:port`
 *  or a URL. Unset, the default it binds. Read per probe, so a daemon follows the variable it was started with. */
const OLLAMA_DEFAULT_HOST = '127.0.0.1:11434';
// A trailing run of slashes is matched from its first (row 41), here and in the two endpoints below: tried from each,
// an address of 20k cost the square of them.
const ollamaOrigin = (): string => {
  const raw = (envKey('OLLAMA_HOST') ?? OLLAMA_DEFAULT_HOST).replace(/(?<!\/)\/+$/u, '');
  return raw.includes('://') ? raw : `http://${raw}`;
};
/** The OpenAI-compatible root Ollama serves: what the front's local candidates and the local worker open on. */
export const ollamaV1 = (): string => `${ollamaOrigin()}/v1`;
const NO_KEY = 'none';

// A line's indent is its own (row 41): `^\s*` read on from every line start, and a config of blank lines cost the
// square of them.
const CODEX_MODEL_LINE = /^[^\S\n\r\u2028\u2029]*model\s*=\s*"([^"]+)"/m;

const readCodexModel = async (): Promise<string | null> => {
  const raw = await tryCatch(() => readFile(join(codexHome(), 'config.toml'), 'utf8'));
  return raw.ok ? (CODEX_MODEL_LINE.exec(raw.value)?.[1] ?? null) : null;
};

/** **The plan login, as Claude Code says it** (task row 106): `claude auth status` on the CLI the sessions run. Briefy
 *  read the Keychain item — the whole login — to learn when its token lapsed; Anthropic forbids collecting it. */
const readSessionLogin = async (): Promise<{ login: boolean; how: string | null }> => {
  const exe = claudeExecutable();
  const said = 'pathToClaudeCodeExecutable' in exe ? await sessionStatus(exe.pathToClaudeCodeExecutable) : null;
  useSessionPlan(said?.plan ?? null);
  return { login: said?.signedIn === true, how: said?.how ?? null };
};

/** `remote_host`: the model runs on another machine, so this one never loads it. */
const ollamaTags = z.object({ models: z.array(z.object({ name: z.string(), remote_host: z.string().optional() })).optional() });
/** Ollama's `/api/ps`, asked of the server: each running model's window. */
export const ollamaPs = z.object({ models: z.array(z.object({ name: z.string(), context_length: z.number().optional() })).optional() });
/** Ollama's `/api/show`, asked of one model: the window it will serve the model at, where one is fixed. */
export const ollamaShow = z.object({ serving_context_length: z.number().optional() });

/** How one door of a model server is asked: `key`, the server's own, sent the way its OpenAI-compatible root takes it. */
export type AskOptions = { readonly sent?: unknown; readonly key?: string; readonly ms?: number };

/** What one door of a model server answered: its HTTP status, whether that is a success, and the JSON of a success —
 *  null where it was not JSON. */
export type Answer = { readonly status: number; readonly ok: boolean; readonly json: unknown };

/** One door of a model server, asked under `ms`: null when nothing answered in time. */
export const askJson = async (url: string, o: AskOptions = {}): Promise<Answer | null> => {
  const headers = o.key === undefined ? {} : { authorization: `Bearer ${o.key}` };
  const res = await tryCatch(() => fetch(url, { signal: AbortSignal.timeout(o.ms ?? PROBE_TIMEOUT_MS), headers, ...(o.sent === undefined ? {} : { method: 'POST', body: JSON.stringify(o.sent) }) }));
  if (!res.ok) return null;
  if (!res.value.ok) return { status: res.value.status, ok: false, json: null };
  const body = await tryCatch((): Promise<unknown> => res.value.json());
  return { status: res.value.status, ok: true, json: body.ok ? body.value : null };
};

const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_GONE = 410;
const HTTP_NOT_IMPLEMENTED = 501;
/** The statuses by which an HTTP server says it has no such resource or method (RFC 9110 15.5.5, 15.5.6, 15.5.11,
 *  15.6.2). Any other failure, a slow answer included, says nothing about which doors the server has. */
const ABSENT = new Set([HTTP_NOT_FOUND, HTTP_METHOD_NOT_ALLOWED, HTTP_GONE, HTTP_NOT_IMPLEMENTED]);

/** Whether the server said it has no such door. */
export const lacks = (asked: Answer | null): boolean => asked !== null && ABSENT.has(asked.status);

/** What a door said, read in `shape`: null where it did not answer with a success, null inside where it said
 *  something else. */
export const readAs = <T>(asked: Answer | null, shape: z.ZodType<T>): { readonly said: T | null } | null => {
  if (asked?.ok !== true) return null;
  const parsed = shape.safeParse(asked.json);
  return { said: parsed.success ? parsed.data : null };
};

const askAt = async <T>(url: string, shape: z.ZodType<T>, o: AskOptions = {}): Promise<{ readonly said: T | null } | null> => readAs(await askJson(url, o), shape);

/** Is Ollama here, and what has it got? One request answers both — it always did. */
const probeOllama = async (): Promise<{ readonly present: boolean; readonly models: readonly string[] }> => {
  const tags = await askAt(`${ollamaOrigin()}/api/tags`, ollamaTags);
  return tags === null ? { present: false, models: [] } : { present: true, models: (tags.said?.models ?? []).map((m) => m.name) };
};

/** A model as Ollama's lists name it: `name:tag`, `latest` where none was given (types/model/name.go `DisplayShortest`). */
export const tagged = (model: string): string => ((model.split('/').at(-1) ?? '').includes(':') ? model : `${model}:latest`);

/** The last window `/api/ps` gave each model, by server: one slow or empty answer is not a smaller window (A8's rule,
 *  above). */
const windows = new Map<string, number>();

/** The window Ollama fixes for a model before it loads it (`/api/show`), 0 where it picks one only as it loads it. */
const fixedWindow = async (origin: string, name: string): Promise<number> => (await askAt(`${origin}/api/show`, ollamaShow, { sent: { model: name } }))?.said?.serving_context_length ?? 0;

/** `/api/ps`'s window for the model, kept; where Ollama answers without it loaded, `unloaded`'s, as a restart may have
 *  changed the window it will load it at since the kept one was said. */
const keptWindow = async (model: string, unloaded: typeof fixedWindow): Promise<number | null> => {
  const name = tagged(model);
  const origin = ollamaOrigin();
  const ps = (await askAt(`${origin}/api/ps`, ollamaPs))?.said ?? null;
  const said = ps === null ? undefined : (ps.models?.find((m) => m.name === name)?.context_length ?? (await unloaded(origin, name)));
  if (said !== undefined && said > 0) windows.set(`${origin} ${name}`, said);
  return windows.get(`${origin} ${name}`) ?? null;
};

/** **The window Ollama runs `model` at** (task row 52): `/api/ps`'s `context_length` for its loaded runner — its VRAM
 *  tier's default (4,096 under 24 GiB), `OLLAMA_CONTEXT_LENGTH`, or the model's own `num_ctx`, capped at what it was
 *  trained on (ollama 42e911b server/routes.go:2215-2225, server/sched.go `loadedModels`). Read after an answer, when
 *  the request has loaded the model; null until Ollama has said one. Every Ollama that serves `/v1/responses` (0.13.5
 *  on) says it: `/api/ps` has carried it since 0.10.0. A guessed 200k let Ollama drop the oldest messages — the task
 *  first — while the worker never rotated. Briefy cannot ask for a bigger one: neither OpenAI-compatible door takes a
 *  context length (openai/responses.go:725-747, openai/openai.go:110-131), only the native one and the server do. */
export const ollamaWindow = (model: string): Promise<number | null> => keptWindow(model, fixedWindow);

/** **Whether Ollama holds `model` in memory now** (`/api/ps`, "models currently loaded into memory"). A model it does not
 *  list is one still to load only where `/api/tags` has it on this machine; null for any other, and where a door did not
 *  answer. */
export const ollamaLoaded = async (model: string): Promise<boolean | null> => {
  const name = tagged(model);
  const origin = ollamaOrigin();
  const running = (await askAt(`${origin}/api/ps`, ollamaPs))?.said?.models;
  if (running === undefined) return null;
  if (running.some((m) => m.name === name)) return true;
  const here = (await askAt(`${origin}/api/tags`, ollamaTags))?.said?.models ?? [];
  return here.some((m) => m.name === name && (m.remote_host ?? '') === '') ? false : null;
};

/** The last window Ollama said it runs a model at (`ollamaWindow`), read without asking. */
export const ollamaSaid = (model: string): number | null => windows.get(`${ollamaOrigin()} ${tagged(model)}`) ?? null;

/** **The window Ollama will serve `model` at, before it loads it**: `/api/show`'s `serving_context_length`, said where
 *  the model's own `num_ctx` or `OLLAMA_CONTEXT_LENGTH` fixes one (ollama server/routes.go `localServingContextLength`),
 *  else the loaded runner's (`ollamaWindow`). Null where Ollama picks it only as it loads the model. */
export const ollamaServing = async (model: string): Promise<number | null> => {
  const fixed = await fixedWindow(ollamaOrigin(), tagged(model));
  return fixed > 0 ? fixed : keptWindow(model, () => Promise.resolve(0));
};

/** The last probe, and when. Ollama is the one part of detection that changes *while the daemon runs* — a
 *  developer pulls a model and expects Briefy to know (A8). Everything else here is a login, which changes
 *  rarely and is already re-read when it lapses. */
let lastOllama: { readonly at: number; readonly models: readonly string[] } | null = null;
/** Short enough that pulling a model and starting a task notices it; long enough that nothing probes in a loop. */
const OLLAMA_TTL_MS = 30_000;

/** What Ollama had at the last probe, answered *synchronously* because a spawn cannot await, and a refresh
 *  started in the background when that answer is stale. So the first task after a pull may still use the old
 *  list and every one after it uses the new — which is the honest shape of a cache, and infinitely better than
 *  requiring a restart (A8). */
export const cachedOllamaModels = (now = Date.now()): readonly string[] => {
  if (lastOllama === null) return [];
  if (now - lastOllama.at >= OLLAMA_TTL_MS) void refreshOllama(now);
  return lastOllama.models;
};

const refreshOllama = async (now: number): Promise<void> => {
  // Stamped before the probe returns, so a slow probe cannot start a second one behind it.
  lastOllama = { at: now, models: lastOllama?.models ?? [] };
  const probed = await probeOllama();
  lastOllama = { at: Date.now(), models: probed.models };
};

/** `OPENAI_BASE_URL` says the responses key is not the vendor's: the SDK follows the variable silently, so it is
 *  read here as an endpoint named by its host, and `OPENAI_API_KEY` goes with it rather than with the vendor's
 *  priced rows (D18: an unknown endpoint shows `cost: ?`, never a guess). Ollama's own root is not an endpoint
 *  twice: its tags already list it. */
const envEndpoint = (): Endpoint | null => {
  const url = envKey('OPENAI_BASE_URL')?.replace(/(?<!\/)\/+$/u, '') ?? null;
  if (url === null || url === ollamaV1()) return null;
  const host = attempt(() => new URL(url).host);
  return { name: host.ok && host.value !== '' ? host.value : url, url, key: envKey('OPENAI_API_KEY') ?? NO_KEY };
};

/** A configured endpoint is this machine's when the variable it names holds a key, or it names none (a local
 *  server). Absence is data (R22): one whose key is not set is not listed, and `/model add` says so. */
const detectEndpoint = (e: ConfiguredEndpoint): Endpoint | null => {
  const key = e.keyEnv === '' ? NO_KEY : envKey(e.keyEnv);
  return key === null ? null : { name: e.name, url: e.url.replace(/(?<!\/)\/+$/u, ''), key };
};

/** The endpoints as they stand, answered synchronously the way the Ollama list is: a candidate list cannot
 *  await, and `/model add` extends them while the daemon runs (`addEndpoint`), so a restart is never the price
 *  of naming a server. `detectAuth` is what fills it; `setEndpoints` is a test's seam. */
let known: readonly Endpoint[] = [];
export const endpointsNow = (): readonly Endpoint[] => known;
export const setEndpoints = (list: readonly Endpoint[]): void => {
  known = list;
};
/** One more, detected the same way a boot detects them — null, and nothing listed, when its key is not set. */
export const addEndpoint = (e: ConfiguredEndpoint): Endpoint | null => {
  const detected = detectEndpoint(e);
  if (detected !== null) known = [...known.filter((k) => k.name !== detected.name), detected];
  return detected;
};

/** Nothing signed in and nothing found: what a caller that must not ask any login starts from. */
export const NOTHING_SIGNED_IN: AuthStatus = { responsesKey: null, messagesKey: null, codexLogin: false, codexModel: null, sessionLogin: false, sessionHow: null, ollama: false, ollamaModels: [], endpoints: [] };

/** One key and nothing else (task row 109): what a pasted key is asked its models on, before anything is kept. */
export const keyAuth = (vendor: KeyVendor, key: string): AuthStatus => ({ ...NOTHING_SIGNED_IN, ...(vendor === 'openai' ? { responsesKey: key } : { messagesKey: key }) });

/** The key a status holds for one vendor (task row 109): the field each vendor's key lives in. */
export const keyIn = (auth: Pick<AuthStatus, 'messagesKey' | 'responsesKey'>, vendor: KeyVendor): string | null => (vendor === 'openai' ? auth.responsesKey : auth.messagesKey);

/** With the base URL set, your shell's key is that server's (`envEndpoint`); a key you gave Briefy is still the vendor's. */
export const responsesKeyNow = (): string | null => (envEndpoint() === null ? keyNow('openai') : keptKeyNow('openai'));
/** The keys as the ring has them now (`keys.ts`): your shell's, else the one Briefy keeps. */
const keysNow = (o: { readonly plan: boolean }): Pick<AuthStatus, 'messagesKey' | 'responsesKey' | 'codexLogin'> => {
  return { messagesKey: keyNow('anthropic'), responsesKey: responsesKeyNow(), codexLogin: o.plan || keyNow('openai') !== null };
};

/** The three logins a key or a plan can change while the daemon runs, as they stand now (task row 109) — `auth`'s own where
 *  it is not live. */
export const keysOf = (auth: AuthStatus): Pick<AuthStatus, 'messagesKey' | 'responsesKey' | 'codexLogin'> => (auth.live === true ? keysNow({ plan: planNow() }) : auth);

/** What this machine can run on. `plan`: Briefy holds a ChatGPT plan of its own (`chatgpt-plan.ts`) — read from the store by
 *  whoever has it open, so detection itself opens no login. `live`: the daemon's own logins, read again where used (`keysOf`). */
export const detectAuth = async (configured: readonly ConfiguredEndpoint[] = [], o: { readonly plan?: boolean; readonly live?: boolean; readonly nativeCodex?: boolean } = {}): Promise<AuthStatus> => {
  const [codexModel, session, ollama] = await Promise.all([readCodexModel(), readSessionLogin(), probeOllama()]);
  lastOllama = { at: Date.now(), models: ollama.models };
  const redirected = envEndpoint();
  const endpoints = [...(redirected === null ? [] : [redirected]), ...configured.flatMap((e) => detectEndpoint(e) ?? [])];
  known = endpoints;
  return {
    ...keysNow({ plan: o.plan === true }),
    codexModel,
    sessionLogin: session.login,
    sessionHow: session.how,
    ollama: ollama.present,
    ollamaModels: ollama.models,
    endpoints,
    ...(o.live === true ? { live: true as const } : {}),
    ...(o.nativeCodex === true ? { nativeCodex: await nativeSignIn() } : {}),
  };
};
