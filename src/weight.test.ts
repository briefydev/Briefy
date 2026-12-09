// Briefy's weight, the part a unit test can hold (plan 2026-09-26 step 0): what an install pulls in. The memory and
// the clock are real processes and a stopwatch, so they are E154, alone in the timing set; the lines are `WEIGHT`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { WEIGHT } from './core/budgets.js';

const Manifest = z.object({ dependencies: z.record(z.string(), z.string()).optional(), optionalDependencies: z.record(z.string(), z.string()).optional() });

describe("Briefy's weight", () => {
  it(`installs at most ${String(WEIGHT.prodDeps)} dependencies — one more is a raise in core/budgets.ts, made on purpose`, () => {
    const manifest = Manifest.parse(JSON.parse(readFileSync('package.json', 'utf8')));
    const installed = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
    expect(installed.length, installed.join(' ')).toBeLessThanOrEqual(WEIGHT.prodDeps);
  });
});
