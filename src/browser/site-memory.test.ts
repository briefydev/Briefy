// Site memory (task row 10): a limit the planner learned on a site — "LinkedIn cannot edit a link's address in place" —
// is filed by the curator and read back by the next goal on that site, and on no other: the recall matches words, and
// every host shares a `com`.
import { describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { createCurator } from '../memory/curator.js';
import { seedStore } from '../memory/fixture.js';
import { createBrowsers } from '../workers/browsers.js';
import * as browserGoals from './goals.js';
import { learnSeed, storeSeed } from './goals.js';

const REPO = '/repo';
const LEARNED = 'a link’s address cannot be edited in place — add the new link, then remove the old';

describe('site memory', () => {
  it('gives browser planners only broad facts and their stored task’s goal facts', () => {
    const store = seedStore([]);
    const origin = 'https://app.example.com';
    const broad = 'app.example.com: use the project runbook';
    const rule = 'app.example.com: owner instruction for goal g19 only';
    const memory: (readonly string[])[] = [];
    const factory = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => {
      memory.push(seed.memory(origin));
      return browserGoals.goalsOn({ ...seed, link: () => null });
    });
    try {
      for (const input of [{ text: broad, tags: [] }, { text: rule, tags: ['goal:g19'] }]) {
        const kept = store.insertMemory({ ...input, kind: 'rule', repo: REPO });
        if (!kept.ok) throw kept.error;
      }
      for (const [taskId, goalId, repo] of [
        ['own', 'g19', REPO], ['other', 'g20', REPO], ['alone', null, REPO], ['foreign', 'g19', '/other'],
      ] as const) {
        const filed = store.ensureTask(taskId, 'Inspect app.example.com', 'browse');
        if (!filed.ok) throw filed.error;
        const scoped = store.updateTask(taskId, { goalId, repo });
        if (!scoped.ok) throw scoped.error;
      }
      const seed = storeSeed(store, REPO, 0);
      const once = vi.fn(() => Promise.resolve(ok('unused')));
      const browsers = createBrowsers({
        taskOf: () => ({ brief: 'Inspect app.example.com', mode: 'browse' }), lifts: () => [], shotsFor: () => '',
        seed: { ...seed, once, cheap: once, zoom: null, profile: () => 'full-auto', sites: null, workflows: null, log: () => undefined },
      });
      for (const taskId of ['other', 'alone', 'foreign', 'missing', 'own']) {
        browsers.accessFor(() => taskId, { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }).goals();
      }
      expect(memory.map((lines) => lines.includes(rule))).toEqual([false, false, false, false, true]);
      expect(memory.map((lines) => lines.includes(broad))).toEqual([true, true, true, true, true]);
      expect(seed.memory(origin)).toEqual([broad]);
      expect(seed.memory('https://unknown.test')).toEqual([]);
      store.updateTask('own', { goalId: 'invalid' });
      expect(() => seed.memory(origin, 'own')).toThrow('invalid goal scope: goal:invalid');
    } finally {
      factory.mockRestore();
      store.close();
    }
    expect(() => storeSeed(store, REPO, 0).memory(origin)).toThrow('database is not open');
    expect(() => storeSeed(store, REPO, 0).memory(origin, 'own')).toThrow('database is not open');
  });

  it('reads a learned limit back on its site, and not on another', () => {
    const store = seedStore([]);
    learnSeed(createCurator(store, createBus(), REPO)).learn('https://www.linkedin.com', LEARNED);
    const seed = storeSeed(store, REPO, 0);
    expect(seed.memory('https://www.linkedin.com')).toContain(`www.linkedin.com: ${LEARNED}`);
    expect(seed.memory('https://github.com')).toEqual([]);
  });

  it('keeps a limit learned twice as one fact', () => {
    const store = seedStore([]);
    const learn = learnSeed(createCurator(store, createBus(), REPO)).learn;
    learn('https://www.linkedin.com', LEARNED);
    learn('https://www.linkedin.com', LEARNED);
    expect(storeSeed(store, REPO, 0).memory('https://www.linkedin.com').filter((l) => l.includes('edited in place'))).toHaveLength(1);
  });
});
