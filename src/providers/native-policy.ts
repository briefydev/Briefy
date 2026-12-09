// A fixed native-owner policy. Role-specific restrictions belong to threads, never a second renewing owner.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readNativeFile, writeNativeFile } from './native-files.js';
import { codeModeOff, featuresOff } from './codex-sealed.js';
import { isObject, recordOf } from '../core/schema.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { parse as parseToml } from 'smol-toml';
import { CODEX_SHELL_CONFIG } from '../workers/env.js';

const run = promisify(execFile);
const CATALOG_BYTES = 8388608;
export const NATIVE_CATALOG_FILE = 'native-models.json';
const PREFERENCES = new Set(['model', 'model_reasoning_effort', 'model_verbosity', 'model_context_window', 'model_auto_compact_token_limit', 'hide_agent_reasoning', 'hide_full_access_warning', 'disable_paste_burst', 'check_for_update_on_startup']);
const scalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number';
type Policy = { readonly config: Readonly<Record<string, unknown>>; readonly stamp: string; readonly catalog: string };

/** Known unsafe values are refused before launch too; strict-config alone only rejects unknown keys. */
export const profileSafety = (raw: string): Result<string, string> => {
  const parsed = tryParse(raw);
  if (!parsed.ok) return parsed;
  for (const [key, value] of Object.entries(parsed.value)) {
    if ((PREFERENCES.has(key) && scalar(value)) || (key === 'cli_auth_credentials_store' && value === 'file')) continue;
    return err(`Briefy’s native Codex profile contains unsupported setting “${key}”. Remove it from that profile’s config.toml and retry; your own Codex config is unchanged.`);
  }
  return ok(createHash('sha256').update(raw).digest('hex'));
};

const tryParse = (raw: string): Result<Record<string, unknown>, string> => {
  try {
    const parsed = parseToml(raw);
    return isObject(parsed) ? ok(parsed) : err('The native Codex profile config must be a TOML table.');
  } catch { return err('Fix the TOML in Briefy’s native Codex profile config.toml, then retry.'); }
};

/** Read only configuration; absence is a clean profile, all other filesystem failures are explicit. */
export const profileStamp = async (profile: string): Promise<Result<string, string>> => {
  const read = await tryCatch(async () => {
    const file = join(profile, 'config.toml');
    return readNativeFile(file, { ownerOnly: false }).catch((e: unknown) => {
      if (isObject(e) && e['code'] === 'ENOENT') return '';
      throw e;
    });
  });
  return read.ok ? profileSafety(read.value) : err('Briefy cannot read its native Codex profile config.toml. Restore access and retry.');
};

/** Both inspection commands use an EMPTY home; --bundled explicitly disables model refresh. */
export const nativePolicy = async (bin: string, profile: string): Promise<Result<Policy, string>> => {
  const checked = await profileStamp(profile);
  if (!checked.ok) return checked;
  const made = await tryCatch(async () => {
    const inspect = await mkdtemp(join(profile, 'briefy-inspect-'));
    try {
    const opts = { cwd: inspect, env: { HOME: inspect, CODEX_HOME: inspect, PATH: '/usr/bin:/bin' }, timeout: 15000, maxBuffer: CATALOG_BYTES };
    const [listed, models] = await Promise.all([run(bin, ['features', 'list'], opts), run(bin, ['debug', 'models', '--bundled'], opts)]);
    const catalog = codeModeOff(recordOf(models.stdout));
    if (catalog === null) throw new Error('The pinned native Codex catalog could not be read; restore Codex 0.163.0 and retry.');
    const path = join(profile, NATIVE_CATALOG_FILE);
    const catalogText = JSON.stringify(catalog);
    await writeNativeFile(path, catalogText);
    // A worker's own tools stay on: its shell, and `view_image`, which reads through the jailed executor as the shell
    // does — off, a worker could not look at the frames it drew and fetched a vision model instead (#2300, 2026-10-28).
    return { catalog: catalogText, config: {
      ...CODEX_SHELL_CONFIG,
      features: { ...featuresOff(listed.stdout), hooks: false, code_mode_host: false, shell_tool: true, unified_exec: true, view_image: true },
      model_catalog_json: path, cli_auth_credentials_store: 'file', notify: [],
      skills: { include_instructions: false }, project_doc_max_bytes: 0, thread_unload_delay_secs: 0,
    } };
    } finally { await rm(inspect, { recursive: true, force: true }); }
  });
  return made.ok ? ok({ ...made.value, stamp: checked.value }) : err(made.error.message);
};
