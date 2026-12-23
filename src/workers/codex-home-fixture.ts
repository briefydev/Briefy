// A home of the person's with a Codex home in it, for a test of what of theirs a worker or a room is handed.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { tempDir } from './fixture.js';

/** Your Codex home lies in it whatever this machine's `CODEX_HOME` says. */
export const ownCodex = async (): Promise<{ readonly from: string; readonly codex: string; readonly agents: string }> => {
  const from = realpathSync(await tempDir());
  vi.stubEnv('CODEX_HOME', join(from, '.codex'));
  onTestFinished(() => { vi.unstubAllEnvs(); });
  return { from, codex: join(from, '.codex', 'skills'), agents: join(from, '.agents', 'skills') };
};
