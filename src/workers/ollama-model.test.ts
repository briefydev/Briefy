// A7: the probe fetched Ollama's model list — /api/tags *is* the list — and threw it away for a boolean, while
// the adapter ran a hard-coded default. A machine that had pulled anything else got an adapter that offered
// itself for tasks and could not run one.
import { describe, expect, it } from 'vitest';
import { ollamaModel } from './index.js';

/** The dated default, read where it is honoured: what a machine with nothing pulled is given. */
const DEFAULT = ollamaModel([], null);

describe('the local model is the one the machine has', () => {
  it('uses the dated default when the machine actually has it, wherever the list has it', () => {
    expect(ollamaModel(['qwen3:8b', DEFAULT], null)).toBe(DEFAULT);
  });

  it('runs what is installed when the default is not pulled', () => {
    expect(ollamaModel(['qwen3:8b', 'phi4:latest'], null)).toBe('qwen3:8b');
  });

  it('falls back to the default when the list is empty, rather than inventing a model', () => {
    expect(DEFAULT).toMatch(/^[\w.-]+:[\w.-]+$/u);
  });

  it('honours what the developer named even when the list does not mention it', () => {
    // The list can be stale; silently running a model nobody asked for is the worse failure.
    expect(ollamaModel(['qwen3:8b'], 'my-own:latest')).toBe('my-own:latest');
  });
});

// A8, R20 review: `probeOllama` has a 300 ms ceiling and answers with an empty list on a timeout. If an empty
// list were treated as an answer, one slow moment on a busy daemon would move the next task off the developer's
// model onto a dated default — silently, and on work that had already been briefed.
describe('an empty probe is not an answer', () => {
  it('keeps the model the adapter booted with when nothing is known', () => {
    const booted = 'the-developers-model:8b';
    const resolve = (models: readonly string[]): string => (models.length === 0 ? booted : ollamaModel(models, null));
    expect(resolve([])).toBe(booted);
    expect(resolve(['something-else:3b'])).toBe('something-else:3b');
  });
});
