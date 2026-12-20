// The worker model: `auto` runs a worker on your own model and a review on the middle line; an explicit pick wins.
// Vendor names stay out (R18): made-up models whose lines end in the words the setting knows.
import { describe, expect, it } from 'vitest';
import { asWorkerModel, DEFAULT_WORKER_MODEL, lineWanted, newestOfLine, workerModelOf, type Work } from './worker-model.js';

const work = (o: Partial<Work> = {}): Work => ({ role: 'worker', ...o });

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
  it('puts a worker on your own model, with no guess at the task’s size, and a review on sonnet', () => {
    expect(lineWanted('auto', work())).toBeNull();
    expect(lineWanted('auto', work({ role: 'reviewer' }))).toEqual({ line: 'sonnet', why: 'auto: a review reads, so it runs on sonnet' });
  });

  it('gives way to an explicit pick, whatever the role', () => {
    expect(lineWanted('sonnet', work())).toEqual({ line: 'sonnet', why: 'sonnet: your worker model' });
    expect(lineWanted('haiku', work())).toEqual({ line: 'haiku', why: 'haiku: your worker model' });
    expect(lineWanted('opus', work({ role: 'reviewer' }))?.line).toBe('opus');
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
