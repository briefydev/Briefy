// R1/R22: keep only the CLI's public status facts, never credentials or account identifiers.
// Keychain changes have no file stamp: a short expiry bounds staleness even when config never moves.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { OWNER_ONLY, paths } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { claudeLogin, type ClaudeLogin } from './claude-status.js';
import { stampOf } from './file-stamp.js';
import { claudeHome, type Env } from './login-homes.js';

const STATUS_TTL_MS = 30_000;
const shape = z.object({ stamp: z.string(), at: z.number(), login: z.object({ signedIn: z.boolean(), how: z.string().nullable(), plan: z.string().nullable() }) });
const watched = (bin: string, env: Env): readonly string[] => [bin, claudeHome(env), join(dirname(claudeHome(env)), '.claude.json')];
// Auth-affecting variables are hashed into identity; their values never reach disk.
const identity = (bin: string, env: Env): string => {
  const home = claudeHome(env);
  const secure = env['CLAUDE_SECURESTORAGE_CONFIG_DIR'] ?? home;
  const vars = Object.entries(env).filter(([key]) => key.startsWith('CLAUDE_') || key.startsWith('ANTHROPIC_') || key === 'HOME').sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify([home, secure, ...watched(bin, env).map(stampOf), vars])).digest('hex');
};
/** A file changed in the clock tick its answer was kept in can change again with no stat moving, so that answer is
 *  asked anew: each watched file must be older than the kept answer on the filesystem's own clock. */
const settled = async (files: readonly string[], kept: string): Promise<boolean> => {
  const at = await tryCatch(() => stat(kept));
  if (!at.ok) return false;
  const changed = await Promise.all(files.map(async (f) => tryCatch(() => stat(f))));
  return changed.every((s) => !s.ok || Math.max(s.value.mtimeMs, s.value.ctimeMs) < at.value.mtimeMs);
};

/** A restart inside the expiry skips a CLI subprocess; expired or changed facts are asked anew, fail closed. */
export const sessionStatus = async (bin: string, env: Env = process.env): Promise<ClaudeLogin | null> => {
  const stamp = identity(bin, env);
  const file = join(paths.home, 'session-status.json');
  const read = attempt(() => shape.parse(JSON.parse(readFileSync(file, 'utf8'))));
  const age = read.ok ? Date.now() - read.value.at : STATUS_TTL_MS;
  if (read.ok && read.value.stamp === stamp && age >= 0 && age < STATUS_TTL_MS && await settled(watched(bin, env), file)) return read.value.login;
  const login = await claudeLogin(bin, env);
  if (login !== null) attempt(() => { writeFileSync(file, JSON.stringify({ stamp, at: Date.now(), login }), { mode: OWNER_ONLY }); });
  return login;
};
