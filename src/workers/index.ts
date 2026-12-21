// Which worker adapters this machine can run (R13, R22): plan logins first (they cost nothing inside their
// window), then any API key, then a local Ollama — every vendor name stays inside src/workers.
import { cachedOllamaModels, keysOf, ollamaV1, ollamaWindow, type AuthStatus } from '../providers/auth.js';
import { discovered, mergeModels, newestOf, type Family } from '../providers/catalog.js';
import type { CliRelease } from '../providers/cli-news.js';
import { cliFace } from '../providers/index.js';
import { anthropicProvider } from '../providers/anthropic.js';
import { openaiProvider } from '../providers/openai.js';
import type { AdapterId, TurnEnd, WorkerAdapter } from './adapter.js';
import { wallHookReady } from './wall-hook.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { claudeKeyReady } from './claude-key.js';
import { openaiMasks, useOpenaiToken } from './openai-plan.js';
import { useEgressThread } from './egress-link.js';
import { useDoors } from './jail-net.js';
import { codexAdapterFor } from './codex.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { OPENAI_URL } from '../providers/openai.js';
import { rawAdapter } from './raw.js';
import { CLAUDE_CODE_MODELS, CODEX_MODELS } from './roles.js';
import { roomOnlyAdapter } from './room-only.js';
import { geminiRoom } from './gemini-room.js';
import { copilotRoom } from './copilot-room.js';
import { cursorRoom } from './cursor-room.js';
import { opencodeRoom } from './opencode-room.js';
import { ampRoom } from './amp-room.js';
import { aiderRoom } from './aider-room.js';
import { kiloRoom } from './kilo-room.js';
import { piRoom } from './pi-room.js';
import { droidRoom } from './droid-room.js';
import { qwenRoom } from './qwen-room.js';
import { kimiRoom } from './kimi-room.js';
import { grokRoom } from './grok-room.js';
import { crushRoom } from './crush-room.js';
import { gooseRoom } from './goose-room.js';

const API_WINDOW = 200_000;
/** The window the local worker assumes until Ollama says the one it runs the model at (`ollamaWindow`, read after
 *  every answer): the least Ollama gives a machine, 4,096 under 24 GiB of GPU memory (ollama 42e911b
 *  server/routes.go:2225). Rotating early on a bigger one costs a handoff; assuming the API paths' 200k let Ollama cut
 *  the oldest messages, the task first, without a word (task row 52). */
const OLLAMA_WINDOW = 4096;
/** Ollama needs a model name; the user names it in the environment or gets a coder model (verified 2026-08-26). */
/** The dated default (R23), and the developer's own override, kept apart: an override is a statement, a default
 *  is a guess. */
const OLLAMA_DEFAULT = 'qwen2.5-coder:7b';
const ollamaOverride = (): string | null => process.env['BRIEFY_OLLAMA_MODEL'] ?? null;

/** Which local model the Ollama adapter runs, in order: what the developer set, then the dated default when the
 *  machine actually has it, then whatever the machine *does* have. Before this the default was hard-coded and
 *  the probe's model list discarded, so pulling any other model left an adapter that offered itself for tasks
 *  and could not run one (A7). An explicit override is honoured even when the list does not mention it — the
 *  list can be stale, and silently running a model the developer did not name is the worse failure. */
// How a worker is weighed, said once at boot (scale step 5, `weigh.ts`).
export { weighBy } from './weigh.js';
export const ollamaModel = (installed: readonly string[], override: string | null = ollamaOverride()): string =>
  override ?? (installed.includes(OLLAMA_DEFAULT) ? OLLAMA_DEFAULT : (installed[0] ?? OLLAMA_DEFAULT));

export const OLLAMA_MODEL = OLLAMA_DEFAULT;

/** Every model a key offers for work, strongest first (task row 109): each dated slot the newest of its line the key lists,
 *  then the rest it lists — the plan worker's own order (`claude-code.ts`). It ran the price table's first model alone, so
 *  every task on a key ran Haiku 4.5 and a role that named Opus fell back to the plan. */
const keyModels = (typed: readonly string[], family: Family) => (): readonly string[] => {
  const found = discovered(family);
  return mergeModels(newestOf(typed, found), found);
};
const anthropicModels = keyModels(CLAUDE_CODE_MODELS, 'anthropic-api');
const openaiModels = keyModels(CODEX_MODELS, 'openai-api');

const rawAdapters = (auth: AuthStatus): WorkerAdapter[] => {
  const out: WorkerAdapter[] = [];
  // The daemon's keys as they stand now (task row 109): one given while it runs is a worker for the next task.
  const { responsesKey, messagesKey } = keysOf(auth);
  const [openaiModel = ''] = openaiModels();
  const [anthropicModel = ''] = anthropicModels();
  if (responsesKey !== null && openaiModel !== '') out.push(rawAdapter({ id: 'raw-openai', model: openaiModel, models: openaiModels, window: API_WINDOW, quota: 'api', open: () => openaiProvider(responsesKey, OPENAI_URL) }));
  if (messagesKey !== null && anthropicModel !== '') out.push(rawAdapter({ id: 'raw-anthropic', model: anthropicModel, models: anthropicModels, window: API_WINDOW, quota: 'api', open: () => anthropicProvider(messagesKey) }));
  // The local path is the one whose model can change under a running daemon: `atSpawn` re-reads the list the
  // probe keeps fresh, so pulling a model and starting a task is enough (A8). An *empty* list is not an answer,
  // though — `probeOllama` has a 300 ms ceiling and returns nothing on a timeout, so one slow moment on a busy
  // daemon would otherwise move the next task off the developer's model onto the dated default (R20 review).
  // Nothing known means keep what the adapter was built with.
  const booted = ollamaModel(auth.ollamaModels);
  const nowInstalled = (): string => {
    const models = cachedOllamaModels();
    return models.length === 0 ? booted : ollamaModel(models);
  };
  if (auth.ollama) out.push(rawAdapter({ id: 'raw-ollama', model: booted, atSpawn: nowInstalled, window: OLLAMA_WINDOW, quota: 'plan', open: () => openaiProvider('ollama', ollamaV1(), ollamaWindow) }));
  return out;
};

/** The forwarder a headless worker's token goes through listening (task row 106: Codex on Briefy's token): awaited at
 *  boot, before the first worker is warmed — a headless worker starts at once, with no door of its own to await. Claude
 *  Code reads its own login, through no forwarder of Briefy's — and its tool calls meet the jail's wall over HTTP, which
 *  listens here too, so a room's first call is held to it (`wall-hook.ts`). */
export const loginMasksReady = async (plan: Parameters<typeof useOpenaiToken>[0] = null, o: { readonly thread?: boolean; readonly doors?: boolean } = {}): Promise<void> => {
  useEgressThread({ thread: o.thread ?? false });
  useDoors({ shut: o.doors ?? false });
  useOpenaiToken(plan);
  await Promise.all([openaiMasks.ready(), claudeKeyReady(), wallHookReady()]);
};

/** Claude Code on your key (task row 126), wherever your Claude key is on: the CLI ships with the SDK, so no sign-in of
 *  yours is needed for it. */
const onYourKey = (auth: AuthStatus): WorkerAdapter[] => (keysOf(auth).messagesKey === null ? [] : [claudeCodeKeyAdapter]);

/** A worker this machine runs once Briefy holds its sign-in, and the command that signs it in. */
export type SignedOut = { readonly id: string; readonly signIn: string };
/** The workers waiting on a sign-in inside Briefy, beside the ones `adaptersFor` lists: Codex runs on Briefy's own
 *  ChatGPT sign-in, never on Codex's `auth.json`. */
export const signedOutWorkers = (auth: AuthStatus): readonly SignedOut[] => (keysOf(auth).codexLogin ? [] : [{ id: 'codex', signIn: 'briefy login chatgpt' }]);

/** The plan's worker needs an installed CLI, whose login it owns. */
export const adaptersFor = (auth: AuthStatus, cli: { readonly planInstalled?: boolean } = {}): WorkerAdapter[] => [...(cli.planInstalled === true ? [claudeCodeAdapter] : []), ...onYourKey(auth), ...(keysOf(auth).codexLogin ? [codexAdapterFor(auth.codexModel)] : []), ...rawAdapters(auth), ...(auth.nativeCodex !== undefined ? [codexNativeAdapterFor(null)] : [])];

/** The CLIs Briefy opens only as your own, in a room (rooms P3, task row 19): offered to the pool and the rooms alone —
 *  never to the quota, the roles or a task. Each is checked when a room opens (`RoomDoor.ready`), so a CLI you have not
 *  installed costs nothing until you ask for its room. */
export const roomOnlyAdapters = (): WorkerAdapter[] => [
  roomOnlyAdapter('gemini', 'GEMINI.md', geminiRoom),
  roomOnlyAdapter('copilot', 'AGENTS.md', copilotRoom),
  roomOnlyAdapter('cursor', 'AGENTS.md', cursorRoom),
  roomOnlyAdapter('opencode', 'AGENTS.md', opencodeRoom),
  roomOnlyAdapter('amp', 'AGENTS.md', ampRoom),
  roomOnlyAdapter('aider', 'CONVENTIONS.md', aiderRoom),
  roomOnlyAdapter('kilo', 'AGENTS.md', kiloRoom),
  roomOnlyAdapter('pi', 'AGENTS.md', piRoom),
  roomOnlyAdapter('droid', 'AGENTS.md', droidRoom),
  roomOnlyAdapter('qwen', 'QWEN.md', qwenRoom),
  roomOnlyAdapter('kimi', 'AGENTS.md', kimiRoom),
  roomOnlyAdapter('grok', 'AGENTS.md', grokRoom),
  roomOnlyAdapter('crush', 'AGENTS.md', crushRoom),
  roomOnlyAdapter('goose', 'AGENTS.md', gooseRoom),
];

/** Every CLI a room can open, the first two with workers behind them too: what an eval that opens each room reads. */
export const roomDoors = (): readonly WorkerAdapter[] => [claudeCodeAdapter, codexAdapterFor(null), ...roomOnlyAdapters()];

/** Each agent CLI's own copy on this machine and how it is updated (`providers/cli-news.ts`). */
export const cliReleases = (): readonly CliRelease[] => roomDoors().flatMap((a) => (a.room?.release === undefined ? [] : [{ name: cliFace(a.capability.id).name, id: a.capability.id, ...a.room.release }]));

/** **Every room a CLI can open here** (task row 107): the pool's own adapters, then each other door — Codex before your
 *  consent, the first CLI before its sign-in — so a CLI is offered with its sign-in, never hidden for want of one
 *  (Codex vanished from `+` once its login became Briefy's own to ask for, task row 106). */
export const roomAdapters = (pool: readonly WorkerAdapter[]): WorkerAdapter[] => [...pool, ...roomDoors().filter((d) => !pool.some((a) => a.capability.id === d.capability.id))];

/** Where a when-rule on this turn end can fire (task row 87): the CLIs whose own hooks tell a room of it, and the rest. */
export const firingClis = (end: TurnEnd): { readonly can: readonly AdapterId[]; readonly cannot: readonly AdapterId[] } => {
  const doors = roomDoors().filter((a) => a.room !== undefined);
  const fires = (a: WorkerAdapter): boolean => a.room?.ends?.includes(end) === true;
  return { can: doors.filter(fires).map((a) => a.capability.id), cannot: doors.filter((a) => !fires(a)).map((a) => a.capability.id) };
};
