import { describe, expect, it, vi } from 'vitest';
import { err, type Result } from '../core/result.js';
import { createCalls } from './calls.js';
import { isThawed, thawing } from './frozen.js';
import { CALL_TIMEOUT_MS, type Answer, type Asked } from './protocol.js';

/** A browser whose first tab is frozen until what runs in it is ended, or for good. `mute`: it closes a tab and does not say so.
 *  `box`: a native dialog stands in the page. */
const browser = (o: { readonly ends: boolean; readonly frozen?: boolean; readonly closes?: boolean; readonly mute?: boolean; readonly box?: boolean }) => {
  const calls = createCalls(), sent: string[] = [];
  let frozen = o.frozen !== false, tab = 1;
  const closing = (tabId: number): Answer | null => {
    if (o.closes === false) return { of: 'error', code: 'no tab', text: 'not ours' };
    const again = tab > 1;
    tab = 2;
    frozen = false;
    return o.mute === true && !again ? null : { of: 'closed', tabId };
  };
  const awake = (call: Asked): Answer => (call.type === 'navigate' ? { of: 'navigate', tabId: tab, url: call.url } : call.type === 'get_text' ? { of: 'get_text', title: 'Two', text: 'words', table: null } : { of: 'cdp', result: {}, event: null });
  const answer = (call: Asked): Answer | null => {
    if (call.type === 'close') return closing(1);
    if (call.type === 'cdp' && call.method === 'Page.handleJavaScriptDialog') {
      if (o.box !== true) return { of: 'error', code: 'cdp', text: 'No dialog is showing' };
      frozen = false;
    }
    if (call.type === 'cdp' && call.method === 'Runtime.terminateExecution' && o.ends) frozen = false;
    if (frozen) return null;
    return awake(call);
  };
  const raw = (call: Asked, { extraMs = 0 }: { readonly extraMs?: number } = {}): Promise<Result<Answer, string>> => calls.ask((m) => {
    sent.push(call.type === 'cdp' ? call.method : call.type);
    const got = answer(call);
    if (got !== null) calls.answered(m.id, got);
  }, call, CALL_TIMEOUT_MS + extraMs);
  return { sent, freezes: () => { frozen = true; }, ask: thawing(raw) };
};
const CODE: Asked = { type: 'cdp', tabId: 1, method: 'Runtime.callFunctionOn' }, TO: Asked = { type: 'navigate', url: 'https://a.test/', caller: 'front' };
const passed = async <T>(p: Promise<T>): Promise<{ readonly got: T; readonly ms: number }> => {
  const began = Date.now();
  let at = 0;
  void p.then(() => { at = Date.now(); });
  await vi.runAllTimersAsync();
  return { got: await p, ms: at - began };
};

describe('a page that answers nothing', () => {
  const faked = (what: string, does: () => Promise<void>): void => { it(what, async () => { vi.useFakeTimers(); try { await does(); } finally { vi.useRealTimers(); } }); };

  faked('has what runs in it ended, and is worked in again', async () => {
    const b = browser({ ends: true }), { got, ms } = await passed(b.ask(CODE));
    expect(got.ok ? '' : got.error).toContain('what ran in it was ended where it stood');
    expect(isThawed(got.ok ? '' : got.error)).toBe(true);
    expect(ms).toBeLessThan(CALL_TIMEOUT_MS + 11_000);
    expect(b.sent).not.toContain('close');
    expect((await b.ask(CODE)).ok).toBe(true);
  });

  faked('is read again once it answers, and an act is never sent again', async () => {
    const read = browser({ ends: true });
    expect((await passed(read.ask({ type: 'get_text', tabId: 1 }))).got).toMatchObject({ ok: true, value: { text: 'words' } });
    const act = browser({ ends: true });
    await passed(act.ask(CODE));
    expect(act.sent.filter((s) => s === 'Runtime.callFunctionOn')).toHaveLength(1);
  });

  faked('loses its tab where nothing helps, and the next call of its caller gets another', async () => {
    const b = browser({ ends: false, frozen: false });
    expect(await b.ask(TO)).toMatchObject({ ok: true, value: { tabId: 1 } });
    b.freezes();
    const { got, ms } = await passed(b.ask(TO));
    expect(got).toMatchObject({ ok: true, value: { tabId: 2 } });
    expect(ms).toBeLessThan(CALL_TIMEOUT_MS);
    expect(b.sent.filter((s) => s === 'close')).toHaveLength(1);
    expect(await b.ask(CODE)).toEqual(err(expect.stringContaining('its tab was closed')));
  });

  faked('is left for another tab at once, where a call that nobody waits for is still out', async () => {
    const b = browser({ ends: false, frozen: false });
    await b.ask(TO);
    b.freezes();
    const code = b.ask(CODE), { got, ms } = await passed(b.ask(TO));
    expect([got, (await code).ok]).toMatchObject([{ ok: true, value: { tabId: 2 } }, false]);
    expect(ms).toBeLessThan(CALL_TIMEOUT_MS);
    expect(b.sent.filter((s) => s === 'close' || s === 'navigate')).toEqual(['navigate', 'close', 'navigate']);
  });

  faked('is said to be frozen where its tab is not Briefy\'s to close', async () => {
    const { got } = await passed(browser({ ends: false, closes: false }).ask(CODE));
    expect(got).toEqual(err(expect.stringContaining('its tab could not be closed')));
  });

  faked('is known to be closed where the browser never says so', async () => {
    const b = browser({ ends: false, mute: true }), { got } = await passed(b.ask(CODE));
    expect(got).toEqual(err(expect.stringContaining('its tab was closed')));
  });

  faked('is not taken for frozen behind a dialog: the dialog is dismissed, and nothing is ended or closed', async () => {
    const b = browser({ ends: true, box: true });
    expect((await passed(b.ask({ type: 'get_text', tabId: 1 }))).got).toMatchObject({ ok: true, value: { text: 'words' } });
    expect(b.sent.filter((s) => s === 'Runtime.terminateExecution' || s === 'close')).toEqual([]);
    const act = browser({ ends: true, box: true }), { got } = await passed(act.ask(CODE));
    expect(isThawed(got.ok ? '' : got.error)).toBe(false);
  });

  faked('leaves its caller a tab of its own where the frozen one is the user\'s', async () => {
    const calls = createCalls(), asked: string[] = [], USERS = 7;
    const b = thawing((call, { extraMs = 0 } = {}) => calls.ask((m) => {
      asked.push(call.type);
      if (call.type === 'navigate') calls.answered(m.id, { of: 'navigate', tabId: 1, url: call.url });
      if (call.type === 'close') calls.answered(m.id, { of: 'error', code: 'no tab', text: 'not one of Briefy\'s' });
    }, call, CALL_TIMEOUT_MS + extraMs));
    await b(TO);
    const { got } = await passed(b({ ...CODE, tabId: USERS }));
    expect(got).toEqual(err(expect.stringContaining('its tab could not be closed')));
    const next = await passed(b(TO));
    expect([next.got, next.ms, asked.filter((s) => s === 'close')]).toMatchObject([{ ok: true, value: { tabId: 1 } }, 0, ['close']]);
  });

  faked('is asked once by two calls that wait on it', async () => {
    const b = browser({ ends: true });
    await passed(Promise.all([b.ask(CODE), b.ask(CODE)]));
    expect(b.sent.filter((s) => s === 'Runtime.terminateExecution')).toHaveLength(1);
  });

  faked('is left as it is where it only takes long, or where the browser is gone', async () => {
    const slow: string[] = [], calls = createCalls();
    const ask = (call: Asked, { extraMs = 0 }: { readonly extraMs?: number } = {}): Promise<Result<Answer, string>> => calls.ask((m) => {
      slow.push(call.type === 'cdp' ? call.method : call.type);
      if (call.type === 'cdp' && call.method === 'Runtime.evaluate') calls.answered(m.id, { of: 'cdp', result: {}, event: null });
    }, call, CALL_TIMEOUT_MS + extraMs);
    expect((await passed(thawing(ask)(CODE))).got).toEqual(err('the browser did not answer cdp within 30 s'));
    expect(slow).toEqual(['Runtime.callFunctionOn', 'Runtime.evaluate']);
    const gone = vi.fn(() => Promise.resolve(err('the browser went away — closed')));
    expect(await thawing(gone)(CODE)).toEqual(err('the browser went away — closed'));
    expect(gone).toHaveBeenCalledTimes(1);
  });
});
