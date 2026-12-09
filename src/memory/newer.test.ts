// Task row 76: two kept facts that are one sentence bar a value — "port 3000" and "port 4000" — rode the brief side by
// side with nothing saying which came later. The older is now told what the newer says in its place; nothing is hidden.
import { describe, expect, it } from 'vitest';
import { freshStore, recording } from '../harness/fixture.js';
import { compileMemory } from './compile.js';
import { createCurator } from './curator.js';
import type { MemoryKind } from './kinds.js';
import { newerNote, newerOf } from './newer.js';
import { memoryRef } from './rules.js';
import type { Memory } from './store.js';
import { listMemories, memoryLines } from './view.js';

const REPO = '/r';
let next = 0;
const row = (text: string, o: { readonly kind?: MemoryKind; readonly at?: number } = {}): Memory => {
  next += 1;
  return { id: next, at: o.at ?? next, kind: o.kind ?? 'project', text, tags: [], source: 'you', provenance: 'user', confidence: 1, expiresAt: null, why: '', confirmed: 0, repo: REPO };
};

describe('which older line a later one says otherwise', () => {
  it('pairs one sentence bar a value, and tells the older one what the newer says', () => {
    const port3 = row('the dev server runs on port 3000');
    const pnpm = row('the repo installs packages with pnpm');
    const port4 = row('the dev server runs on port 4000');
    const bun = row('the repo installs packages with bun');
    const marks = newerOf([port3, pnpm, port4, bun]);
    expect([...marks.keys()]).toEqual([port3.id, pnpm.id]);
    expect(marks.get(port3.id)).toEqual({ id: port4.id, mine: '3000', theirs: '4000' });
    expect(marks.get(pnpm.id)).toEqual({ id: bun.id, mine: 'pnpm', theirs: 'bun' });
  });

  it('pairs words added or dropped, as typed', () => {
    const kept = row('Auth tokens are kept in Redis');
    const gone = row('Auth tokens are no longer kept in Redis');
    expect(newerOf([kept, gone]).get(kept.id)).toEqual({ id: gone.id, mine: '', theirs: 'no longer' });
    expect(newerOf([gone, row('Auth tokens are kept in Redis')]).get(gone.id)).toEqual({ id: next, mine: 'no longer', theirs: '' });
  });

  it('names the newest of several, wherever the rows sit', () => {
    const a = row('node runs at version 20 here', { at: 1 });
    const c = row('node runs at version 24 here', { at: 3 });
    const b = row('node runs at version 22 here', { at: 2 });
    const marks = newerOf([c, a, b]);
    expect(marks.get(a.id)?.id).toBe(c.id);
    expect(marks.get(b.id)?.id).toBe(c.id);
    expect(marks.has(c.id)).toBe(false);
  });

  it.each([
    ['two values changed', 'the web server runs on port 3000', 'the api server runs on port 4000'],
    ['too little the same', 'pnpm 9', 'bun 1'],
    ['too much changed', 'deploys go out on tuesday mornings', 'deploys go out with a manual approval step'],
    ['only the case', 'Use Postgres for the cache', 'use postgres for the cache'],
  ])('leaves alone: %s', (_why, older, newer) => {
    expect(newerOf([row(older), row(newer)]).size).toBe(0);
  });

  // Task row 114: the one note the owner's store put on a card paired these two, written by one scan 1 ms apart.
  it('never pairs two lines a scan wrote: the next scan replaces them', () => {
    const scanned = (text: string): Memory => ({ ...row(text), provenance: 'scan', source: 'scan' });
    expect(newerOf([scanned('repo: phone-live-repo'), scanned('README: phone-live-repo')]).size).toBe(0);
    expect(newerOf([row('repo: phone-live-repo'), row('README: phone-live-repo')]).size).toBe(1);
  });

  it('pairs only within one kind', () => {
    expect(newerOf([row('prefer pnpm for installs', { kind: 'feedback' }), row('prefer bun for installs', { kind: 'project' })]).size).toBe(0);
  });

  it('says it with ids where the reader has them', () => {
    expect(newerNote({ id: 4, mine: 'pnpm', theirs: 'bun' }, { cite: memoryRef })).toBe('m4 is newer and says “bun” instead of “pnpm”');
    expect(newerNote({ id: 4, mine: '', theirs: 'no longer' }, { cite: null })).toBe('a newer line adds “no longer”');
    expect(newerNote({ id: 4, mine: 'not', theirs: '' }, { cite: memoryRef })).toBe('m4 is newer and drops “not”');
  });
});

describe('the brief and /memory say it', () => {
  const store = freshStore();
  const curator = createCurator(store, recording().bus, REPO);
  // These are explicit owner decisions; worker inferences are candidates, not settled card authority.
  for (const text of ['the dev server runs on port 3000', 'the dev server runs on port 4000', 'the api service uses postgres'])
    curator.propose({ text, kind: 'project', source: 'you', provenance: 'user' });
  curator.propose({ text: 'auth tokens are kept in redis', why: 'sessions must survive a restart', kind: 'decision', source: 'turn:owner-1', provenance: 'user' });
  curator.propose({ text: 'auth tokens are no longer kept in redis', why: 'sessions must survive a restart', kind: 'decision', source: 'turn:owner-2', provenance: 'user' });

  it('marks the older line on a worker’s card, by id, and keeps both', () => {
    const card = compileMemory(store, REPO, { cite: true }).card.split('\n');
    expect(card).toContain('- #1 the dev server runs on port 3000 (#2 is newer and says “4000” instead of “3000”)');
    expect(card).toContain('- #2 the dev server runs on port 4000');
    expect(card).toContain('- #3 the api service uses postgres');
    expect(card).toContain('- #4 decided: auth tokens are kept in redis — why: sessions must survive a restart (#5 is newer and adds “no longer”)');
  });

  it('marks it without ids where the reader has none', () => {
    expect(compileMemory(store, REPO).card).toContain('- the dev server runs on port 3000 (a newer line says “4000” instead of “3000”)');
  });

  it('marks it in /memory', () => {
    const lines = memoryLines(listMemories(store, { repo: REPO }), Date.now());
    expect(lines.find((l) => l.startsWith('m1 '))).toMatch(/ · m2 is newer and says “4000” instead of “3000”$/u);
    expect(lines.find((l) => l.startsWith('m2 '))).not.toContain('newer');
  });
});
