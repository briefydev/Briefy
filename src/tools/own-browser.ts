// Said by Briefy itself, once in a chat: the browser it used is its own, signed in to nothing. Left to the model, every
// answer ended on it.
import { chatStart } from '../harness/chat-start.js';
import type { ToolContext } from './types.js';

export const OWN_BROWSER = {
  kind: 'own browser',
  text: 'This runs in Briefy’s own browser, not yours, so none of your sign-ins are used. /browser pair says how to use yours.',
} as const;

/** Where the chat that was told begins, by its folder: one cleared since is another chat. */
const told = new Map<string, number>();

export const saidOwnBrowser = (ctx: Pick<ToolContext, 'cwd' | 'store' | 'turnId' | 'bus'>): void => {
  const chat = chatStart(ctx.store);
  if (told.get(ctx.cwd) === chat) return;
  told.set(ctx.cwd, chat);
  ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, ...OWN_BROWSER });
};
