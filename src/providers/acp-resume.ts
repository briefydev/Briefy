// **A session taken up again on a new process**, with the whole conversation its agent saved, where the agent offers it.
// It runs on what a new session has today: the folder and tool servers it is given, and the mode, model and other
// settings a session opened beside it stands on, never the ones saved with it.
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { signedOut, type Wire } from './acp-wire.js';

type Answer = Readonly<Record<string, unknown>>;
const capability = (initialized: Answer, name: string): unknown => (isObject(initialized['agentCapabilities']) ? initialized['agentCapabilities'][name] : undefined);
const offers = (initialized: Answer, name: 'resume' | 'close'): boolean => {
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

/** The session put on the settings `today` says, or refused where it will not stand on one. */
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
  const mode = modeIn(today);
  if (typeof mode === 'string' && mode !== modeIn(resumed) && !wanted.some((w) => w.category === 'mode')) await wire.call('session/set_mode', { sessionId, modeId: mode });
};

/** The agent's process ended as it took up a session: the next one opens without it. */
export class SessionLost extends Error {}

/** Whether the agent took up `saved` in place of `fresh`, the session just opened on the same process, which the chat goes
 *  on in where it did not. A lost login is thrown: it says nothing of the session. */
export const takenUp = async (wire: Wire, o: { readonly initialized: Answer; readonly today: Answer; readonly saved: string; readonly fresh: string; readonly setup: object }): Promise<boolean> => {
  const by = resumesBy(o.initialized);
  if (by === null) return false;
  const took = await tryCatch(async () => { await setTo(wire, o.saved, { today: o.today, resumed: await wire.call(by, { sessionId: o.saved, ...o.setup }) }); });
  if (!took.ok && signedOut(took.error)) throw took.error;
  if (!took.ok && !wire.alive()) throw new SessionLost(took.error.message);
  if (took.ok && offers(o.initialized, 'close')) void tryCatch(() => wire.call('session/close', { sessionId: o.fresh }));
  return took.ok;
};
