// Which program is taken for Cursor's CLI, by what each says of itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { tempDir } from '../workers/fixture.js';
import { cursorCli } from './cursor-cli.js';

afterEach(() => { vi.unstubAllEnvs(); });

const CURSOR = '2026.12.23-045d656', GROK = 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]';
/** A PATH with these programs alone, each saying this to `--version`. */
const onPath = async (says: Readonly<Record<string, string>>): Promise<string> => {
  const bin = await tempDir();
  for (const [name, said] of Object.entries(says)) writeFileSync(join(bin, name), `#!/bin/sh\necho '${said}'\n`, { mode: 0o755 });
  vi.stubEnv('PATH', bin);
  return bin;
};

describe('Cursor’s CLI', () => {
  it.each([
    ['its newer name', { agent: CURSOR, 'cursor-agent': CURSOR }, 'agent'], ['its older name alone', { 'cursor-agent': CURSOR }, 'cursor-agent'],
    ['its older name where Grok has the newer', { agent: GROK, 'cursor-agent': CURSOR }, 'cursor-agent'],
  ])('is found under %s', async (_what, says, name) => {
    const bin = await onPath(says);
    expect(await cursorCli()).toEqual({ file: join(bin, name), instead: null });
  });

  it.each([['chat'], ['tab']] as const)('is not there where Grok has its name, and the %s says so and what opens', async (where) => {
    await onPath({ agent: GROK });
    const { file, instead } = await cursorCli();
    expect([file, instead?.(where)]).toEqual([null, `\`agent\` on this computer is now Grok 2.0.25, which replaces the Cursor CLI. The Cursor ${where} does not support it yet. Open it with /drive grok.`]);
  });

  it('is missing where no program has its name', async () => {
    await onPath({});
    expect(await cursorCli()).toEqual({ file: null, instead: null });
  });
});
