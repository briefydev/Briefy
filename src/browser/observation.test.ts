import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { scriptedBrowser } from '../drive/fixture.js';
import type { Look } from '../drive/hands.js';
import { openTab, type Driven } from './execute.js';
import type { Answer, Asked, Box, Ref } from './protocol.js';

const TAB = 701;
const OLD: Box = { x: 10, y: 20, w: 80, h: 24 };
const FRESH: Box = { x: 40, y: 60, w: 80, h: 24 };
const OFFSCREEN: Box = { ...OLD, y: 900 };
const target = (ref: string): Ref => ({ ref, role: 'button', name: ref, box: OLD, observation: `original:${ref}` });
const snapshot = (refs: readonly Ref[]): Answer => ({ of: 'snapshot', refs: [...refs], text: refs.map((ref) => `${ref.role} "${ref.name}" [${ref.ref}]`).join('\n'), more: 0, view: { w: 800, h: 600 } });
const NATIVE: Extract<Answer, { of: 'run' }> = { of: 'run', done: 0, error: 'step 1 click: real input required', facts: [], untrusted: 0, real: true, box: OLD };
type Observed = { readonly tab: Driven; readonly basis: Look; readonly asked: Asked[] };
const nativePresses = (asked: readonly Asked[]): Extract<Asked, { type: 'press' }>[] => asked.filter((call): call is Extract<Asked, { type: 'press' }> => call.type === 'press' && call.box !== undefined);

const ordinary = (call: Asked, refs: readonly Ref[]): Answer => {
  if (call.type === 'navigate') return { of: 'navigate', tabId: TAB, url: call.url };
  if (call.type === 'snapshot') return snapshot(refs);
  if (call.type === 'get_text') return { of: 'get_text', title: 'Observed', text: 'Ready', table: null };
  if (call.type === 'press') return { of: 'press', trusted: true };
  if (call.type === 'cdp') return { of: 'cdp', result: {}, event: null };
  throw new Error(`unexpected ${call.type}`);
};

/** Shared host execution with a scripted wire; each test keeps the actual look used by its plan. */
const onObserved = async (refs: readonly Ref[], answer: (call: Asked) => Answer | undefined, check: (o: Observed) => Promise<void>): Promise<void> => {
  const { link, asked } = scriptedBrowser(TAB, (call) => ok(answer(call) ?? ordinary(call, refs)), { loaded: () => true });
  const opened = await openTab(link, 'https://example.test/observed');
  if (!opened.ok) throw new Error(opened.error);
  const tab = opened.value;
  try {
    const looked = await tab.look();
    if (!looked.ok) throw new Error(looked.error);
    await check({ tab, basis: looked.value, asked });
  } finally {
    tab.close();
  }
};

describe('actions bound to their original observation', () => {
  it('keeps the completed prefix when fallback validation fails and dispatches no second press', async () => {
    await onObserved([target('e1')], (call) => {
      if (call.type === 'run') return { of: 'run', done: 1, error: 'step 2 expect: text does not hold', facts: [], untrusted: 0, box: OLD };
      if (call.type === 'snapshot' && call.observations !== undefined) return { of: 'error', code: 'changed', text: 'e1 changed since it was read: name changed' };
      return undefined;
    }, async ({ tab, basis, asked }) => {
      const ran = await tab.run([{ step: 'click', ref: 'e1' }, { step: 'expect', fact: 'text', value: 'Done' }], basis);
      expect(ran).toMatchObject({ ok: true, value: { done: 1, error: 'step 1 click: browser: e1 changed since it was read: name changed; native fallback was not dispatched' } });
      expect(asked.filter((call) => call.type === 'run')).toHaveLength(1);
      expect(nativePresses(asked)).toEqual([]);
      expect(asked.filter((call) => call.type === 'snapshot').at(-1)).toMatchObject({ observations: { e1: 'original:e1' } });
    });
  });

  it('sends a press on a control read as one that pays declared so, whatever its plan declared', async () => {
    await onObserved([{ ...target('e1'), pays: true }, target('e2')], (call) => (call.type === 'run' ? { of: 'run', done: 2, error: '', facts: [] } : undefined), async ({ tab, basis, asked }) => {
      await tab.run([{ step: 'click', ref: 'e1', does: 'changes' }, { step: 'click', ref: 'e2', does: 'changes' }], basis);
      expect(asked.flatMap((call) => (call.type === 'run' ? call.steps : []))).toMatchObject([{ ref: 'e1', does: 'pays' }, { ref: 'e2', does: 'changes' }]);
    });
  });

  it('keeps the plan binding after an unrelated look and uses freshly validated fallback geometry', async () => {
    let reads = 0;
    await onObserved([target('e1')], (call) => {
      if (call.type === 'run') return NATIVE;
      if (call.type !== 'snapshot') return undefined;
      reads += 1;
      return snapshot([{ ...target('e1'), observation: reads === 1 ? 'original:e1' : 'later-read', box: call.observations === undefined ? OLD : FRESH }]);
    }, async ({ tab, basis, asked }) => {
      expect((await tab.look()).ok).toBe(true);
      expect(await tab.run([{ step: 'click', ref: 'e1' }], basis)).toMatchObject({ ok: true, value: { done: 1, error: '' } });
      expect(asked.filter((call) => call.type === 'run')).toMatchObject([{ observations: { e1: 'original:e1' } }]);
      expect(asked.filter((call) => call.type === 'snapshot').at(-1)).toMatchObject({ observations: { e1: 'original:e1' } });
      expect(nativePresses(asked)).toEqual([{ type: 'press', tabId: TAB, box: FRESH }]);
      expect(reads).toBe(3);
    });
  });

  it.each([false, true])('filters bindings by frame and preserves guarded child errors (refused: %s)', async (refused) => {
    const frame: Ref = { ...target('e2'), role: 'iframe', holds: 2, box: { x: 100, y: 200, w: 500, h: 300 } };
    await onObserved([target('e1'), frame], (call) => {
      if (call.type === 'run') return call.frame === 2 ? NATIVE : { of: 'run', done: call.steps.length, error: '', facts: [] };
      if (call.type !== 'snapshot' || call.frame !== 2) return undefined;
      if (refused && call.observations !== undefined) return { of: 'error', code: 'changed', text: 'f2.e1 changed since it was read: href changed' };
      return snapshot([{ ...target('f2.e1'), frame: 2, box: FRESH }]);
    }, async ({ tab, basis, asked }) => {
      const ran = await tab.run([{ step: 'click', ref: 'e1' }, { step: 'click', ref: 'f2.e1' }], basis);
      expect(ran).toMatchObject({ ok: true, value: { done: refused ? 1 : 2, error: refused ? 'step 2 click: browser: f2.e1 changed since it was read: href changed; native fallback was not dispatched' : '' } });
      const runs = asked.filter((call) => call.type === 'run');
      expect(runs.map((call) => [call.frame, call.observations])).toEqual([[undefined, { e1: 'original:e1' }], [2, { 'f2.e1': 'original:f2.e1' }]]);
      const reads = asked.filter((call) => call.type === 'snapshot');
      expect(reads.map((call) => [call.frame, call.observations])).toEqual([[undefined, undefined], [2, undefined], [undefined, undefined], [2, { 'f2.e1': 'original:f2.e1' }]]);
      expect(nativePresses(asked)).toEqual(refused ? [] : [{ type: 'press', tabId: TAB, box: { ...FRESH, x: 140, y: 260 } }]);
    });
  });

  it('keeps the original hand binding on every geometry read after scrolling', async () => {
    let scrolled = false;
    let geometryReads = 0;
    await onObserved([{ ...target('e1'), box: OFFSCREEN }], (call) => {
      if (call.type === 'run') {
        scrolled = true;
        return { of: 'run', done: call.steps.length, error: '', facts: [] };
      }
      if (call.type !== 'snapshot' || call.observations === undefined) return undefined;
      geometryReads += 1;
      return snapshot([{ ...target('e1'), observation: `geometry:${String(geometryReads)}`, box: scrolled ? FRESH : OFFSCREEN }]);
    }, async ({ tab, basis, asked }) => {
      expect(await tab.run([{ step: 'pointer', path: [{ ref: 'e1' }] }], basis)).toMatchObject({ ok: true, value: { done: 1, error: '' } });
      const reads = asked.filter((call) => call.type === 'snapshot').slice(1);
      expect(reads.map((call) => call.observations)).toEqual(Array.from({ length: 3 }, () => ({ e1: 'original:e1' })));
      expect(asked.filter((call) => call.type === 'run')).toMatchObject([{ steps: [{ step: 'scroll', ref: 'e1' }], observations: { e1: 'original:e1' } }]);
      const presses = asked.filter((call) => call.type === 'cdp' && call.method === 'Input.dispatchMouseEvent' && call.params?.['type'] === 'mousePressed');
      expect(presses).toHaveLength(1);
      expect(presses[0]).toMatchObject({ params: { x: 80, y: 72 } });
    });
  });
});
