// Briefy's weight (plan 2026-09-26 step 0; the owner: "keep it extremely light weight"): what an install pulls in.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

/** Twelve dependencies, no headroom left: the next one is a raise made here, on purpose. Owner approved keeping immutable
 *  5.1.9 on 2026-10-24: no dependencies of its own, the persistent map behind the client's task table. Wave 6 of the
 *  harness plan (2026-12-12) took string-width for cell widths and xterm's headless terminal with its Unicode 11 widths
 *  in place of Briefy's own width table and terminal: three more. */
const PROD_DEPS = 12;

const Manifest = z.object({ dependencies: z.record(z.string(), z.string()).optional(), optionalDependencies: z.record(z.string(), z.string()).optional() });

describe("Briefy's weight", () => {
  it(`installs at most ${String(PROD_DEPS)} dependencies — one more is a raise made on purpose`, () => {
    const manifest = Manifest.parse(JSON.parse(readFileSync('package.json', 'utf8')));
    const installed = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
    expect(installed.length, installed.join(' ')).toBeLessThanOrEqual(PROD_DEPS);
  });
});
