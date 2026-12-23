import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { localMinute } from '../core/time.js';
import { compileMemory } from './compile.js';
import { createCurator } from './curator.js';
import { openStore, type Store } from './store.js';
import { listMemories, memoryLines } from './view.js';
import { reachableFrom } from './store-memories.js';
import { whyText } from '../harness/why.js';
import { legacyMemory } from './fixture.js';

/** One in-memory store and a bus, the way every test here starts. */
const fresh = (): { store: Store; bus: ReturnType<typeof createBus> } => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw opened.error;
  return { store: opened.value, bus: createBus() };
};

describe('memory a developer can see', () => {
  it.each([
    { kind: 'task', repo: null, tags: ['goal:g19', 'visual-acceptance'], scope: 'goal g19' },
    { kind: 'rule', repo: '/repos/api', tags: ['goal:g77'], scope: 'goal g77 in this repo' },
    { kind: 'rule', repo: null, tags: ['goal:g19', 'goal:g19'], scope: 'goal g19' },
    { kind: 'rule', repo: null, tags: [], scope: 'everywhere' },
    { kind: 'rule', repo: '/repos/api', tags: [], scope: 'this repo' },
    { kind: 'rule', repo: null, tags: ['goal:'], scope: 'scope error: invalid goal scope: goal:' },
    { kind: 'rule', repo: null, tags: ['goal:g19', 'goal:g77'], scope: 'scope error: conflicting goal scopes: goal:g19, goal:g77' },
  ] as const)('shows $scope for stored $kind memory', async ({ kind, repo, tags, scope }) => {
    const { store } = await legacyMemory({
      kind, text: 'Keep every future implementation, fix and review task consistent with the plan',
      tags, source: 'tool:t27', ...(repo === null ? {} : { repo, here: true }),
    });
    onTestFinished(() => { store.close(); });
    const [line = ''] = memoryLines(listMemories(store), Date.now());
    expect(line.endsWith(` · ${scope}`)).toBe(true);
    if (tags.length > 0) expect(line).not.toContain(' · everywhere');
  });

  it('keeps a repo\'s facts to that repo, a new rule to the repo it is said in, and one placed everywhere to everyone', () => {
    const { store, bus } = fresh();
    const here = createCurator(store, bus, '/repos/api');
    const there = createCurator(store, bus, '/repos/site');
    here.propose({ text: 'the api boots with npm start', kind: 'project', source: 'scan' });
    here.propose({ text: 'never push to main', kind: 'rule', source: 'user', here: false });
    here.propose({ text: 'keep the api changelog', kind: 'rule', source: 'user' });
    there.propose({ text: 'the site is built with vite', kind: 'project', source: 'scan' });

    const mine = listMemories(store, { repo: '/repos/api' }).map((m) => m.text);
    expect(mine).toContain('the api boots with npm start');
    expect(mine).toContain('never push to main');
    expect(mine).not.toContain('the site is built with vite');
    // The card a worker gets is the repo's own; the rules travel with every worker.
    expect(compileMemory(store, '/repos/site').card).toContain('vite');
    expect(compileMemory(store, '/repos/site').card).not.toContain('npm start');
    expect(compileMemory(store, '/repos/site').rules).toContain('never push to main');
    expect([compileMemory(store, '/repos/api').rules, compileMemory(store, '/repos/site').rules].map((rules) => rules.includes('keep the api changelog'))).toEqual([true, false]);
    // Unscoped reads still see everything: that is what /memory does without a repo.
    expect(listMemories(store).length).toBe(4);
    // A caller with no repo — a folder git has never seen — sees only what belongs everywhere, and reaches no
    // other repo's fact: the owner's empty folder used to be greeted with another project's card (2026-09-15).
    const bare = store.byKind('project', '');
    expect(bare.ok && bare.value).toEqual([]);
    const found = store.recall('api boots', 5, '');
    expect(found.ok && found.value).toEqual([]);
    expect(compileMemory(store, '').card).toBe('');
    expect(compileMemory(store, '').rules).toContain('never push to main');
    expect(reachableFrom({ repo: '/repos/api' }, '')).toBe(false);
    expect(reachableFrom({ repo: null }, '')).toBe(true);
    store.close();
  });

  it('forgets one fact for good, and says so on the bus', () => {
    const { store, bus } = fresh();
    const seen: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'memory.forgotten') seen.push(`${String(e.id)}:${e.text}`);
    });
    const curator = createCurator(store, bus, '/repos/api');
    const kept = curator.propose({ text: 'the deploy needs a VPN', kind: 'project', source: 'user' });
    expect(kept.ok).toBe(true);
    const id = kept.ok ? kept.value.id : 0;
    expect(curator.forget(id).ok).toBe(true);
    expect(seen).toEqual([`${String(id)}:the deploy needs a VPN`]);
    expect(listMemories(store, { repo: '/repos/api' })).toHaveLength(0);
    expect(curator.forget(id).ok).toBe(false);
    store.close();
  });

  it('shows where a fact came from and how long it has left', () => {
    const { store } = fresh();
    const curator = createCurator(store, createBus(), '/repos/api');
    curator.propose({ text: 'use zod', why: 'vendors reject bare unions', kind: 'decision', source: 'task:3', provenance: 'worker', confidence: 0.9 });
    const [line = ''] = memoryLines(listMemories(store, { kind: 'decision', repo: '/repos/api' }), Date.now());
    expect(line).toContain('decision: use zod');
    expect(line).toContain('why: vendors reject bare unions');
    expect(line).toContain('from task:3 (worker)');
    expect(line).toContain('90% sure');
    expect(line).toContain('expires in 14d');
    store.close();
  });
});

describe('a rule’s row', () => {
  it('ends with where it holds', () => {
    const { store } = fresh();
    createCurator(store, createBus(), '/repos/api').propose({ text: 'never deploy to cloudflare', kind: 'rule', source: 'turn:t1' });
    const [line = ''] = memoryLines(listMemories(store, { kind: 'rule', repo: '/repos/api' }), Date.now());
    expect(line.endsWith(' · this repo')).toBe(true);
    store.close();
  });

  /** A rule kept the way a typed line keeps one, and its id. */
  const keptRule = (): { readonly store: ReturnType<typeof fresh>['store']; readonly id: number } => {
    const { store } = fresh();
    const kept = createCurator(store, createBus(), '/repos/api').propose({ text: 'never run git push', kind: 'rule', tags: [], source: 'turn:t1' });
    return { store, id: kept.ok ? kept.value.id : 0 };
  };

  // `/why` is the rule's answer: when it was kept and where it came from, read back from what the curator wrote.
  it('/why names its birth and source', () => {
    const KEPT = new Date(2026, 9, 20, 9, 5).getTime();
    vi.useFakeTimers({ now: KEPT, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { store, id } = keptRule();
    expect(whyText(store, `m${String(id)}`, '/repos/api').split('\n')).toEqual([`m${String(id)} rule: never run git push`, `born ${localMinute(KEPT)} · from turn:t1 (user)`]);
    store.close();
  });

  // The id as Briefy says it, `m17` in either case; a bare `17` or `#17` is a task's, so it names no memory row.
  it('/why reads a memory id in either case, and never a task’s', () => {
    const { store, id } = keptRule();
    expect(whyText(store, `M${String(id)}`, '/repos/api')).toBe(whyText(store, `m${String(id)}`, '/repos/api'));
    expect([String(id), `#${String(id)}`].map((q) => whyText(store, q, '/repos/api'))).toEqual([`nothing kept matches "${String(id)}"`, `nothing kept matches "#${String(id)}"`]);
    store.close();
  });
});
