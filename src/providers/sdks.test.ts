// The SDKs the daily job moves (task row 63): each one Briefy depends on, pinned exact — the job keeps them so — and
// each named in a commit message by words the history may carry (R18).
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readChecked } from '../core/json-file.js';
import { SDKS } from './sdks.js';

const manifest = fileURLToPath(new URL('../../package.json', import.meta.url));

describe('the SDKs the daily job moves', () => {
  it('are dependencies, each pinned to one exact version', async () => {
    const deps = (await readChecked(manifest, z.object({ dependencies: z.record(z.string(), z.string()) })))?.dependencies ?? {};
    for (const sdk of SDKS) expect(deps[sdk.name], sdk.name).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  it('are named by words the commit hook lets through', () => {
    for (const sdk of SDKS) expect(sdk.label).not.toMatch(/claude|anthropic/iu);
  });
});
