// **Codex's own plan mode on the thread of the user's lines**, moved by the chat's dial. The prompt and the questions are
// Codex's: its thread is told of its modes only once it has planned here, and from then on each turn names the mode it is
// in. The mode asks the model to change nothing; what may run is decided at Briefy's door, as on every turn.
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import type { AppServer } from './codex-app.js';
import { chosenAsks, modelOf, ownAsks, type Asks } from './codex-models.js';
import type { Thread } from './codex-saved.js';
import { skillLine, type Said } from './codex-skills.js';
import type { ChatRequest, OwnDoor } from './types.js';

const PLAN = 'plan';
const modes = z.object({ data: z.array(z.object({ mode: z.string().nullish() })) });
const offersPlan = async (server: AppServer): Promise<boolean> => {
  const read = await server.call('collaborationMode/list', {});
  return modes.safeParse(read.ok ? read.value : undefined).data?.data.some((m) => m.mode === PLAN) ?? false;
};

/** Whether the thread is open with Codex's own words on its modes. */
const toldModes = ({ settings }: Thread): boolean => isObject(settings['config']) && settings['config']['include_collaboration_mode_instructions'] !== false;
/** One Briefy left while it planned says so as it is taken up again. */
const answeredIn = ({ answer }: Thread): unknown => (isObject(answer['collaborationMode']) ? answer['collaborationMode']['mode'] : undefined);

/** Whether the dial is at plan; absent on a thread that never plans. */
export type Dial = (() => boolean) | undefined;
/** `on`: Codex plans. `over`: it planned on this thread, and is told that it no longer does. */
export type Planning = 'on' | 'over' | null;
/** A turn on Briefy's tools alone never plans. */
export const planningOn = async ({ server, kept, way }: { readonly server: AppServer; readonly kept: Thread | null; readonly way: { readonly alone: boolean } }, dial: Dial): Promise<Planning> => {
  if (dial === undefined) return null;
  if (!way.alone && dial() && await offersPlan(server)) return 'on';
  return kept !== null && (toldModes(kept) || answeredIn(kept) === PLAN) ? 'over' : null;
};
/** Whether a thread taken up again still plans with nothing in its settings to tell it otherwise. */
export const leftPlanning = (t: Thread, dial: Dial): boolean => dial !== undefined && !toldModes(t) && answeredIn(t) === PLAN;

/** The mode a turn names. Codex reads the model and the effort from it, and its own prompt where none is given. */
const inMode = (asks: Asks, t: Thread, dial: Dial): Asks => {
  const model = modelOf(t, asks);
  if (dial === undefined || model === null || !toldModes(t)) return asks;
  return { ...asks, collaborationMode: { mode: dial() ? PLAN : 'default', settings: { model, reasoning_effort: asks.effort ?? null, developer_instructions: null } } };
};

type Of = { readonly cwd: string; readonly own: OwnDoor | null; readonly native?: { readonly picks?: true; readonly plans?: Dial } };
/** What a turn asks of its thread, and its line as Codex takes it. */
export const turnOf = ({ cwd, own, native }: Of): { readonly asks: (t: Thread, req: ChatRequest) => Promise<Asks>; readonly said: (t: Thread, line: string) => Promise<Said> } => ({
  asks: async (t, req) => (native?.picks === true ? inMode(await chosenAsks(req, t, cwd), t, native.plans) : ownAsks(req, t)),
  said: async (t, line) => (native?.picks === true && own?.typed?.() === true ? skillLine(t.server, cwd, line) : { text: line, items: [] }),
});
