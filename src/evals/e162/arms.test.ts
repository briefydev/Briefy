// The one-request arm was taken out on the owner's word (2026-11-16: "Throw changes which arent aligning with the new
// architecture"). A run that still names it must stop on one sentence before any work, never run another arm instead.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as evalRunner from '../runner.js';
import { armOf, benchTool } from './arms.js';
import * as history from './history.js';

const REMOVED = 'the one-request arm was removed: it is not part of the architecture';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a removed bench arm', () => {
  it('is refused by name, and the arms that remain still load', async () => {
    expect(() => benchTool('direct')).toThrow(REMOVED);
    await expect(armOf('direct')).rejects.toThrow(REMOVED);
    expect(benchTool('cli')).toBe('cli');
    expect((await armOf('cli')).run).toBeTypeOf('function');
    await expect(armOf('nope')).rejects.toThrow('no arm "nope": one of briefy, cli, codex, ao');
  });

  it('stops the bench before it reads a bank or starts a run', async () => {
    vi.stubEnv('BENCH_TOOL', 'direct');
    vi.stubEnv('BENCH_BANK', 'history');
    const tasks = vi.spyOn(history, 'historyTasks').mockResolvedValue(new Map());
    const run = vi.spyOn(evalRunner, 'runEval').mockResolvedValue();
    await expect(import('./run.js')).rejects.toThrow(REMOVED);
    expect(tasks).toHaveBeenCalledTimes(0);
    expect(run).toHaveBeenCalledTimes(0);
  });
});
