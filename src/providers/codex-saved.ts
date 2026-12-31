// **A chat's thread, and the conversation it saved** on the Codex you installed: taken up again as `codex resume` does,
// whole, on today's settings. Codex counts a thread's tokens on from what it held, so its totals are saved with its id.
import { err, ok, valuesOf, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { AppServer } from './codex-app.js';
import { NO_TOKENS, type Breakdown } from './codex-heard.js';
import { configLayers } from './codex-imposed.js';
import { bridgeName, installedArchive, installedResume, type Held } from './codex-installed.js';
import { named } from './command-actions.js';
import type { Store } from '../memory/store.js';
import type { EventWindow } from '../memory/store-events.js';
import type { Way } from './codex-policy.js';
import { lastSaved } from './thread-carry.js';
import { savedOf } from './two-sessions.js';
import type { ModelTotals, OpenedOn, Provider } from './types.js';

export type Settings = Readonly<Record<string, unknown>>;
/** A thread on its process: the model it answers on, and its usage so far, which prices each turn on it. */
export type Thread = Held & { model: string | null; /** The model you chose for it, where its last turn named one. */ picked?: string | undefined; /** The level it was opened at, as Codex said it: your own, where nothing here names one. */ readonly level: string | null; before: Breakdown | null; readonly settings: Settings; readonly native: boolean; readonly bridge: string; readonly way: Way; /** What Codex said of it as it opened. */ readonly answer: Settings; /** Stops its own harness answering for it (task row 99). */ unasked?: () => void; /** What each sub-agent its turns started came to (`codex-agents.ts`). */ readonly agents: Map<string, Breakdown>; /** Known by the id it was saved under alone, and not opened yet. */ readonly saved?: true };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The level a thread was opened at. One taken up again keeps what it had: Codex then names the last one asked for. */
const openedAt = (answer: Settings, o: { readonly kept: boolean; readonly was: Thread | null }): string | null => (o.kept ? o.was?.level : null) ?? named(answer['reasoningEffort']);

/** That opening the thread again ended a command in it, which its next turn says. */
const stillUntold = (was: Thread | null): Pick<Held, 'settingsWait'> => (typeof was?.settingsWait === 'object' ? { settingsWait: was.settingsWait } : {});

/** A thread that holds tools on the token Briefy has, whose plan is Briefy's to count. */
export const heldOnToken = (o: { readonly holds?: true; readonly native?: object }): true | undefined => (o.native === undefined ? o.holds : undefined);
const isNative = ({ holds, base }: { readonly holds?: true | undefined; readonly base: Settings }): boolean => holds !== true && ('dynamicTools' in base || 'environments' in base);
/** The thread an answer names, with its known usage baseline; installed turns retain it across archive/resume. */
export const threadOf = (server: AppServer, answer: Settings, o: { readonly kept: boolean; readonly gone: Thread | null; readonly base: Settings; readonly bridge: string; readonly way: Way; readonly was: Thread | null; /** Sealed around tools of ours, on Briefy's own token: a spent plan ends its turn at once. */ readonly holds?: true | undefined }): Result<Thread, string> => {
  const id = isObject(answer['thread']) ? text(answer['thread']['id']) : '', had = o.kept ? o.gone : null;
  return id === '' ? err('codex app-server opened no thread') : ok({ server, id, model: named(answer['model']), level: openedAt(answer, o), before: o.kept ? had?.before ?? null : NO_TOKENS, settings: o.base, ...stillUntold(o.was), native: isNative(o), bridge: o.bridge, way: o.way, answer, picked: had?.picked, agents: new Map(had?.agents) });
};

/** The row's totals are by model; a thread counts all of its own as one. */
const WHOLE = 'thread';
const totalsOf = (b: Breakdown | null): ModelTotals | undefined =>
  b === null ? undefined : { [WHOLE]: { inputTokens: b.inputTokens, outputTokens: b.outputTokens, cacheReadInputTokens: b.cachedInputTokens, cacheCreationInputTokens: b.cacheWriteInputTokens } };
const countedOf = (totals: ModelTotals | undefined): Breakdown | null => {
  const t = totals?.[WHOLE];
  return t === undefined ? null : { inputTokens: t.inputTokens, outputTokens: t.outputTokens, cachedInputTokens: t.cacheReadInputTokens, cacheWriteInputTokens: t.cacheCreationInputTokens };
};

/** The way of no turn. */
const UNOPENED: Way = { alone: true, shell: null, unasked: null, joins: true };
const LOST = 'Codex did not open the saved thread your own lines had, so they go on in a new one, on a summary of the chat';

type Named = Parameters<NonNullable<Provider['saved']>['named']>[0];
type Saving = {
  /** The saved thread as it stands before this process opened it, for each try anew. */
  readonly thread: (server: AppServer | null) => Thread | null;
  /** Codex took a turn on it. */
  readonly ran: (t: Thread) => void;
  /** Said once, where a new thread took the saved one's place. */
  readonly told: (t: Thread) => readonly string[];
  /** What the provider offers of it, where the chat saves one. `holds`: whether the open thread has the chat's turns: it
   *  is the saved one, or one that ran a turn. */
  readonly offered: (open: () => Thread | null) => Pick<Provider, 'saved'> & { readonly holds?: () => boolean };
};
/** What a chat saves of its thread, and the one it was opened `on`. */
export const savedBy = ({ on }: { readonly on?: OpenedOn } = {}): Saving => {
  let listener: Named | null = null, last: string | null = null, lost = false;
  const holds = (t: Thread | null): boolean => t !== null && (t.id === on?.resume || t.id === last);
  return {
    thread: (server) => (server === null || on === undefined || on.resume === null ? null
      : { server, id: on.resume, archived: true, saved: true, model: null, level: null, before: countedOf(on.totals), settings: {}, native: false, bridge: bridgeName(), way: UNOPENED, answer: {}, agents: new Map() }),
    ran: (t) => { last = t.id; listener?.(t.id, totalsOf(t.before)); },
    offered: (open) => (on === undefined ? {} : { saved: { named: (to) => { listener = to; } }, holds: () => holds(open()) }),
    told: (t) => {
      if (lost || on === undefined || on.resume === null || t.id === on.resume) return [];
      lost = true;
      return [LOST];
    },
  };
};

/** Named with no provider, Codex takes the model and level the thread was saved with, not today's. */
const OWN_PROVIDER = 'openai';
const onTodaysModel = async (server: AppServer, cwd: string, settings: Settings): Promise<Settings> => {
  const read = await configLayers(server, cwd), config = settings['config'];
  return read.ok ? { ...settings, config: { ...(isObject(config) ? config : {}), model_provider: named(read.value.config['model_provider']) ?? OWN_PROVIDER } } : settings;
};

/** A thread taken up again keeps the start text in its history and is not sent the new one, which names the tools it has now. */
const toldAgain = (server: AppServer, thread: Thread, settings: Settings): ReturnType<AppServer['call']> => server.call('thread/inject_items', { threadId: thread.id, items: [{
  type: 'message', role: 'developer',
  content: [{ type: 'input_text', text: `This conversation was opened again. These instructions take the place of the ones it began with.\n\n${text(settings['developerInstructions'])}` }],
}] });

type Taking = { readonly thread: Thread; readonly cwd: string; readonly settings: Settings; /** Opens a new thread on the same settings. */ readonly start: () => ReturnType<AppServer['call']> };
const resumedOn = async (server: AppServer, { thread, cwd, settings }: Taking): Promise<Result<Settings, string>> => {
  // One still loaded keeps the settings it was loaded with. Codex refuses this for one archived already.
  await server.call('thread/archive', { threadId: thread.id });
  const resumed = await installedResume(server, await onTodaysModel(server, cwd, settings), thread);
  if (!resumed.ok) return resumed;
  const told = await toldAgain(server, thread, settings);
  if (told.ok) return resumed;
  await installedArchive(server, thread);
  return told;
};
/** The saved thread taken up, or a new one in its place. Where Codex opens no new one either, the settings are at fault
 *  and not the thread: that is a refusal, and the thread is kept for the next try. */
export const takenUp = async (server: AppServer, o: Taking): Promise<{ readonly r: Result<Settings, string>; readonly kept: boolean }> => {
  const r = await resumedOn(server, o);
  if (r.ok || !server.alive()) return { r, kept: true };
  const fresh = await o.start();
  return fresh.ok ? { r: fresh, kept: false } : { r, kept: true };
};

/** The threads the folders' chats go on in, each folder's read from where its chat `starts`. */
export const savedThreads = (store: Pick<Store, 'recent' | 'repoKeys'>, starts: (folder: string) => readonly EventWindow[]): ReadonlySet<string> =>
  new Set(['', ...valuesOf(store.repoKeys())].flatMap((folder) => savedOf(lastSaved(store, 'codex', { folder, start: starts(folder) }), 'codex')));
