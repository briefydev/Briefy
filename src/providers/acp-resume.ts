// **A session taken up again on a new process**, with the whole conversation its agent saved, where the agent offers it.
// It runs on what a new session has today: the folder and tool servers it is given, the model you chose, and the mode and
// other settings its agent says a new session starts with, never the ones saved with it.
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { isModel, onModel } from './acp-models.js';
import { signedOut, type Wire } from './acp-wire.js';

type Answer = Readonly<Record<string, unknown>>;
const capability = (initialized: Answer, name: string): unknown => (isObject(initialized['agentCapabilities']) ? initialized['agentCapabilities'][name] : undefined);
const offers = (initialized: Answer, name: 'resume' | 'close' | 'delete' | 'options'): boolean => {
  const session = capability(initialized, 'sessionCapabilities');
  return isObject(session) && isObject(session[name]);
};
/** How the agent takes a session up again: without its history said back, where it can; null where it cannot. */
export const resumesBy = (initialized: Answer): 'session/resume' | 'session/load' | null =>
  offers(initialized, 'resume') ? 'session/resume' : capability(initialized, 'loadSession') === true ? 'session/load' : null;

const setting = z.object({ id: z.string(), category: z.string().nullable().optional(), currentValue: z.union([z.string(), z.boolean()]) });
type Setting = z.infer<typeof setting>;
const settingsIn = (answer: Answer): readonly Setting[] => (z.array(z.unknown()).safeParse(answer['configOptions']).data ?? []).flatMap((o) => setting.safeParse(o).data ?? []);
const modeIn = (answer: Answer): unknown => (isObject(answer['modes']) ? answer['modes']['currentModeId'] : undefined);

/** The kinds of setting that say which model answers and how hard it thinks, never what it may do. */
const OF_MODEL: ReadonlySet<string> = new Set(['model', 'model_config', 'speed', 'thought_level']);
const isOfModel = ({ category }: Setting): boolean => OF_MODEL.has(category ?? '');
/** The session put on the settings `today` says, or refused where it will not stand on one, or has one `today` does not name. */
const setTo = async (wire: Wire, sessionId: string, { today, resumed }: { readonly today: Answer; readonly resumed: Answer }): Promise<void> => {
  const wanted = settingsIn(today);
  let now = settingsIn(resumed);
  const stands = (w: Setting): boolean => now.some((s) => s.id === w.id && s.currentValue === w.currentValue);
  for (const w of wanted) {
    if (stands(w)) continue;
    now = settingsIn(await wire.call('session/set_config_option', { sessionId, configId: w.id, value: w.currentValue, ...(typeof w.currentValue === 'boolean' ? { type: 'boolean' } : {}) }));
  }
  const off = wanted.find((w) => !stands(w));
  if (off !== undefined) throw new Error(`it did not take today’s ${off.id}`);
  const unnamed = now.find((s) => !isOfModel(s) && !wanted.some((w) => w.id === s.id));
  if (unnamed !== undefined) throw new Error(`a new session does not say its ${unnamed.id}`);
  if (!wanted.some((w) => w.category === 'mode')) await modeTo(wire, sessionId, { today: modeIn(today), resumed: modeIn(resumed) });
};
const modeTo = async (wire: Wire, sessionId: string, { today, resumed }: { readonly today: unknown; readonly resumed: unknown }): Promise<void> => {
  if (today === resumed) return;
  if (typeof today !== 'string') throw new Error('a new session does not say its mode');
  await wire.call('session/set_mode', { sessionId, modeId: today });
};

/** The agent's process ended as it took up a session: the next one opens without it. */
export class SessionLost extends Error {}

type Setup = { readonly cwd: string; readonly mcpServers: readonly object[] };
type On = { readonly initialized: Answer; readonly setup: Setup; /** Whose CLI it is, and the model you chose of it. */ readonly front?: string | undefined; readonly pick?: string | undefined };
const idIn = (made: Answer): string => z.string().min(1).parse(made['sessionId']);
const newOn = async (wire: Wire, o: On): Promise<Answer> => onModel(wire, await wire.call('session/new', { ...o.setup }), o);

/** Whether all it says it can be set to is the model you chose. An agent that names its settings names every one. */
const isSet = (resumed: Answer, pick: string | undefined): boolean =>
  pick !== undefined && Array.isArray(resumed['configOptions']) && resumed['configOptions'].every(isModel) && modeIn(resumed) === undefined;

/** What a new session starts with, the model you chose and what goes with a model left out. */
const startsWith = async (wire: Wire, { setup: { cwd }, pick }: On): Promise<Answer> => {
  const said = await wire.call('session/options', { cwd });
  return pick === undefined ? said : { ...said, configOptions: settingsIn(said).filter((s) => !isOfModel(s)) };
};

/** Takes a session nobody asked for off the user's own list, as far as the agent offers it. */
const discarded = async (wire: Wire, initialized: Answer, sessionId: string): Promise<void> => {
  for (const name of ['close', 'delete'] as const) if (offers(initialized, name)) await tryCatch(() => wire.call(`session/${name}`, { sessionId }));
};

/** The session a new process goes on in: `saved`, on today's settings, where the agent takes it up and tells them, else a
 *  new one. Where no request tells them, a session opened beside it does, if the agent can end that one again; where
 *  neither can, what the saved one may do without asking is not known, and it is not taken up. A lost login is thrown:
 *  it says nothing of the session. */
export const sessionOn = async (wire: Wire, o: On & { readonly saved?: string | undefined }): Promise<{ readonly session: string; readonly resumed: boolean }> => {
  const { initialized, saved } = o, by = resumesBy(initialized);
  if (saved === undefined || by === null) return { session: idIn(await newOn(wire, o)), resumed: false };
  const beside: { id?: string } = {};
  const today = async (): Promise<Answer> => {
    if (offers(initialized, 'options')) return startsWith(wire, o);
    if (!offers(initialized, 'close') && !offers(initialized, 'delete')) throw new Error('it does not say what a new session starts with');
    const made = await newOn(wire, o);
    beside.id = idIn(made);
    return made;
  };
  const took = await tryCatch(async () => {
    const resumed = await onModel(wire, { ...await wire.call(by, { ...o.setup, sessionId: saved }), sessionId: saved }, o);
    if (!isSet(resumed, o.pick)) await setTo(wire, saved, { today: await today(), resumed });
  });
  if (!took.ok && signedOut(took.error)) throw took.error;
  if (!took.ok && !wire.alive()) throw new SessionLost(took.error.message);
  if (!took.ok) return { session: beside.id ?? idIn(await newOn(wire, o)), resumed: false };
  if (beside.id !== undefined) void discarded(wire, initialized, beside.id);
  return { session: saved, resumed: true };
};
