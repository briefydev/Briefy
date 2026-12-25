import type { TabContext } from '../browser/protocol.js';
import { WAITS_FOR_GIT } from '../core/words.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { FrontOptions } from './front.js';
import type { Turn } from './front-session.js';
import type { TurnOptions } from './turn.js';
import { pictured } from './front-images.js';
import { drawPictures } from '../providers/tool-pictures.js';
import { stateNow, withState } from './front-state.js';
import { turnFolder } from './turn-scratch.js';
export type ModelInput = { readonly tab?: TabContext | null | undefined; readonly lead?: () => string; readonly parent?: RequestIdentity; /** Stops the turn (`core/cut-off.ts cutBy`). */ readonly cut?: AbortSignal | undefined };
export const frontInput = async (o: { readonly options: Pick<FrontOptions, 'cwd' | 'bus'> & Parameters<typeof stateNow>[0]; readonly news: readonly string[] }, turn: Turn, context: ModelInput): Promise<Turn> => {
  // The turn's own scratch folder (`turn-scratch.ts`): made at its first shell line, and its TMPDIR.
  turnFolder(o.options.cwd, turn.turnId);
  if (turn.bare !== undefined) return { ...turn, content: turn.bare, ...(context.parent === undefined ? {} : { parentRequest: context.parent }) };
  let waits = '';
  const says = (text: string): void => { waits = text; o.options.bus.emit({ type: 'turn.doing', turnId: turn.turnId, text, before: true }); };
  const [seen, state] = await Promise.all([pictured(turn.input, o.options.cwd), stateNow(o.options, context.tab, o.news, () => { says(WAITS_FOR_GIT); })]);
  // Taken back here, as a turn can end before it starts and would leave the words for the next line.
  if (waits !== '') says('');
  drawPictures({ bus: o.options.bus, turnId: turn.turnId }, seen.images);
  return { ...turn, ...(context.parent === undefined ? {} : { parentRequest: context.parent }), content: withState(state, `${context.lead?.() ?? ''}${seen.text}`), images: seen.images };
};
export const carriedTurn = (base: Omit<TurnOptions, 'provider' | 'history'>, t: Turn, carry: string | null, held: TurnOptions['held']): Omit<TurnOptions, 'provider' | 'history'> => ({ ...base, ...(carry === null || t.bare !== undefined ? {} : { content: `${carry}\n\n${t.content ?? t.input}` }), ...(held === undefined ? {} : { held }) });
