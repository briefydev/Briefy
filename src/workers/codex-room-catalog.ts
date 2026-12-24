// Codex's native catalog can advertise input items that Sign in with ChatGPT does not accept.
// Keep the chosen model and effort; use top-level reasoning.effort instead of configuration_update.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { err, tryCatch, type Result } from '../core/result.js';
import { isObject, recordOf } from '../core/schema.js';
import { BORN } from './owner-mark.js';

const run = promisify(execFile);
export const roomCatalogFile = (home: string): string => join(home, 'briefy-models.json');

/** Apply to every model, including names introduced by a newer CLI. All other catalog fields stay intact.
 * Codex 0.166 also omits old configuration_update items on resume when this capability is false (2026-11-12).
 * https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations */
export const roomCatalog = (text: string): string | null => {
  const catalog = recordOf(text);
  if (!isObject(catalog)) return null;
  const models = catalog['models'];
  if (!Array.isArray(models) || models.length === 0) return null;
  if (!models.every((model: unknown) => isObject(model) && typeof model['slug'] === 'string')) return null;
  return JSON.stringify({ ...catalog, models: models.map((model: Record<string, unknown>) => ({ ...model, supports_reasoning_effort_updates: false })) });
};

/** Ask the exact CLI before opening the room. An empty home and environment keep its inspection off the user's
 * login and repo config. As with sealedConfig, debug models without a login supplies the bundled catalog.
 * Carry the checked JSON to the resident holder, not a daemon-local cache or a temporary filename. */
export const readRoomCatalog = async (file: string): Promise<Result<string, string>> => {
  const read = await tryCatch(async () => {
    const home = await mkdtemp(join(tmpdir(), 'briefy-codex-models-'));
    try {
      const { stdout } = await run(file, ['debug', 'models'], {
        cwd: home, env: { HOME: home, CODEX_HOME: home, PATH: process.env['PATH'] ?? '/usr/bin:/bin', [BORN]: '1' },
        timeout: 15_000, maxBuffer: 8_388_608,
      });
      const catalog = roomCatalog(stdout);
      if (catalog === null) throw new Error('Codex did not return a valid model catalog.');
      return catalog;
    } finally { await rm(home, { recursive: true, force: true }); }
  });
  return read.ok ? read : err(`Could not check Codex’s model settings. Reopen the agent tab to retry.\n${read.error.message}`);
};
