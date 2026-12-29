// **The models the Codex you installed offers its chat**: its own list, learned as the chat's process answers and kept for
// the picker, as an agent CLI's are (`acp-models.ts`). A turn names its model, so a pick goes on in the thread as it
// stands, with what runs in it.
import { z } from 'zod';
import { discovered, learned, type Family } from './catalog.js';
import type { AppServer } from './codex-app.js';
import { configLayers } from './codex-imposed.js';
import type { Thread } from './codex-saved.js';
import { named } from './command-actions.js';
import type { ChatRequest } from './types.js';

const FAMILY: Family = 'acp:codex';
/** The models its last process listed. */
export const codexModels = (): readonly string[] => discovered(FAMILY);

const listed = z.object({
  model: z.string().min(1), isDefault: z.boolean().default(false), defaultReasoningEffort: z.string().nullish(),
  supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).default([]),
});
type Listed = z.infer<typeof listed>;
const page = z.object({ data: z.array(listed), nextCursor: z.string().nullish() });
const pagesFrom = async (server: AppServer, cursor: string | null): Promise<readonly Listed[]> => {
  const read = await server.call('model/list', cursor === null ? {} : { cursor }), said = page.safeParse(read.ok ? read.value : undefined).data;
  if (said === undefined) return [];
  return said.nextCursor === null || said.nextCursor === undefined || said.nextCursor === cursor ? said.data : [...said.data, ...await pagesFrom(server, said.nextCursor)];
};

const lists = new WeakMap<AppServer, Promise<readonly Listed[]>>();
/** What this process offers, asked once; again where it answered none. */
export const modelsOn = (server: AppServer): Promise<readonly Listed[]> => {
  const kept = lists.get(server);
  if (kept !== undefined) return kept;
  const asked = pagesFrom(server, null).then((models) => {
    if (models.length === 0) lists.delete(server);
    learned(FAMILY, models.map((m) => m.model));
    return models;
  });
  lists.set(server, asked);
  return asked;
};

const TURN_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** **The chat's level on its turn** (task row 95): a thread opened at the least reasoning its model takes
 *  (`zeroReasoning`) answered every chat line there, whatever the dial said. `turn/start` takes an `effort` "for this
 *  turn and subsequent turns" (codex 0.160 app-server schema); so a request at the path's fastest sends the level the
 *  thread was opened with, or it would stay at the last one chosen. `xhigh` and `max` go as asked: the request carries them only where the
 *  model's catalog facts list them (`effort.ts levelFor`). */
const levelOf = (req: ChatRequest, t: Thread): string | null => TURN_LEVELS.find((l) => l === req.effort) ?? t.level;

/** What a turn asks of its thread. `picked`: the model you chose, which the thread keeps until a turn names another. */
export type Asks = { readonly model?: string; readonly effort?: string; readonly picked?: string | undefined; /** The mode Codex runs the turn in (`codex-plan.ts`). */ readonly collaborationMode?: unknown };
export const ownAsks = (req: ChatRequest, t: Thread): Asks => {
  const effort = levelOf(req, t);
  return effort === null ? {} : { effort };
};

/** The model a turn runs on: the one it names, else the thread's. */
export const modelOf = (t: Thread, asks: Asks): string | null => asks.model ?? t.model;

/** The model of a chat row that names none (`Candidate.model`). */
const UNNAMED = 'default';
/** The model your own settings name, else the one Codex marks as its default. */
const configured = async (server: AppServer, cwd: string): Promise<string | undefined> => {
  const read = await configLayers(server, cwd);
  return (read.ok ? named(read.value.config['model']) : null) ?? (await modelsOn(server)).find((m) => m.isDefault)?.model;
};
/** Whether the model a chat row with none runs on is one this sign-in's Codex does not list. */
export const unlisted = async (server: AppServer, cwd: string): Promise<boolean> => {
  const model = await configured(server, cwd), listed = await modelsOn(server);
  return model !== undefined && listed.length > 0 && !listed.some((m) => m.model === model);
};
/** The level where `model` lists it, else the model's own. One Codex does not list is sent the level as it is. */
const effortOn = async (server: AppServer, model: string, level: string | null): Promise<Asks> => {
  const of = (await modelsOn(server)).find((m) => m.model === model);
  const effort = of === undefined || of.supportedReasoningEfforts.some((e) => e.reasoningEffort === level) ? level : of.defaultReasoningEffort;
  return typeof effort === 'string' ? { effort } : {};
};
/** The turn on the model you chose. On none, the thread keeps its own; one a pick has moved goes back to what your settings
 *  say, and stays where nothing says it. */
export const chosenAsks = async (req: ChatRequest, t: Thread, cwd: string): Promise<Asks> => {
  if (req.model !== UNNAMED) return { model: req.model, picked: req.model, ...await effortOn(t.server, req.model, levelOf(req, t)) };
  const back = t.picked === undefined ? undefined : await configured(t.server, cwd);
  return back === undefined ? { ...ownAsks(req, t), picked: t.picked } : { model: back, ...await effortOn(t.server, back, levelOf(req, t)) };
};
