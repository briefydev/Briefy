// The worker model (the owner, 2026-10-16; routed by size 2026-10-18): `auto` keeps large work and fix rounds on
// the strongest line, puts small work and reviews on the middle one and trivial work on the smallest; an explicit
// pick wins. Vendor names stay out (R18): made-up models whose lines end in the words the setting knows.
import { describe, expect, it } from 'vitest';
import { asWorkerModel, DEFAULT_WORKER_MODEL, lineWanted, newestOfLine, workerModelOf, type Work } from './worker-model.js';

const work = (o: Partial<Work> = {}): Work => ({ role: 'worker', size: null, fix: false, ...o });

describe('the worker model word', () => {
  it('reads the four words it knows, in any case, and refuses everything else', () => {
    expect(asWorkerModel('auto')).toBe('auto');
    expect(asWorkerModel(' Opus ')).toBe('opus');
    expect(asWorkerModel('SONNET')).toBe('sonnet');
    expect(asWorkerModel('Haiku')).toBe('haiku');
    expect(asWorkerModel('turbo')).toBeNull();
    expect(asWorkerModel('')).toBeNull();
  });

  it('is auto where nothing was said, or a word this build does not know was', () => {
    expect(DEFAULT_WORKER_MODEL).toBe('auto');
    expect(workerModelOf({ workerModels: {} }, '/r')).toBe('auto');
    expect(workerModelOf({ workerModels: { '/r': 'turbo' } }, '/r')).toBe('auto');
    expect(workerModelOf({ workerModels: { '/r': 'sonnet', '/other': 'opus' } }, '/r')).toBe('sonnet');
  });
});

describe('what auto picks', () => {
  it('puts large work on opus, and unsized work too, and says why', () => {
    expect(lineWanted('auto', work({ size: 'large' }))).toEqual({ line: 'opus', why: 'auto: large work runs on opus' });
    expect(lineWanted('auto', work())).toEqual({ line: 'opus', why: 'auto: unsized work runs on opus — small work runs on sonnet, trivial on haiku' });
  });

  // The owner, 2026-10-18: "opus 5.5 for complex tasks and haiku for smaller", then "Sonnet 5.5 is also good".
  it('puts small work on sonnet and trivial work on haiku, and says why', () => {
    expect(lineWanted('auto', work({ size: 'small' }))).toEqual({ line: 'sonnet', why: 'auto: small work runs on sonnet' });
    expect(lineWanted('auto', work({ size: 'trivial' }))).toEqual({ line: 'haiku', why: 'auto: trivial work runs on haiku' });
  });

  it('puts a review on sonnet, whatever its size', () => {
    expect(lineWanted('auto', work({ role: 'reviewer', size: 'large' }))).toEqual({ line: 'sonnet', why: 'auto: a review reads, so it runs on sonnet' });
    expect(lineWanted('auto', work({ role: 'reviewer', size: 'trivial' })).line).toBe('sonnet');
  });

  it('puts a fix round back on opus, however small its size reads, and names the fix round', () => {
    expect(lineWanted('auto', work({ size: 'trivial', fix: true }))).toEqual({ line: 'opus', why: 'auto: a fix round runs on opus' });
    expect(lineWanted('auto', work({ size: 'small', fix: true }))).toEqual({ line: 'opus', why: 'auto: a fix round runs on opus' });
  });

  it('gives way to an explicit pick, whatever the size or role', () => {
    expect(lineWanted('sonnet', work({ size: 'large' }))).toEqual({ line: 'sonnet', why: 'sonnet: your worker model' });
    expect(lineWanted('haiku', work({ size: 'large', fix: true }))).toEqual({ line: 'haiku', why: 'haiku: your worker model' });
    expect(lineWanted('opus', work({ size: 'trivial' })).line).toBe('opus');
    expect(lineWanted('opus', work({ role: 'reviewer' })).line).toBe('opus');
  });
});

describe('the model a line resolves to on an adapter', () => {
  it('is the newest of the line the adapter lists', () => {
    expect(newestOfLine(['x-opus-4-1', 'x-opus-5-5', 'x-opus-5', 'x-sonnet-5'], 'opus')).toBe('x-opus-5-5');
    expect(newestOfLine(['x-opus-5-5', 'x-sonnet-4-5', 'x-sonnet-5'], 'sonnet')).toBe('x-sonnet-5');
    expect(newestOfLine(['opus'], 'opus')).toBe('opus');
    expect(newestOfLine(['x-opus-5-5', 'x-haiku-4-5', 'x-haiku-5-5', 'x-sonnet-5'], 'haiku')).toBe('x-haiku-5-5');
  });

  it('is null where the adapter lists none of it, or a line that only contains the word', () => {
    expect(newestOfLine(['one-strong', 'one-small'], 'opus')).toBeNull();
    expect(newestOfLine(['x-opusplus-5'], 'opus')).toBeNull();
    expect(newestOfLine([], 'sonnet')).toBeNull();
  });
});
