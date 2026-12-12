// The effort dial's table (the owner, 2026-09-25): what each word buys, per seat and size, and how a level meets
// what the provider said a model takes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { offlineFront, turnText } from './fixture.js';
import type { Size } from './arbiter.js';
import { commandNamed } from '../core/commands.js';
import { asEffort, DEFAULT_EFFORT, EFFORTS, EFFORT_SAID, effortLine, legEffort, levelFor, reviewRounds, reviewWay, wantsFast, workerEffort } from './effort.js';

const SIZES: readonly Size[] = ['trivial', 'small', 'large'];

describe('the dial, per seat', () => {
  it('the builder thinks by the task’s size: low never above medium, high never below medium', () => {
    expect(SIZES.map((s) => workerEffort('low', 'builder', s))).toEqual(['low', 'low', 'medium']);
    expect(SIZES.map((s) => workerEffort('medium', 'builder', s))).toEqual(['low', 'medium', 'medium']);
    expect(SIZES.map((s) => workerEffort('high', 'builder', s))).toEqual(['medium', 'high', 'high']);
  });

  it('xhigh and max think past high on real work, and at high on a trivial one', () => {
    expect(SIZES.map((s) => workerEffort('xhigh', 'builder', s))).toEqual(['high', 'xhigh', 'xhigh']);
    expect(SIZES.map((s) => workerEffort('max', 'builder', s))).toEqual(['high', 'max', 'max']);
    expect(workerEffort('max', 'tester', 'large')).toBe('xhigh');
  });

  it('the reviewer reads at high on xhigh and max, in a review session', () => {
    expect(workerEffort('xhigh', 'reviewer', 'large')).toBe('high');
    expect(workerEffort('max', 'reviewer', 'trivial')).toBe('high');
    expect([reviewWay('xhigh'), reviewWay('max')]).toEqual(['session', 'session']);
  });

  it('medium stays the default', () => {
    expect(DEFAULT_EFFORT).toBe('medium');
  });

  it('a task with no compiled spec reads as small; the tester is one step lighter; a reviewer never reads shallow', () => {
    expect(workerEffort('medium', 'builder', null)).toBe('medium');
    expect(workerEffort('high', 'tester', 'large')).toBe('medium');
    expect(workerEffort('low', 'reviewer', 'trivial')).toBe('medium');
    expect(workerEffort('high', 'reviewer', 'small')).toBe('high');
  });

  it('the review follows the word: low a quick review, high the session it was before the dial (the tester is /tests’s)', () => {
    expect([reviewWay('low'), reviewWay('medium'), reviewWay('high')]).toEqual(['quick', 'judged', 'session']);
    // The owner's go, 2026-12-03: one fix round unasked by default; the full review keeps its second.
    expect(EFFORTS.map(reviewRounds)).toEqual([2, 2, 3, 3, 3]);
  });

  it('fast mode only at low, and only once the owner said yes', () => {
    expect(wantsFast('low', 'yes')).toBe(true);
    expect(wantsFast('low', '')).toBe(false);
    expect(wantsFast('medium', 'yes')).toBe(false);
  });

  it('reads a word it knows, and nothing else', () => {
    expect(asEffort(' Low ')).toBe('low');
    expect(asEffort('xhigh')).toBe('xhigh');
    expect(asEffort('MAX')).toBe('max');
    expect(asEffort('ultra')).toBeNull();
  });
});

describe('`/effort` takes the new words', () => {
  it('/effort xhigh is accepted and shown, and /effort says every word', async () => {
    const b = await offlineFront();
    expect(turnText(await b.front.run('/effort xhigh'))).toBe(effortLine('xhigh'));
    expect(b.tasks.effort()).toBe('xhigh');
    expect(turnText(await b.front.run('/effort'))).toContain(`effort xhigh · `);
    expect(effortLine('max')).toContain(`xhigh = ${EFFORT_SAID.xhigh} · max = ${EFFORT_SAID.max}`);
    expect(turnText(await b.front.run('/effort max'))).toBe(effortLine('max'));
    expect(turnText(await b.front.run('/effort ultra'))).toBe(`usage: /effort low|medium|high|xhigh|max — ${effortLine('max')}`);
  });

  it('the command list and help advertise every word', () => {
    const row = commandNamed('/effort');
    expect(row?.args).toBe(`[${EFFORTS.join('|')}]`);
    // The one line stays short; every word is in what `/help /effort` shows under it.
    expect(row?.more).toContain('xhigh and max');
  });
});

describe('a level meets what the model takes', () => {
  it('the wanted level where it is offered, the nearest under it where not, and nothing where it takes none', () => {
    expect(levelFor('medium', ['low', 'medium', 'high'])).toBe('medium');
    expect(levelFor('high', ['low', 'medium'])).toBe('medium');
    expect(levelFor('low', ['medium', 'high'])).toBe('medium');
    expect(levelFor('medium', [])).toBeNull();
  });

  it('a model no provider has described is asked at the wanted level, never past high', () => {
    expect(levelFor('low', null)).toBe('low');
    expect(levelFor('xhigh', null)).toBe('high');
    expect(levelFor('max', null)).toBe('high');
  });

  it('xhigh and max where the model lists them; high where it offers neither; the nearest under it otherwise', () => {
    expect(levelFor('xhigh', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('xhigh');
    expect(levelFor('max', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('max');
    expect(levelFor('xhigh', ['low', 'medium', 'high'])).toBe('high');
    expect(levelFor('max', ['low', 'medium', 'high'])).toBe('high');
    expect(levelFor('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh');
  });
});

describe('one leg, as the runner tunes it (`legs.ts legEffort`)', () => {
  const spec = (size: string): string => `Build the overview page\nSpec:\nSize: ${size}`;
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });

  it('the builder by its spec’s size, the tester one lighter, a review never shallow', () => {
    expect(legEffort('medium', { role: 'builder', mode: 'implement', line: spec('large'), model: null })).toBe('medium');
    expect(legEffort('high', { role: 'builder', mode: 'implement', line: spec('large'), model: null })).toBe('high');
    expect(legEffort('high', { role: 'tester', mode: 'implement', line: spec('large'), model: null })).toBe('medium');
    expect(legEffort('low', { role: 'review', mode: 'review', line: 'Review #3', model: null })).toBe('medium');
  });

  it('held to what the model’s provider said it takes: none for a small model that takes no effort', () => {
    setCatalog({ at: '2026-09-25', families: {}, facts: { 'vendor-small-4-5': { efforts: [], fast: false }, 'vendor-big-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fast: true } } });
    // Read by its bare name: the dated id a login serves is the same row.
    expect(legEffort('high', { role: 'builder', mode: 'implement', line: spec('small'), model: 'vendor-small-4-5-20251001' })).toBeNull();
    expect(legEffort('low', { role: 'builder', mode: 'implement', line: spec('trivial'), model: 'vendor-big-5-5' })).toBe('low');
  });

  it('max where the model lists it, high on a model that offers neither xhigh nor max', () => {
    setCatalog({ at: '2026-10-15', families: {}, facts: { 'vendor-big-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fast: true }, 'vendor-mid-5': { efforts: ['low', 'medium', 'high'], fast: false } } });
    expect(legEffort('max', { role: 'builder', mode: 'implement', line: spec('large'), model: 'vendor-big-5-5' })).toBe('max');
    expect(legEffort('xhigh', { role: 'builder', mode: 'implement', line: spec('small'), model: 'vendor-mid-5' })).toBe('high');
    expect(legEffort('max', { role: 'builder', mode: 'implement', line: spec('large'), model: null })).toBe('high');
  });
});

// The owner's plan, 2026-10-14, step 5 S3: effort where it counts, on its arm (`BRIEFY_AUTO_EFFORT=1`).
describe('effort by the task’s size, whatever the dial', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it('is quick on what is small and thinks hardest on what is large, on every word of the dial', () => {
    vi.stubEnv('BRIEFY_AUTO_EFFORT', '1');
    for (const dial of ['low', 'medium', 'high'] as const) {
      expect(workerEffort(dial, 'builder', 'trivial')).toBe('low');
      expect(workerEffort(dial, 'builder', 'small')).toBe('low');
      expect(workerEffort(dial, 'builder', 'large')).toBe('high');
    }
  });
  it('off its arm, the dial decides as it always has', () => {
    expect(workerEffort('medium', 'builder', 'large')).toBe('medium');
    expect(workerEffort('high', 'builder', 'small')).toBe('high');
  });
});
