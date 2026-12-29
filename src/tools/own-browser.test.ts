import { expect, it } from 'vitest';
import { watchedCtx } from './fixture.js';
import { OWN_BROWSER, saidOwnBrowser } from './own-browser.js';

it('tells the user once in a chat that the browser is Briefy’s own, and again in the chat after it', () => {
  const { ctx, events } = watchedCtx('own-browser');
  const notes = (): number => events.filter((e) => e.type === 'turn.unmodeled' && e.kind === OWN_BROWSER.kind).length;
  saidOwnBrowser(ctx);
  saidOwnBrowser({ ...ctx, turnId: 't2' });
  expect(notes()).toBe(1);
  expect(ctx.store.appendEvent({ type: 'chat.cleared', seq: 9, at: 1, repo: '' }).ok).toBe(true);
  saidOwnBrowser({ ...ctx, turnId: 't3' });
  expect(notes()).toBe(2);
});
