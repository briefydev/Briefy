// The worker model: `auto` names no line, so a worker runs on your own model; an explicit pick wins.
// Vendor names stay out (R18): made-up models whose lines end in the words the setting knows.
import { describe, expect, it } from 'vitest';
import { asWorkerModel, DEFAULT_WORKER_MODEL, lineWanted, newestOfLine, workerModelOf } from './worker-model.js';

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
  // A review on a line by its role put it on one named model whatever you ran: the reviewer is another model than the
  // writer's (`roles.ts independent`), and nothing here names one.
  it('names no line for any role: a worker runs your own model, and the role table keeps a review off it', () => {
    expect(lineWanted('auto')).toBeNull();
  });

  it('gives way to an explicit pick', () => {
    expect(lineWanted('sonnet')).toEqual({ line: 'sonnet', why: 'sonnet: your worker model' });
    expect(lineWanted('haiku')).toEqual({ line: 'haiku', why: 'haiku: your worker model' });
    expect(lineWanted('opus')?.line).toBe('opus');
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
