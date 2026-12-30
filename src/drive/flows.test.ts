import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ref } from '../browser/protocol.js';
import { openStore } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { flowsOn, keptStep, samePrints, sameSteps, talkedBy, type Flow, type Flows } from './flows.js';
import { createFlows } from './fixture.js';
import type { Look } from './hands.js';

const refs: Ref[] = [
  { ref: 'e1', role: 'textbox', name: 'New item', box: { x: 0, y: 0, w: 1, h: 1 }, path: 'main>label>input' },
  { ref: 'e2', role: 'button', name: 'Add', box: { x: 0, y: 0, w: 1, h: 1 }, path: 'main>button' },
];
const look = (lines: readonly string[], list: readonly Ref[] = refs): Look => ({ kept: { tabId: 1, route: 0, routes: {}, refs: list, lines, fingerprint: 'f' }, diff: [], text: '', title: '', where: 'https://app.example/list' });
const written = look(['textbox "New item" [e1]', 'button "Add" [e2]']);
const KEY = { hands: 'browser', origin: 'https://app.example', goal: 'Add milk' };
/** The click carries its outcome (T48): a flow keeps it with the step, through the store's JSON and back. */
const flow: Flow = { start: 'https://app.example/list', steps: [{ step: 'click', role: 'button', name: 'Add', outcome: 'milk is on the list for good' }, { step: 'wait', signal: 'idle' }], prints: [{ text: 'Add', path: 'main>button' }, null], requests: [{ method: 'GET', url: 'https://app.example/list', type: 'html' }] };

const cache = (f: Flows): void => {
  expect(f.get(KEY)).toBeNull();
  const id = f.put(KEY, flow);
  expect(id).toBeGreaterThan(0);
  const kept = f.get({ ...KEY, goal: 'add milk.' });
  expect(kept?.steps).toEqual(flow.steps);
  expect(kept?.prints).toEqual(flow.prints);
  expect(kept?.requests).toEqual(flow.requests);
  expect(kept?.module).toBeNull();
  expect(kept?.okRuns).toBe(1);
  f.ran(id);
  f.module(id, 'app.example.ts');
  expect(f.get(KEY)?.okRuns).toBe(2);
  expect(f.get(KEY)?.module).toBe('app.example.ts');
  superseded(f, id);
};

const superseded = (f: Flows, id: number): void => {
  const again = f.put(KEY, { ...flow, steps: [{ step: 'wait', signal: 'idle' }], prints: [null] });
  expect(again).not.toBe(id);
  expect(f.get(KEY)?.id).toBe(again);
  expect(f.get(KEY)?.module).toBe('app.example.ts');
  everywhere(f);
  f.drop(again);
  expect(f.get(KEY)).toBeNull();
};

/** The goal's flow on every site (T9): this site's as it stands now, another site's beside it — never another
 *  goal's, never the phone's. */
const everywhere = (f: Flows): void => {
  f.put({ ...KEY, origin: 'https://other.example' }, flow);
  f.put({ ...KEY, goal: 'add eggs' }, flow);
  f.put({ ...KEY, hands: 'device', origin: 'com.app' }, flow);
  expect(f.everywhere({ ...KEY, goal: 'ADD MILK' })).toEqual([
    { origin: 'https://app.example', steps: [{ step: 'wait', signal: 'idle' }] },
    { origin: 'https://other.example', steps: flow.steps },
  ]);
};

describe('the flow cache (T8)', () => {
  it('keeps a step by its words with its print: the ref resolved in the tree the plan was written on, the place in the tree it ran on', () => {
    expect(keptStep({ step: 'click', ref: 'e2' }, written, written)).toEqual({ step: { step: 'click', role: 'button', name: 'Add' }, print: { text: 'Add', path: 'main>button' } });
    // The outcome the plan wrote for a press (T48) stays with the step once it is by its words.
    expect(keptStep({ step: 'click', ref: 'e2', outcome: 'the list is wiped' }, written, written).step).toEqual({ step: 'click', role: 'button', name: 'Add', outcome: 'the list is wiped' });
    expect(keptStep({ step: 'type', ref: 'e1', text: 'milk' }, written, written)).toEqual({ step: { step: 'type', text: 'milk', role: 'textbox', name: 'New item' }, print: { text: 'New item', path: 'main>label>input' } });
    // Already by its words: the print is read off the tree it ran on, where the button stands now.
    const moved = look(['button "Add" [e9]'], [{ ref: 'e9', role: 'button', name: 'Add', box: { x: 0, y: 0, w: 1, h: 1 }, path: 'footer>button' }]);
    expect(keptStep({ step: 'click', role: 'button', name: 'Add' }, written, moved)).toEqual({ step: { step: 'click', role: 'button', name: 'Add' }, print: { text: 'Add', path: 'footer>button' } });
    // A ref the tree never listed, and a step that names nothing: no print, the step as it is.
    expect(keptStep({ step: 'click', ref: 'e7' }, written, written)).toEqual({ step: { step: 'click', ref: 'e7' }, print: null });
    expect(keptStep({ step: 'wait', signal: 'idle' }, written, written)).toEqual({ step: { step: 'wait', signal: 'idle' }, print: null });
    // A tree from before T8 lists no path: the print says so with '', never a guess.
    const pathless = look(['button "Add" [e2]'], [{ ref: 'e2', role: 'button', name: 'Add', box: { x: 0, y: 0, w: 1, h: 1 } }]);
    expect(keptStep({ step: 'click', ref: 'e2' }, pathless, pathless).print).toEqual({ text: 'Add', path: '' });
  });

  it('keeps a print for a step by its words only where exactly one row has that name, case aside', () => {
    const add = { step: 'click', role: 'button', name: 'Add' } as const;
    const row = (ref: string, name: string, path: string): Ref => ({ ref, role: 'button', name, box: { x: 0, y: 0, w: 1, h: 1 }, path });
    const printOn = (...rows: Ref[]): unknown => keptStep(add, written, look(rows.map((r) => `button "${r.name}" [${r.ref}]`), rows));
    expect(printOn(row('e1', 'Add', 'main>button'), row('e2', 'Add', 'footer>button'))).toEqual({ step: add, print: null });
    expect(printOn(row('e1', 'Add item', 'main>button'))).toEqual({ step: add, print: null });
    expect(printOn(row('e1', 'ADD', 'main>button'))).toEqual({ step: add, print: { text: 'ADD', path: 'main>button' } });
  });

  it('tells the same steps and the same prints from moved ones', () => {
    expect(sameSteps(flow.steps, [...flow.steps])).toBe(true);
    expect(sameSteps(flow.steps, [{ step: 'click', role: 'button', name: 'Add' }])).toBe(false);
    expect(samePrints(flow.prints, [{ text: 'Add', path: 'main>button' }, null])).toBe(true);
    expect(samePrints(flow.prints, [{ text: 'Add', path: 'footer>button' }, null])).toBe(false);
  });

  it('in memory: put, get by the goal\'s key, ran, module, supersede, drop', () => {
    cache(createFlows());
  });

  it('on the store: the same, across a close and an open — and a row whose JSON is not the shape reads as empty', async () => {
    const path = join(await tempDir(), 'flows.sqlite');
    const first = openStore(path);
    if (!first.ok) throw new Error(first.error.message);
    cache(flowsOn(first.value));
    const id = flowsOn(first.value).put(KEY, flow);
    first.value.close();
    const second = openStore(path);
    if (!second.ok) throw new Error(second.error.message);
    const f = flowsOn(second.value);
    expect(f.get(KEY)?.id).toBe(id);
    expect(f.get(KEY)?.steps).toEqual(flow.steps);
    second.value.keepFlow({ hands: 'browser', origin: 'https://app.example', goalKey: 'broken', goal: 'broken', start: '', steps: 'not json', fingerprint: '[', requests: '{}', pays: false }, 1);
    expect(f.get({ ...KEY, goal: 'broken' })).toEqual(expect.objectContaining({ steps: [], prints: [], requests: [] }));
    // Whether the goal pays is kept with it; a row from before that was recorded is planned again, never run as it is.
    expect(f.get(KEY)?.pays).toBeUndefined();
    f.put({ ...KEY, goal: 'buy milk' }, { ...flow, pays: true });
    second.value.keepFlow({ hands: 'browser', origin: 'https://app.example', goalKey: 'buy eggs', goal: 'buy eggs', start: '', steps: JSON.stringify(flow.steps), fingerprint: '[]', requests: '[]' }, 1);
    expect([f.get({ ...KEY, goal: 'buy milk' })?.pays, f.get({ ...KEY, goal: 'buy eggs' })]).toEqual([true, null]);
    const run = f.onSite('browser', 'https://app.example').map((x) => [x.goal, x.pays]);
    expect(run).toContainEqual(['buy milk', true]);
    expect(run.map(([goal]) => goal)).not.toContain('buy eggs');
    // A row kept before with a step that cannot find its control again is run by neither engine, nor offered.
    for (const [hands, kept] of [['browser', [{ step: 'click', ref: 'e5' }]], [talkedBy('browser'), [{ step: 'click' }]]] as const) {
      second.value.keepFlow({ hands, origin: 'https://app.example', goalKey: 'clear list', goal: 'clear list', start: '', steps: JSON.stringify(kept), fingerprint: '[null]', requests: '[]', pays: false }, 1);
      expect(f.get({ hands, origin: 'https://app.example', goal: 'clear list' })).toBeNull();
      expect(f.onSite(hands, 'https://app.example').map((x) => x.goal)).not.toContain('clear list');
      expect(f.everywhere({ hands, origin: 'https://app.example', goal: 'clear list' })).toEqual([]);
    }
    second.value.close();
  });
});
