import { describe, expect, it } from 'vitest';
import { attachTab, type CdpTab } from './cdp-tab.js';
import { isRecord, type Cdp, type Params } from './cdp.js';
import { WORLD } from './page-scripts.js';
import type { Answer, Fact, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
const SNAPSHOT: Answer = { of: 'snapshot', refs: [], text: '', more: 0 };
const FIRST: Step = { step: 'click', ref: 'r1' };
const SECOND: Step = { step: 'click', ref: 'r2' };
const PROGRAM: readonly Step[] = [FIRST, { step: 'dialog', answer: 'dismiss' }, SECOND];

/** The real tab forwarder with an in-memory CDP wire; no browser or page scripts are launched. */
const attached = async (failed?: RunAnswer, navigated: () => Params = () => ({}), pushed: (f: Fact) => void = () => undefined, asking: () => void = () => undefined): Promise<{ readonly tab: CdpTab; readonly messages: Params[]; /** An event of the tab's. */ readonly say: (method: string, params: Params) => void }> => {
  const hearing = new Set<Parameters<Cdp['on']>[0]>();
  const say = (method: string, params: Params): void => { for (const hear of hearing) hear(method, params, 'session'); };
  const messages: Params[] = [];
  const evaluated = (params: Params): Params => {
    const expression = params['expression'];
    if (typeof expression !== 'string' || !expression.startsWith('__briefyAsk(')) return {};
    const message: unknown = JSON.parse(expression.slice('__briefyAsk('.length, -1));
    if (!isRecord(message)) throw new Error('expected a page request');
    messages.push(message);
    asking();
    const steps = message['steps'];
    const value = message['type'] === 'run' ? failed ?? { of: 'run', done: Array.isArray(steps) ? steps.length : 0, error: '', facts: [] } : SNAPSHOT;
    return { result: { value } };
  };
  const cdp: Cdp = {
    call: (method, params = {}) => {
      if (method === 'Target.attachToTarget') return Promise.resolve({ sessionId: 'session' });
      if (method === 'Page.getFrameTree') return Promise.resolve({ frameTree: { frame: { id: 'main', url: 'https://example.test/' } } });
      if (method === 'Page.navigate') return Promise.resolve(navigated());
      return Promise.resolve().then(() => (method === 'Runtime.evaluate' ? evaluated(params) : {}));
    },
    on: (listener) => {
      hearing.add(listener);
      return () => { hearing.delete(listener); };
    },
    onClose: () => undefined,
    close: () => undefined,
  };
  const made = await attachTab({ cdp, scripts: { world: '', main: '' }, tabId: 1, targetId: 'target', pushed });
  if (!made.ok) throw new Error(made.error);
  say('Runtime.executionContextCreated', { context: { id: 1, name: WORLD, auxData: { frameId: 'main' } } });
  return { tab: made.value, messages, say };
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

  it('asks a read again of the document that came, and a program never', async () => {
    let leaves = (): void => undefined;
    const { tab, messages, say } = await attached(undefined, undefined, undefined, () => { leaves(); });
    const next = (id: number): void => {
      say('Runtime.executionContextDestroyed', { executionContextId: id - 1 });
      say('Page.frameNavigated', { frame: { id: 'main', url: `https://example.test/${String(id)}` } });
      say('Runtime.executionContextCreated', { context: { id, name: WORLD, auxData: { frameId: 'main' } } });
      say('Page.loadEventFired', {});
    };
    const leaving = (id: number): (() => void) => () => {
      leaves = () => undefined;
      next(id);
      throw new Error('Cannot find context with specified id');
    };
    leaves = leaving(2);
    expect(await tab.askMirror({ type: 'get_text' })).toEqual(SNAPSHOT);
    expect(messages.splice(0)).toEqual([{ type: 'get_text' }, { type: 'get_text' }]);
    leaves = leaving(3);
    await tab.run([FIRST]);
    expect(messages).toEqual([{ type: 'run', steps: [FIRST] }]);
  });

  it('stops after a refused target without sending later segments', async () => {
    const failed: RunAnswer = { of: 'run', done: 0, error: 'step 1 click: r1 changed since it was read', facts: [] };
    const { tab, messages } = await attached(failed);
    const observations = { r1: 'original-one', r2: 'original-two' };
    expect(await tab.run(PROGRAM, undefined, observations)).toEqual(failed);
    expect(messages).toEqual([{ type: 'run', steps: [FIRST], observations }]);
  });
});

describe('a tab sent to an address', () => {
  const TO = 'https://example.test/next', THERE: Answer = { of: 'navigate', tabId: 1, url: TO };
  const page = (loaderId: string): Params => ({ frame: { id: 'main', url: TO, loaderId } });

  it('answers once that page is there, not while the one before it is still coming in', async () => {
    const answers: Answer[] = [];
    const { tab, say } = await attached(undefined, () => {
      say('Page.frameNavigated', page('before'));
      return { frameId: 'main', loaderId: 'next' };
    });
    const sent = tab.navigate(TO).then((answer) => answers.push(answer));
    // Every step that waits on nothing outside is done by then.
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(answers).toEqual([]);
    say('Page.frameNavigated', page('next'));
    await sent;
    expect(answers).toEqual([THERE]);
  });

  it('says the address of a tab that had come to it before it was attached', async () => {
    const facts: Fact[] = [];
    await attached(undefined, undefined, (f) => { facts.push(f); });
    expect(facts).toContainEqual({ kind: 'route', data: { url: 'https://example.test/' } });
  });

  it.each([
    ['a file to save', { loaderId: 'next', errorText: 'net::ERR_ABORTED', isDownload: true }],
    ['an address that cannot be reached', { loaderId: 'next', errorText: 'net::ERR_CONNECTION_REFUSED' }],
    ['a place on the page it is on', {}],
  ])('waits for no page where none comes: %s', async (_, answer) => {
    const { tab } = await attached(undefined, () => ({ frameId: 'main', ...answer }));
    expect(await tab.navigate(TO)).toEqual(THERE);
  });
});
