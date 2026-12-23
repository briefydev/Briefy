import type { TabContext } from '../browser/protocol.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { FrontOptions } from './front.js';
import type { Turn } from './front-session.js';
import type { TurnOptions } from './turn.js';
import { pictured } from './front-images.js';
import { drawnOf } from '../providers/picture.js';
import { BOOT_AT } from './up-marks.js';
import { stateNow, withState } from './front-state.js';
import { turnFolder } from './turn-scratch.js';
export type ModelInput = { readonly tab?: TabContext | null | undefined; readonly lead?: string; readonly parent?: RequestIdentity };
export const frontInput = async (o: { readonly options: FrontOptions; readonly news: readonly string[] }, turn: Turn, context: ModelInput): Promise<Turn> => {
  // The turn's own scratch folder (`turn-scratch.ts`): made at its first shell line, and its TMPDIR.
  turnFolder(o.options.cwd, turn.turnId);
  const [seen, state] = await Promise.all([pictured(turn.input, o.options.cwd), stateNow(o.options, context.tab, o.news)]);
  void drawnOf(seen.images, (picture, i) => { o.options.bus.emit({ type: 'turn.picture', turnId: turn.turnId, since: BOOT_AT, id: `${String(BOOT_AT)}-${turn.turnId}-${String(i)}`, ...picture }); });
  return { ...turn, ...(context.parent === undefined ? {} : { parentRequest: context.parent }), content: withState(state, `${context.lead ?? ''}${seen.text}`), images: seen.images };
};
export const carriedTurn = (base: Omit<TurnOptions, 'provider' | 'history'>, t: Turn, carry: string | null, held: TurnOptions['held']): Omit<TurnOptions, 'provider' | 'history'> => ({ ...base, ...(carry === null ? {} : { content: `${carry}\n\n${t.content ?? t.input}` }), ...(held === undefined ? {} : { held }) });
