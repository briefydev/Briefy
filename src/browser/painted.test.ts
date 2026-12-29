import { expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { handsOn } from './hand-tab.js';
import type { HandStep } from './hand-steps.js';
import type { Backend } from './backend.js';
import type { Ref } from './protocol.js';

const CLICK: HandStep = { step: 'pointer', path: [{ ref: 'e1' }], does: 'reads' };
const asksSize = (params: Readonly<Record<string, unknown>> = {}): boolean => String(params['expression']).includes('innerWidth');
const inputSaid = (params: Readonly<Record<string, unknown>> = {}): string => `${String(params['type'])} ${String(params['y'] ?? params['key'])}`;
/** The hands on a page that says it has painted at the question `paintsAt` and moves its element down then, and what went
 *  out to it, in order. */
const onPage = (tabId: number, paintsAt: number): { readonly run: (...steps: readonly HandStep[]) => Promise<unknown>; readonly sent: string[] } => {
  const sent: string[] = [];
  let asked = 0;
  const link: Backend = {
    onFact: () => () => undefined,
    ask: (call) => {
      if (call.type !== 'cdp') throw new Error(`${call.type} is not asked for`);
      if (asksSize(call.params)) return Promise.resolve(ok({ of: 'cdp', result: { result: { value: [100, 100] } }, event: null }));
      const looks = call.method === 'Runtime.evaluate';
      asked += looks ? 1 : 0;
      const painted = asked >= paintsAt;
      sent.push(looks ? (painted ? 'painted' : 'not painted') : inputSaid(call.params));
      return Promise.resolve(ok({ of: 'cdp', result: looks ? { result: { value: [tabId, painted] } } : {}, event: null }));
    },
  };
  const tree = (): Promise<Result<{ readonly refs: readonly Ref[] }, string>> => Promise.resolve(ok({ refs: [{ ref: 'e1', role: 'button', name: 'Send', box: { x: 0, y: asked >= paintsAt ? 80 : 10, w: 10, h: 10 } }] }));
  const none = (): Promise<never> => Promise.reject(new Error('not asked for'));
  const hands = handsOn({ link, tabId: () => tabId, code: none, find: none, say: () => undefined, pictures: undefined, view: () => ({ w: 100, h: 100 }), keep: () => undefined, tree, onPage: none });
  return { run: (...steps) => hands.run(steps), sent };
};

it('makes a real press once the page has painted, where its element stands then, and once on a page that never says so', async () => {
  const late = onPage(1, 3);
  await late.run(CLICK, { step: 'keys', text: 'ArrowDown', times: 2, does: 'reads' });
  expect(late.sent).toEqual(['not painted', 'not painted', 'painted', 'mouseMoved 85', 'mousePressed 85', 'mouseReleased 85', 'painted', 'rawKeyDown ArrowDown', 'keyUp ArrowDown', 'rawKeyDown ArrowDown', 'keyUp ArrowDown']);

  const never = onPage(2, Infinity);
  await never.run(CLICK);
  expect(never.sent.filter((s) => s !== 'not painted')).toEqual(['mouseMoved 15', 'mousePressed 15', 'mouseReleased 15']);
  // The same page is not waited for again.
  const before = never.sent.length;
  await never.run(CLICK);
  expect(never.sent.slice(before)).toEqual(['not painted', 'mouseMoved 15', 'mousePressed 15', 'mouseReleased 15']);
});
