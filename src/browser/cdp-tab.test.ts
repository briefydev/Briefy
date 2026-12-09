import { describe, expect, it } from 'vitest';
import { listeners } from '../core/listeners.js';
import { attachTab, type CdpTab } from './cdp-tab.js';
import { isRecord, type Cdp, type Params } from './cdp.js';
import { WORLD } from './page-scripts.js';
import type { Answer, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
const SNAPSHOT: Answer = { of: 'snapshot', refs: [], text: '', more: 0 };
const FIRST: Step = { step: 'click', ref: 'r1' };
const SECOND: Step = { step: 'click', ref: 'r2' };
const PROGRAM: readonly Step[] = [FIRST, { step: 'dialog', answer: 'dismiss' }, SECOND];

/** The real tab forwarder with an in-memory CDP wire; no browser or page scripts are launched. */
const attached = async (failed?: RunAnswer): Promise<{ readonly tab: CdpTab; readonly messages: Params[] }> => {
  const contextReady = listeners();
  const messages: Params[] = [];
  const evaluated = (params: Params): Params => {
    const expression = params['expression'];
    if (typeof expression !== 'string' || !expression.startsWith('__briefyAsk(')) return {};
    const message: unknown = JSON.parse(expression.slice('__briefyAsk('.length, -1));
    if (!isRecord(message)) throw new Error('expected a page request');
    messages.push(message);
    const steps = message['steps'];
    const value = message['type'] === 'run' ? failed ?? { of: 'run', done: Array.isArray(steps) ? steps.length : 0, error: '', facts: [] } : SNAPSHOT;
    return { result: { value } };
  };
  const cdp: Cdp = {
    call: (method, params = {}) => {
      if (method === 'Target.attachToTarget') return Promise.resolve({ sessionId: 'session' });
      if (method === 'Page.getFrameTree') return Promise.resolve({ frameTree: { frame: { id: 'main', url: 'https://example.test/' } } });
      return Promise.resolve(method === 'Runtime.evaluate' ? evaluated(params) : {});
    },
    on: (listener) => contextReady.changed(() => { listener('Runtime.executionContextCreated', { context: { id: 1, name: WORLD, auxData: { frameId: 'main' } } }, 'session'); }),
    onClose: () => undefined,
    close: () => undefined,
  };
  const made = await attachTab({ cdp, scripts: { world: '', main: '' }, tabId: 1, targetId: 'target', pushed: () => undefined });
  if (!made.ok) throw new Error(made.error);
  contextReady.moved();
  return { tab: made.value, messages };
};

describe('CDP observation forwarding', () => {
  it('preserves snapshot bindings and the original bindings through every dialog segment', async () => {
    const { tab, messages } = await attached();
    const observations = { r1: 'original-one', r2: 'original-two' };
    expect(await tab.askMirror({ type: 'snapshot', filter: 'interactive', observations })).toEqual(SNAPSHOT);
    expect(await tab.run(PROGRAM, undefined, observations)).toEqual({ of: 'run', done: PROGRAM.length, error: '', facts: [] });
    expect(messages).toEqual([
      { type: 'snapshot', filter: 'interactive', observations },
      { type: 'run', steps: [FIRST], observations },
      { type: 'run', steps: [SECOND], observations },
    ]);
  });

  it.each([undefined, {}])('preserves omitted and empty observation maps: %j', async (observations) => {
    const { tab, messages } = await attached();
    const binding = observations === undefined ? {} : { observations };
    await tab.askMirror({ type: 'snapshot', filter: 'all', ...binding });
    await tab.run([FIRST], undefined, observations);
    expect(messages).toEqual([
      { type: 'snapshot', filter: 'all', ...binding },
      { type: 'run', steps: [FIRST], ...binding },
    ]);
  });

  it('stops after a refused target without sending later segments', async () => {
    const failed: RunAnswer = { of: 'run', done: 0, error: 'step 1 click: r1 changed since it was read', facts: [] };
    const { tab, messages } = await attached(failed);
    const observations = { r1: 'original-one', r2: 'original-two' };
    expect(await tab.run(PROGRAM, undefined, observations)).toEqual(failed);
    expect(messages).toEqual([{ type: 'run', steps: [FIRST], observations }]);
  });
});
