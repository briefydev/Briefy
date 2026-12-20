import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { paths } from '../core/paths.js';
import { sessionStatus } from './session-status-cache.js';
import { z } from 'zod';
import { join } from 'node:path';

const stand = async (): Promise<{ bin: string; calls: string; env: Record<string, string> }> => {
  const root = await tempDir();
  const bin = join(root, 'cli');
  const calls = join(root, 'calls');
  const home = join(root, 'config');
  mkdirSync(home);
  writeFileSync(bin, '#!/bin/sh\nprintf x >> "$CALLS"\nprintf \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"private@example.com"}\\n\'\n');
  chmodSync(bin, 0o700);
  pastTick(join(root, 'tick'), [bin, home]);
  return { bin, calls, env: { CALLS: calls, CLAUDE_CONFIG_DIR: home } };
};

/** Until the filesystem's clock has moved on from the files' last change: the CLI and its config were there before. */
const pastTick = (probe: string, files: readonly string[]): void => {
  const last = Math.max(...files.map((f) => Math.max(statSync(f).mtimeMs, statSync(f).ctimeMs)));
  do writeFileSync(probe, ''); while (statSync(probe).mtimeMs <= last);
};

describe('status facts across daemon starts', () => {
  it('asks the CLI once; the kept answer holds no account identifier', async () => {
    const s = await stand();
    expect(await sessionStatus(s.bin, s.env)).toEqual({ signedIn: true, how: 'claude.ai · max', plan: 'max' });
    await sessionStatus(s.bin, s.env);
    expect(readFileSync(s.calls, 'utf8')).toBe('x');
    const kept = readFileSync(join(paths.home, 'session-status.json'), 'utf8');
    expect(kept).not.toContain('private@example.com');
  });

  it('invalidates when the CLI, config directory, or auth environment changes', async () => {
    const s = await stand();
    await sessionStatus(s.bin, s.env);
    writeFileSync(join(s.env['CLAUDE_CONFIG_DIR'] ?? '', 'settings.json'), '{}');
    await sessionStatus(s.bin, s.env);
    await sessionStatus(s.bin, { ...s.env, ANTHROPIC_API_KEY: 'stand-in-only' });
    expect(readFileSync(s.calls, 'utf8')).toBe('xxx');
    writeFileSync(s.bin, '#!/bin/sh\nprintf \'{"loggedIn":false}\\n\'\n');
    expect((await sessionStatus(s.bin, s.env))?.signedIn).toBe(false);
  });

  it('an expired or corrupt answer cannot keep a signed-in result alive', async () => {
    const s = await stand();
    await sessionStatus(s.bin, s.env);
    const file = join(paths.home, 'session-status.json');
    const kept = z.object({ at: z.number() }).loose().parse(JSON.parse(readFileSync(file, 'utf8')));
    writeFileSync(file, JSON.stringify({ ...kept, at: 0 }));
    await sessionStatus(s.bin, s.env);
    writeFileSync(file, 'broken');
    await sessionStatus(s.bin, s.env);
    expect(readFileSync(s.calls, 'utf8')).toBe('xxx');
    expect(await sessionStatus(`${s.bin}-missing`, s.env)).toBeNull();
  });
});
