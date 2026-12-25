// Test-only: the model behind the shipped raw adapters, put in place of the two providers they open.
import type { Provider } from '../providers/types.js';

/** The stand-in the next worker is opened on, and the keys the providers were opened with. */
export const model: { now: Provider | null; readonly keys: string[] } = { now: null, keys: [] };
const opened = (key: string): Provider => {
  if (model.now === null) throw new Error('no stand-in model');
  model.keys.push(key);
  return model.now;
};
/** A provider module with its constructor replaced, for a test's `vi.mock`. */
export const standingIn = async (real: () => Promise<object>): Promise<object> => ({ ...await real(), openaiProvider: opened, anthropicProvider: opened });
export const noModel = (): void => { model.now = null; model.keys.length = 0; };
