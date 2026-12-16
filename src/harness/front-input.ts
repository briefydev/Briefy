import type { TabContext } from '../browser/protocol.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { FrontOptions } from './front.js';
import type { Turn } from './front-session.js';
import type { TurnOptions } from './turn.js';
import { pictured } from './front-images.js';
import { stateNow, withState } from './front-state.js';
import { EVENT_ASK, spokenAnswer } from './front-wake.js';
import { turnFolder } from './turn-scratch.js';
export type ModelInput = { readonly tab?: TabContext | null | undefined; readonly lead?: string; readonly parent?: RequestIdentity };
export const frontInput = async (o: { readonly options: FrontOptions; readonly news: readonly string[] }, turn: Turn, context: ModelInput): Promise<Turn> => {
  const event = turn.kind === 'event';
  // A typed turn's own scratch folder (`turn-scratch.ts`): made at its first shell line, and its TMPDIR.
  if (!event) turnFolder(o.options.cwd, turn.turnId);
  const [seen, state] = await Promise.all([event ? { text: turn.input, images: [] } : pictured(turn.input, o.options.cwd), stateNow(o.options, context.tab, event ? [] : o.news)]);
  const content = withState(state, event ? `${turn.input}\n\n${EVENT_ASK}` : `${context.lead ?? ''}${seen.text}`);
  return { ...turn, ...(context.parent === undefined ? {} : { parentRequest: context.parent }), content, images: seen.images, ...(event ? { settle: spokenAnswer } : {}) };
};
export const carriedTurn = (base: Omit<TurnOptions, 'provider' | 'history'>, t: Turn, carry: string | null, held: TurnOptions['held']): Omit<TurnOptions, 'provider' | 'history'> => ({ ...base, ...(carry === null ? {} : { content: `${carry}\n\n${t.content ?? t.input}` }), ...(held === undefined ? {} : { held }) });
