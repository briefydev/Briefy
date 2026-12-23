import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { paths } from '../core/paths.js';
import { goalKey } from '../memory/store-flows.js';
import { openedAt } from '../workers/fixture.js';
import { hostOf, searchBoxOf } from './discover.js';
import { decided, learning, learnOnce, learnSaid, startLearning, type LearnDeps } from './learn.js';
import type { Look } from '../drive/hands.js';

const lookOf = (refs: readonly { readonly ref: string; readonly role: string; readonly name: string }[]): Look => ({ kept: { tabId: 1, route: 0, routes: {}, refs: refs.map((r) => ({ ...r, box: { x: 0, y: 0, w: 1, h: 1 } })), lines: [], fingerprint: '' }, diff: [], text: '', title: '', where: 'https://shop.example/' });

describe('learning', () => {
  it('finds a page\'s search box by its role, else by a field named for searching', () => {
    expect(searchBoxOf(lookOf([{ ref: 'e1', role: 'textbox', name: 'Email' }, { ref: 'e2', role: 'searchbox', name: '' }]))?.ref).toBe('e2');
    expect(searchBoxOf(lookOf([{ ref: 'e1', role: 'textbox', name: 'Email' }, { ref: 'e3', role: 'combobox', name: 'Search products' }]))?.ref).toBe('e3');
    expect(searchBoxOf(lookOf([{ ref: 'e1', role: 'textbox', name: 'Email' }]))).toBeNull();
    expect(hostOf('https://www.shop.example')).toBe('shop.example');
  });

  it('is off until /learn turns it on; a pass keeps a found search as a routine, one site at a time, and skips a site already searched', async () => {
    const store = await openedAt('learn.sqlite');
    let config: Config = DEFAULT_CONFIG;
    const d: LearnDeps = { config: () => config, save: (patch) => { config = { ...config, ...patch }; return Promise.resolve(); }, store, binary: () => Promise.resolve(null), log: () => undefined };
    startLearning(d);
    expect(await learnSaid([])).toContain('idle search discovery off · decisions off');
    expect(await learnSaid(['idle', 'on'])).toContain('throwaway browser signed in to nothing');
    expect(config.learn.idle).toBe(true);
    const flow = (origin: string, goal: string) => ({ hands: 'browser', origin, goalKey: goalKey(goal), goal, start: origin, steps: '[]', fingerprint: '[]', requests: '[]', pays: false });
    store.keepFlow(flow('https://shop.example', 'add milk'), 1);
    store.keepFlow(flow('https://news.example', 'search news.example for cats'), 2);
    const probed: string[] = [];
    // Learning on holds an idle daemon only while a pass runs (`harness/idle.ts`).
    const running: boolean[] = [learning()];
    const said = await learnOnce(d, (_b, origin) => { probed.push(origin); running.push(learning()); return Promise.resolve({ goal: 'search shop.example for briefy', start: origin, steps: [{ step: 'type', name: 'Search', role: 'searchbox', text: 'briefy' }, { step: 'key', text: 'Enter' }], ended: 'https://shop.example/s?q=briefy' }); });
    expect(probed).toEqual(['https://shop.example']);
    expect([...running, learning()]).toEqual([false, true, false]);
    expect(said).toBe('learn: https://shop.example — its search is a routine now (https://shop.example/s?q={1})');
    const kept = store.flowOf('browser', 'https://shop.example', 'search shop.example for briefy');
    expect(kept.ok && kept.value?.ended).toBe('https://shop.example/s?q=briefy');
    expect(await learnOnce(d, () => Promise.resolve(null))).toBeNull();
    store.close();
  });

  it('keeps a plan only when decisions is on, and never one that typed a secret', async () => {
    let config: Config = DEFAULT_CONFIG;
    const store = await openedAt('decided.sqlite');
    startLearning({ config: () => config, save: (patch) => { config = { ...config, ...patch }; return Promise.resolve(); }, store, binary: () => Promise.resolve(null), log: () => undefined });
    const file = join(paths.home, 'learn', 'decisions.jsonl');
    decided({ goal: 'off', where: 'https://a.example', tree: '', text: '', steps: [] });
    await learnSaid(['decisions', 'on']);
    decided({ goal: 'secret', where: 'https://a.example', tree: '', text: '', steps: [{ step: 'type', ref: 'e1', text: '', secret: 'password' }] });
    decided({ goal: 'kept', where: 'https://a.example', tree: 'button "Go" [e1]', text: 'Go', steps: [{ step: 'click', ref: 'e1' }] });
    await new Promise((r) => setTimeout(r, 50));
    const goals = (await readFile(file, 'utf8')).trim().split('\n').map((l) => /"goal":"([^"]*)"/u.exec(l)?.[1]);
    expect(goals).toEqual(['kept']);
    store.close();
  });
});
