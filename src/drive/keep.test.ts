import { describe, expect, it } from 'vitest';
import type { Flows, GoalFlow } from './flows.js';
import { createFlows } from './fixture.js';
import { keepFlow, type Sites, type Workflows } from './keep.js';

const KEY = { hands: 'browser', origin: 'https://app.example', goal: 'add milk' };
const steps = [{ step: 'click', role: 'button', name: 'Add' }, { step: 'wait', signal: 'idle' }] as const;
const flow = (path: string): { readonly step: (typeof steps)[number]; readonly print: { text: string; path: string } | null }[] => [{ step: steps[0], print: { text: 'Add', path } }, { step: steps[1], print: null }];

type Rig = { readonly flows: Flows; readonly sites: Sites; readonly written: { origin: string; goal: string; steps: readonly unknown[]; kind: 'new' | 'fix' }[]; readonly logged: string[]; readonly deps: Parameters<typeof keepFlow>[0] };
const rig = (): Rig => {
  const flows = createFlows();
  const written: Rig['written'] = [];
  const logged: string[] = [];
  const sites: Sites = { write: (o) => { written.push(o); }, steps: () => Promise.resolve({ steps: null, note: '' }) };
  return { flows, sites, written, logged, deps: { flows, sites, workflows: null, hands: 'browser', log: (l) => { logged.push(l); } } };
};

/** A done goal left nothing kept, on a daemon with no module. */
const unkept = (r: Rig, done: Parameters<typeof keepFlow>[2]): void => {
  keepFlow({ ...r.deps, sites: null }, KEY, done, { kept: null, start: 'https://app.example/list', requests: [] });
  expect(r.flows.get(KEY)).toBeNull();
};

describe('keepFlow (T8): what a done goal leaves', () => {
  it('a first goal is kept and the module written; the same run again counts; a moved element renews; a healed flow supersedes and fixes the module', () => {
    const r = rig();
    keepFlow(r.deps, KEY, { flow: flow('main>button'), askedFor: false }, { kept: null, start: 'https://app.example/list', requests: [{ method: 'GET', url: 'https://app.example/list', type: 'html' }] });
    const kept = r.flows.get(KEY);
    expect(kept?.steps).toEqual(steps);
    expect(kept?.requests).toEqual([{ method: 'GET', url: 'https://app.example/list', type: 'html' }]);
    expect(r.written).toEqual([{ origin: 'https://app.example', goal: 'add milk', steps, kind: 'new' }]);
    expect(r.logged).toEqual(['browser: the flow is kept — 2 steps for “add milk” on https://app.example']);
    // As it was: one more run, nothing written, nothing said.
    keepFlow(r.deps, KEY, { flow: flow('main>button'), askedFor: false }, { kept, start: 'https://app.example/list', requests: [] });
    expect(r.flows.get(KEY)?.id).toBe(kept?.id);
    expect(r.flows.get(KEY)?.okRuns).toBe(2);
    expect(r.written).toHaveLength(1);
    expect(r.logged).toHaveLength(1);
    // The button moved: the step is stale, the flow stands, renewed under a new row — the module untouched.
    keepFlow(r.deps, KEY, { flow: flow('footer>button'), askedFor: false }, { kept: r.flows.get(KEY), start: 'https://app.example/list', requests: [] });
    const renewed = r.flows.get(KEY);
    expect(renewed?.id).not.toBe(kept?.id);
    expect(renewed?.prints).toEqual([{ text: 'Add', path: 'footer>button' }, null]);
    expect(r.written).toHaveLength(1);
    expect(r.logged.at(-1)).toBe('browser: the flow stands, renewed — step 1 click "Add" moved: "Add" at main>button → "Add" at footer>button');
    // Healed on the ladder: the steps differ, the module is fixed for this goal alone.
    keepFlow(r.deps, KEY, { flow: [{ step: { step: 'click', role: 'button', name: 'Add item' }, print: { text: 'Add item', path: 'footer>button' } }], askedFor: false }, { kept: renewed, start: 'https://app.example/list', requests: [] });
    expect(r.flows.get(KEY)?.steps).toEqual([{ step: 'click', role: 'button', name: 'Add item' }]);
    expect(r.written.at(-1)).toEqual({ origin: 'https://app.example', goal: 'add milk', steps: [{ step: 'click', role: 'button', name: 'Add item' }], kind: 'fix' });
    expect(r.logged.at(-1)).toBe('browser: the flow is healed — 1 steps now for “add milk” on https://app.example');
  });

  it('after every flow kept, the workflow its goal has across sites is learned from every site\'s flow — and said when new (T9)', () => {
    const r = rig();
    const learned: { key: string; sites: readonly string[] }[] = [];
    let say: string | null = null;
    const workflows: Workflows = { learn: (key, flows: readonly GoalFlow[]) => { learned.push({ key: `${key.hands}|${key.origin}|${key.goal}`, sites: flows.map((f) => f.origin) }); return say; }, offered: () => [] };
    const deps = { ...r.deps, workflows };
    keepFlow(deps, KEY, { flow: flow('main>button'), askedFor: false }, { kept: null, start: 'https://app.example/list', requests: [] });
    say = 'a workflow for “add milk” is learned — 2 steps, 1 find slots, from 2 sites';
    keepFlow(deps, { ...KEY, origin: 'https://other.example' }, { flow: flow('main>button'), askedFor: false }, { kept: null, start: 'https://other.example/', requests: [] });
    expect(learned).toEqual([{ key: 'browser|https://app.example|add milk', sites: ['https://app.example'] }, { key: 'browser|https://other.example|add milk', sites: ['https://app.example', 'https://other.example'] }]);
    expect(r.logged.at(-1)).toBe('browser: a workflow for “add milk” is learned — 2 steps, 1 find slots, from 2 sites');
    // A run as it was learns too (the workflow is reconfirmed); a goal that asked learns nothing.
    keepFlow(deps, KEY, { flow: flow('main>button'), askedFor: false }, { kept: r.flows.get(KEY), start: 'https://app.example/list', requests: [] });
    keepFlow(deps, KEY, { flow: flow('main>button'), askedFor: true }, { kept: r.flows.get(KEY), start: 'https://app.example/list', requests: [] });
    expect(learned).toHaveLength(3);
  });

  it('keeps nothing of a goal that asked the user for something, nor of one no step ran for, and writes no module on a daemon with none', () => {
    const r = rig();
    unkept(r, { flow: flow('main>button'), askedFor: true });
    // Found already met, on the validator's word: nothing to run and nothing to check next time, so nothing kept.
    unkept(r, { flow: [], askedFor: false });
    expect(r.logged).toEqual(['browser: the flow is not kept — it needed something you typed', 'browser: the flow is not kept — no step ran and nothing was checked']);
    keepFlow({ ...r.deps, sites: null }, KEY, { flow: flow('main>button'), askedFor: false }, { kept: null, start: 'https://app.example/list', requests: [] });
    expect(r.flows.get(KEY)?.steps).toEqual(steps);
    expect(r.written).toEqual([]);
  });

  it('keeps no flow with a step that could not find its control again: one by a ref alone, or one that names nothing to act on', () => {
    const r = rig();
    const lost = (step: Parameters<typeof keepFlow>[2]['flow'][number]['step']): void => { unkept(r, { flow: [{ step, print: null }, { step: steps[1], print: null }], askedFor: false }); };
    lost({ step: 'click', ref: 'e5' });
    lost({ step: 'click' });
    lost({ step: 'type', ref: 'e3', text: 'milk' });
    lost({ step: 'select', value: 'Dark' });
    lost({ step: 'hover', name: '' });
    lost({ step: 'scroll', ref: 'e9' });
    lost({ step: 'click', ref: 'e5', name: 'Add' });
    expect(r.logged).toEqual(Array.from({ length: 7 }, () => 'browser: the flow is not kept — a step acts on a control with no name to find it by next time'));
    expect(r.written).toEqual([]);
    // A scroll that names nothing moves the page, and a step by its words finds its control: those are kept.
    keepFlow(r.deps, KEY, { flow: [{ step: { step: 'scroll', dir: 'down' }, print: null }, ...flow('main>button')], askedFor: false }, { kept: null, start: 'https://app.example/list', requests: [] });
    expect(r.flows.get(KEY)?.steps).toEqual([{ step: 'scroll', dir: 'down' }, ...steps]);
    // Row ids count from 1: the one flow kept here is the first put, so the seven above put nothing.
    expect(r.flows.get(KEY)?.id).toBe(1);
  });
});
