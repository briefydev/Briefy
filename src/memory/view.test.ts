import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { localMinute } from '../core/time.js';
import { compileMemory } from './compile.js';
import { createCurator } from './curator.js';
import { openStore, type Store } from './store.js';
import { listMemories, memoryLines, strengthsIn } from './view.js';
import { reachableFrom } from './store-memories.js';
import { HELD } from './rules.js';
import { judgeOf } from '../harness/judge.js';
import { neverRules } from '../harness/never.js';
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
    expect(line).toContain(` · ${scope}${kind === 'rule' ? ' · fired 0×' : ''}`);
    if (tags.length > 0) expect(line).not.toContain(' · everywhere');
  });

  it('keeps a repo\'s facts to that repo and rules to everyone', () => {
    const { store, bus } = fresh();
    const here = createCurator(store, bus, '/repos/api');
    const there = createCurator(store, bus, '/repos/site');
    here.propose({ text: 'the api boots with npm start', kind: 'project', source: 'scan' });
    here.propose({ text: 'never push to main', kind: 'rule', source: 'user' });
    there.propose({ text: 'the site is built with vite', kind: 'project', source: 'scan' });

    const mine = listMemories(store, { repo: '/repos/api' }).map((m) => m.text);
    expect(mine).toContain('the api boots with npm start');
    expect(mine).toContain('never push to main');
    expect(mine).not.toContain('the site is built with vite');
    // The card a worker gets is the repo's own; the rules travel with every worker.
    expect(compileMemory(store, '/repos/site').card).toContain('vite');
    expect(compileMemory(store, '/repos/site').card).not.toContain('npm start');
    expect(compileMemory(store, '/repos/site').rules).toContain('never push to main');
    // Unscoped reads still see everything: that is what /memory does without a repo.
    expect(listMemories(store).length).toBe(3);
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
    curator.propose({ text: 'use zod because vendors reject bare unions', kind: 'decision', source: 'task:3', provenance: 'worker', confidence: 0.9 });
    const [line = ''] = memoryLines(listMemories(store, { kind: 'decision', repo: '/repos/api' }), Date.now());
    expect(line).toContain('decision: use zod');
    expect(line).toContain('why: vendors reject bare unions');
    expect(line).toContain('from task:3 (worker)');
    expect(line).toContain('90% sure');
    expect(line).toContain('expires in 14d');
    store.close();
  });
});

// P11 — every rule shows its strength, its scope and how often it fired. A listing where the advice sits among
// the denials reading exactly like them is how "followed strictly" stops being true without anybody noticing.
describe('a rule’s row says what will actually hold it', () => {
  const ruleLine = (text: string): string => {
    const { store } = fresh();
    createCurator(store, createBus(), '/repos/api').propose({ text, kind: 'rule', source: 'turn:t1' });
    const [line = ''] = memoryLines(listMemories(store, { kind: 'rule', repo: '/repos/api' }), Date.now(), strengthsIn(store));
    store.close();
    return line;
  };

  it('names the enforcer, and never the same word for two different strengths', () => {
    expect(ruleLine('never deploy to cloudflare')).toContain(`judge: ${HELD.judge}`);
    expect(ruleLine("don't merge to main without my permission")).toContain(`ask: ${HELD.ask}`);
    expect(ruleLine('never touch /etc/hosts')).toContain(`jail: ${HELD.jail}`);
    expect(ruleLine('always run npm test before every commit')).toContain(`check: ${HELD.check}`);
    expect(ruleLine('keep functions short')).toContain(`advice: ${HELD.advice}`);
  });

  it('says where it holds and how often it has fired', () => {
    // A rule said with no place stays in its project (task row 97), so its scope reads `this repo`; one said for every
    // project reads `everywhere`; its counter starts at 0.
    const line = ruleLine('never deploy to cloudflare');
    expect(line).toContain('this repo');
    expect(ruleLine('never deploy to cloudflare in every project')).toContain('everywhere');
    expect(line).toContain('fired 0×');
  });

  it('counts a fire, so the row is a measurement and not a label', () => {
    const { store } = fresh();
    const kept = createCurator(store, createBus(), '/repos/api').propose({ text: 'never deploy to cloudflare', kind: 'rule', source: 'turn:t1' });
    judgeOf(store)({ tool: 'Bash', input: { command: 'deploy to cloudflare' } });
    expect(kept.ok && kept.value.held).toBe('judge');
    const [line = ''] = memoryLines(listMemories(store, { kind: 'rule', repo: '/repos/api' }), Date.now(), strengthsIn(store));
    expect(line).toContain('fired 1×');
    store.close();
  });

  // E49 (M12.3, plan §0f): the row is a count; `/why` is the rule's answer. Kept at one minute and refused at the hook
  // at another, it names its birth and source, the form it compiled to, and how often and when it last bound — each
  // read back from what the curator and the gate wrote, no model.
  it('e49-01 — /why names birth, target and firing', () => {
    const KEPT = new Date(2026, 9, 20, 9, 5).getTime();
    const FIRED = new Date(2026, 9, 20, 11, 42).getTime();
    vi.useFakeTimers({ now: KEPT, toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { store } = fresh();
    const kept = createCurator(store, createBus(), '/repos/api').propose({ text: 'never run git push', kind: 'rule', tags: [], source: 'turn:t1' });
    const id = kept.ok ? kept.value.id : 0;
    vi.setSystemTime(FIRED);
    expect(neverRules(store)('Bash', { command: 'git push origin main' })).toBe('never run git push');
    const row = store.memoryById(id);
    const ratchet = store.ratchetOf(id);
    const bornAt = row.ok ? (row.value?.at ?? 0) : 0;
    const firedAt = ratchet.ok ? (ratchet.value?.lastFiredAt ?? 0) : 0;
    expect([bornAt, firedAt]).toEqual([KEPT, FIRED]);
    expect(whyText(store, `m${String(id)}`, '/repos/api').split('\n')).toEqual([
      `m${String(id)} rule: never run git push`,
      `born ${localMinute(bornAt)} · from turn:t1 (user)`,
      'compiled to: judge (any other push raises a card that quotes it)',
      `fired 1 time · last ${localMinute(firedAt)}`,
    ]);
    // The id as Briefy says it, `m17` in either case; a bare `17` or `#17` is a task's (walk 7, 2026-11-29: `/forget 1`,
    // meant for task #1, forgot memory m1), so it names no memory row.
    expect(whyText(store, `M${String(id)}`, '/repos/api')).toBe(whyText(store, `m${String(id)}`, '/repos/api'));
    expect([String(id), `#${String(id)}`].map((q) => whyText(store, q, '/repos/api'))).toEqual([`nothing kept matches "${String(id)}"`, `nothing kept matches "#${String(id)}"`]);
    store.close();
  });

  it('says nothing extra about a fact, which no enforcer holds', () => {
    const { store } = fresh();
    createCurator(store, createBus(), '/repos/api').propose({ text: 'the api boots with npm start', kind: 'project', source: 'scan' });
    const [line = ''] = memoryLines(listMemories(store, { kind: 'project', repo: '/repos/api' }), Date.now(), strengthsIn(store));
    for (const word of ['judge', 'advice', 'fired']) expect(line, word).not.toContain(word);
    store.close();
  });
});
