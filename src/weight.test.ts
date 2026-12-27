// Briefy's weight: what an install pulls in.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

/** Twelve dependencies, no headroom left: the next one is a raise made here, on purpose. immutable 5.1.9 has no
 *  dependencies of its own and is the persistent map behind the client's task table; string-width gives cell widths,
 *  and xterm's headless terminal, with its Unicode 11 widths, stands in place of a width table and a terminal of
 *  Briefy's own. */
const PROD_DEPS = 12;

const Manifest = z.object({ dependencies: z.record(z.string(), z.string()).optional(), optionalDependencies: z.record(z.string(), z.string()).optional() });

describe("Briefy's weight", () => {
  it(`installs at most ${String(PROD_DEPS)} dependencies — one more is a raise made on purpose`, () => {
    const manifest = Manifest.parse(JSON.parse(readFileSync('package.json', 'utf8')));
    const installed = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
    expect(installed.length, installed.join(' ')).toBeLessThanOrEqual(PROD_DEPS);
  });
});
