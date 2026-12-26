// **A session taken up again on a new process**, with the whole conversation its agent saved, where the agent offers it.
// It runs on what a new session has today: the folder and tool servers it is given, the model you chose, and the mode and
// other settings its agent says a new session starts with, never the ones saved with it.
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { levelOf } from './acp-effort.js';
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
const standsOn = (answer: Answer, w: Setting): boolean => settingsIn(answer).some((s) => s.id === w.id && s.currentValue === w.currentValue);
/** The session put on the settings `today` says, or refused where it will not stand on one: its answer as it stands then. */
const setTo = async (wire: Wire, sessionId: string, { today, resumed }: { readonly today: Answer; readonly resumed: Answer }): Promise<Answer> => {
  const wanted = settingsIn(today);
  let now = resumed;
  for (const w of wanted) {
    if (standsOn(now, w)) continue;
    const said = await wire.call('session/set_config_option', { sessionId, configId: w.id, value: w.currentValue, ...(typeof w.currentValue === 'boolean' ? { type: 'boolean' } : {}) });
    now = { ...now, configOptions: said['configOptions'] };
  }
  const off = wanted.find((w) => !standsOn(now, w));
  if (off !== undefined) throw new Error(`it did not take today’s ${off.id}`);
  const mode = modeIn(today);
  if (mode === modeIn(now) || wanted.some((w) => w.category === 'mode')) return now;
  if (typeof mode !== 'string') throw new Error('a new session does not say its mode');
  await wire.call('session/set_mode', { sessionId, modeId: mode });
  return inMode(now, mode);
};
/** Its answer once it moved to `mode`, which an agent may say as a setting too. */
const inMode = (now: Answer, mode: string): Answer => ({
  ...now, ...(isObject(now['modes']) ? { modes: { ...now['modes'], currentModeId: mode } } : {}),
  ...(Array.isArray(now['configOptions']) ? { configOptions: now['configOptions'].map((o: unknown) => (isObject(o) && o['category'] === 'mode' ? { ...o, currentValue: mode } : o)) } : {}),
});
/** Its answer after an update of the agent's own; the same for one that says nothing of its settings. */
export const standsAfter = (now: Answer, update: Answer): Answer => {
  if (update['sessionUpdate'] === 'config_option_update') return { ...now, configOptions: update['configOptions'] };
  return update['sessionUpdate'] === 'current_mode_update' && typeof update['currentModeId'] === 'string' ? inMode(now, update['currentModeId']) : now;
};
const guardsIn = (answer: Answer): Answer => ({ ...answer, configOptions: settingsIn(answer).filter((s) => !isOfModel(s)) });

/** **What a command of the CLI's own changed of the session's mode or permissions, put back**: those follow Briefy's own
 *  mode. What to say of it, or null where it changed none. A session that will not go back is ended. */
export const putBack = async (at: { readonly wire: Wire; readonly session: string; stands: Answer }, before: Answer): Promise<string | null> => {
  const today = guardsIn(before), moved = settingsIn(today).filter((w) => !standsOn(at.stands, w)).map((w) => w.id);
  if (moved.length === 0 && modeIn(today) === modeIn(at.stands)) return null;
  const back = await tryCatch(() => setTo(at.wire, at.session, { today, resumed: at.stands })), what = moved.length === 0 ? 'mode' : moved.join(', ');
  if (back.ok) { at.stands = back.value; return `That command changed the session’s ${what}. Briefy put it back, because the chat’s own mode decides what may run: /mode changes that.`; }
  at.wire.close();
  return `That command changed the session’s ${what}, and this CLI did not take it back, so its session ends here.`;
};

/** The agent's process ended as it took up a session: the next one opens without it. */
export class SessionLost extends Error {}

type Setup = { readonly cwd: string; readonly mcpServers: readonly object[] };
type On = { readonly initialized: Answer; readonly setup: Setup; /** Whose CLI it is, and the model you chose of it. */ readonly front?: string | undefined; readonly pick?: string | undefined };
const idIn = (made: Answer): string => z.string().min(1).parse(made['sessionId']);
const newOn = async (wire: Wire, o: On): Promise<Answer> => onModel(wire, await wire.call('session/new', { ...o.setup }), o);

/** Whether all it says it can be set to is the model you chose, or also what goes with a model. An agent that names its
 *  settings names every one. */
const isSet = (resumed: Answer, pick: string | undefined, { but }: { readonly but: (o: unknown) => boolean }): boolean =>
  pick !== undefined && Array.isArray(resumed['configOptions']) && resumed['configOptions'].every(but) && modeIn(resumed) === undefined;
const goesWithModel = (o: unknown): boolean => { const s = setting.safeParse(o).data; return s !== undefined && isOfModel(s); };

/** Takes a session nobody asked for off the user's own list, as far as the agent offers it. */
const discarded = async (wire: Wire, initialized: Answer, sessionId: string): Promise<void> => {
  for (const name of ['close', 'delete'] as const) if (offers(initialized, name)) await tryCatch(() => wire.call(`session/${name}`, { sessionId }));
};

/** `stands`: its answer, as it stands. `ownLevel`: the effort a new session has with none chosen; null where that is not known. */
type Opened = { readonly session: string; readonly resumed: boolean; readonly stands: Answer; readonly ownLevel: string | null };
const newly = (made: Answer): Opened => ({ session: idIn(made), resumed: false, stands: made, ownLevel: levelOf(made) });

/** The session a new process goes on in: `saved`, on today's settings, where the agent takes it up and tells them, else a
 *  new one. Where no request tells them, a session opened beside it does, if the agent can end that one again; where
 *  neither can, what the saved one may do without asking is not known, and it is not taken up. A lost login is thrown:
 *  it says nothing of the session. */
export const sessionOn = async (wire: Wire, o: On & { readonly saved?: string | undefined }): Promise<Opened> => {
  const { initialized, saved } = o, by = resumesBy(initialized);
  if (saved === undefined || by === null) return newly(await newOn(wire, o));
  const beside: { made?: Answer } = {}, asks = offers(initialized, 'options');
  const today = async (): Promise<Answer> => {
    if (asks) return wire.call('session/options', { cwd: o.setup.cwd });
    if (!offers(initialized, 'close') && !offers(initialized, 'delete')) throw new Error('it does not say what a new session starts with');
    return beside.made = await newOn(wire, o);
  };
  const took = await tryCatch(async (): Promise<Pick<Opened, 'stands' | 'ownLevel'>> => {
    const resumed = await onModel(wire, { ...await wire.call(by, { ...o.setup, sessionId: saved }), sessionId: saved }, o);
    if (isSet(resumed, o.pick, { but: isModel })) return { stands: resumed, ownLevel: null };
    const read = await tryCatch(today);
    if (!read.ok && isSet(resumed, o.pick, { but: goesWithModel })) return { stands: resumed, ownLevel: null };
    if (!read.ok) throw read.error;
    // Asked without a session, they are those of the CLI's own model: what goes with a model is not the chosen one's.
    const stands = await setTo(wire, saved, { today: asks && o.pick !== undefined ? guardsIn(read.value) : read.value, resumed });
    const named = settingsIn(read.value), unnamed = settingsIn(stands).find((s) => !isOfModel(s) && !named.some((w) => w.id === s.id));
    if (unnamed !== undefined) throw new Error(`a new session does not say its ${unnamed.id}`);
    return { stands, ownLevel: levelOf(read.value) };
  });
  if (!took.ok && signedOut(took.error)) throw took.error;
  if (!took.ok && !wire.alive()) throw new SessionLost(took.error.message);
  if (!took.ok) return newly(beside.made ?? await newOn(wire, o));
  if (beside.made !== undefined) void discarded(wire, initialized, idIn(beside.made));
  return { session: saved, resumed: true, ...took.value };
};
